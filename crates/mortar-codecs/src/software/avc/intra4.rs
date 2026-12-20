//! H.264 8.3.1, in raster coordinates with decoding-order availability.
use super::{transform, Bits, Mb, ORDER};

pub(super) const CBP: [usize; 48] = [
    47, 31, 15, 0, 23, 27, 29, 30, 7, 11, 13, 14, 39, 43, 45, 46, 16, 3, 5, 10, 12, 19, 21, 26, 28,
    35, 37, 42, 44, 1, 2, 4, 8, 17, 18, 20, 24, 6, 9, 22, 25, 32, 33, 34, 36, 40, 38, 41,
];

struct Edge {
    top: [i32; 8],
    left: [i32; 4],
    corner: i32,
    dc: i32,
}
fn avg(a: i32, b: i32) -> i32 {
    (a + b + 1) >> 1
}
fn smooth(a: i32, b: i32, c: i32) -> i32 {
    (a + 2 * b + c + 2) >> 2
}
impl Edge {
    fn predict(&self, mode: u8) -> [i32; 16] {
        let t = |i: usize| self.top[i.min(7)];
        let l = |i: usize| self.left[i.min(3)];
        let edge = |i: i32| match i {
            -1 => self.corner,
            0.. => t(i as usize),
            _ => l((-i - 2) as usize),
        };
        let diagonal = |i: i32| smooth(edge(i - 1), edge(i), edge(i + 1));
        let angled = |z: i32, swap: bool| {
            let a = |i| edge(if swap { -2 - i } else { i });
            let k = if z < 0 { z } else { z / 2 };
            if z >= 0 && z % 2 == 0 {
                avg(a(k - 1), a(k))
            } else {
                smooth(a(k - 1), a(k), a(k + 1))
            }
        };
        let positive = |z: usize, a: &dyn Fn(usize) -> i32| {
            let k = z / 2;
            if z % 2 == 0 {
                avg(a(k), a(k + 1))
            } else {
                smooth(a(k), a(k + 1), a(k + 2))
            }
        };
        std::array::from_fn(|j| {
            let (x, y) = (j % 4, j / 4);
            match mode {
                0 => t(x),
                1 => l(y),
                2 => self.dc,
                3 => smooth(t(x + y), t(x + y + 1), t(x + y + 2)),
                4 => diagonal(x as i32 - y as i32 - 1),
                5 => angled(2 * x as i32 - y as i32, false),
                6 => angled(2 * y as i32 - x as i32, true),
                7 => positive(2 * x + y, &t),
                8 => positive(2 * y + x, &l),
                _ => unreachable!(),
            }
        })
    }
}
pub(super) struct Choice {
    modes: [u8; 16],
    pub(super) predicted: [u8; 16],
    pixels: Mb,
    levels: [[i32; 16]; 16],
    cbp: usize,
}
impl Choice {
    pub fn emit(
        self,
        b: Option<&mut Bits>,
        modes: &mut [u8; 16],
        dst: &mut Mb,
        coeff: &mut transform::Coeff,
    ) {
        *modes = self.modes;
        if let Some(b) = b {
            for k in ORDER {
                let (m, p) = (self.modes[k], self.predicted[k]);
                b.push((m == p) as usize, 1);
                if m != p {
                    b.push((m - u8::from(m > p)) as usize, 3)
                }
            }
        }
        dst[..256].copy_from_slice(&self.pixels[..256]);
        coeff.ac[..16].copy_from_slice(&self.levels);
        coeff.cbp = (coeff.cbp & !15) | self.cbp;
    }
}
pub(super) fn choose(
    src: &Mb,
    back: &[Mb],
    modes: &[[u8; 16]],
    w: usize,
    q: usize,
    wide: &Mb,
) -> Option<Choice> {
    let i = back.len();
    let lambda = (0.85 * 2.0f64.powf((q as f64 - 12.) / 6.)).round().max(1.) as i32;
    let mut budget = 0;
    for k in ORDER {
        budget += transform::satd(std::array::from_fn(|j| {
            let pos = (k % 4) * 4 + k / 4 * 64 + j % 4 + j / 4 * 16;
            src[pos] as i32 - wide[pos] as i32
        }));
    }
    if budget <= lambda * 16 {
        return None;
    }
    let mut c = Choice {
        modes: [2; 16],
        predicted: [2; 16],
        pixels: [0; 384],
        levels: [[0; 16]; 16],
        cbp: 0,
    };
    for (idx, k) in ORDER.into_iter().enumerate() {
        let (x, y) = (4 * (k % 4), 4 * (k / 4));
        let top = y > 0 || i >= w;
        let left = x > 0 || i % w != 0;
        let has_right = if y == 0 {
            x < 12 || i % w + 1 < w
        } else {
            x < 12 && !(x == 4 && y % 8 == 4)
        };
        let get = |dx: usize, dy: usize| {
            let (u, v) = (dx / 16, dy / 16);
            let pos = (dy % 16) * 16 + dx % 16;
            if (u, v) == (1, 1) {
                c.pixels[pos] as i32
            } else {
                back[i + u - 1 - (1 - v) * w][pos] as i32
            }
        };
        let t: [i32; 8] = std::array::from_fn(|j| {
            if top {
                get(16 + x + if has_right { j } else { j.min(3) }, 15 + y)
            } else {
                128
            }
        });
        let l: [i32; 4] = std::array::from_fn(|j| if left { get(15 + x, 16 + y + j) } else { 128 });
        let dc = match (top, left) {
            (true, true) => (t[..4].iter().chain(&l).sum::<i32>() + 4) >> 3,
            (true, false) => (t[..4].iter().sum::<i32>() + 2) >> 2,
            (false, true) => (l.iter().sum::<i32>() + 2) >> 2,
            _ => 128,
        };
        let edge = Edge {
            top: t,
            left: l,
            corner: if top && left {
                get(15 + x, 15 + y)
            } else {
                128
            },
            dc,
        };
        let pred = if top && left {
            let a = if x > 0 {
                c.modes[k - 1]
            } else {
                modes[i - 1][k + 3]
            };
            let b = if y > 0 {
                c.modes[k - 4]
            } else {
                modes[i - w][k + 12]
            };
            a.min(b)
        } else {
            2
        };
        c.predicted[k] = pred;
        let at = |j: usize| x + y * 16 + j % 4 + j / 4 * 16;
        let mut best = i32::MAX;
        let mut pixels = [0; 16];
        let mut delta = [0; 16];
        for mode in 0..9 {
            if match mode {
                0 | 3 | 7 => !top,
                1 | 8 => !left,
                4..=6 => !top || !left,
                _ => false,
            } {
                continue;
            }
            let p = edge.predict(mode);
            let d = std::array::from_fn(|j| src[at(j)] as i32 - p[j]);
            let score = transform::satd(d) + lambda * if mode == pred { 1 } else { 4 };
            if score < best {
                best = score;
                pixels = p;
                delta = d;
                c.modes[k] = mode
            }
        }
        budget -= best;
        if budget <= 0 {
            return None;
        }
        let (coeff, residual) = transform::intra_block(delta, q);
        if coeff.iter().any(|&v| v != 0) {
            c.cbp |= 1 << (idx / 4)
        }
        c.levels[k] = coeff;
        for j in 0..16 {
            c.pixels[at(j)] = (pixels[j] + residual[j]).clamp(0, 255) as u8;
        }
    }
    Some(c)
}
