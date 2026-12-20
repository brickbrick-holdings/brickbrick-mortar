//! H.264 integer transform and reconstruction, 4:2:0.
use super::Mb;
const MF: [[i32; 3]; 6] = [
    [13107, 8066, 5243],
    [11916, 7490, 4660],
    [10082, 6554, 4194],
    [9362, 5825, 3647],
    [8192, 5243, 3355],
    [7282, 4559, 2893],
];
const V: [[i32; 3]; 6] = [
    [10, 13, 16],
    [11, 14, 18],
    [13, 16, 20],
    [14, 18, 23],
    [16, 20, 25],
    [18, 23, 29],
];
pub const SCAN: [usize; 16] = [0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15];
pub fn chroma(q: usize) -> usize {
    if q < 30 {
        q
    } else {
        [
            29, 30, 31, 32, 32, 33, 34, 34, 35, 35, 36, 36, 37, 37, 37, 38, 38, 38, 39, 39, 39, 39,
        ][q - 30]
    }
}
type Block = [i32; 16];
#[inline(always)]
fn lines(mut a: Block, op: impl Fn(i32, i32, i32, i32) -> [i32; 4], inverse: bool) -> Block {
    for row in [!inverse, inverse] {
        for i in 0..4 {
            let (k, s) = if row { (i * 4, 1) } else { (i, 4) };
            let r = op(a[k], a[k + s], a[k + 2 * s], a[k + 3 * s]);
            for j in 0..4 {
                a[k + j * s] = r[j]
            }
        }
    }
    a
}
fn forward(v: Block) -> Block {
    lines(
        v,
        |a, b, c, d| {
            [
                a + b + c + d,
                2 * (a - d) + b - c,
                a - b - c + d,
                a - d - 2 * (b - c),
            ]
        },
        false,
    )
}
fn inverse(v: Block) -> Block {
    lines(
        v,
        |a, b, c, d| {
            [
                a + c + b + (d >> 1),
                a - c + (b >> 1) - d,
                a - c - (b >> 1) + d,
                a + c - b - (d >> 1),
            ]
        },
        false,
    )
}
fn had(v: Block) -> Block {
    lines(
        v,
        |a, b, c, d| [a + b + c + d, a + b - c - d, a - b - c + d, a - b + c - d],
        false,
    )
}
pub fn satd(v: Block) -> i32 {
    had(v).iter().map(|x| x.abs()).sum::<i32>() >> 1
}
fn had2(v: Block) -> Block {
    let [a, b, c, d, ..] = v;
    let mut r = [0; 16];
    r[..4].copy_from_slice(&[a + b + c + d, a - b + c - d, a + b - c - d, a - b - c + d]);
    r
}
#[derive(Default)]
pub struct Coeff {
    pub ac: [Block; 24],
    pub dc: [Block; 3],
    pub cbp: usize,
}
pub fn residual(src: &Mb, pred: &mut Mb, q: usize, intra: bool) -> Coeff {
    let mut out = Coeff::default();
    for (ch, (start, w, first)) in [(0, 16, 0), (256, 8, 16), (320, 8, 20)]
        .into_iter()
        .enumerate()
    {
        let qp = if ch == 0 { q } else { chroma(q) };
        let shift = 15 + qp / 6;
        let bias = (1 << shift)
            / if intra {
                3
            } else if ch == 0 {
                5
            } else {
                4
            };
        let quant = |v: i32, k: usize, dc: bool| {
            v.signum()
                * ((v.abs() * MF[qp % 6][k] + (bias << dc as usize)) >> (shift + dc as usize))
        };
        let deq = |v: i32, k: usize| (v * V[qp % 6][k]) << (qp / 6);
        let separate = intra || ch != 0;
        let n = w * w / 16;
        let mut blocks = [[0i32; 16]; 16];
        let mut dc = [0; 16];
        let offset = |i: usize| start + (i % (w / 4)) * 4 + (i / (w / 4)) * 4 * w;
        for i in 0..n {
            let p = offset(i);
            let mut v = forward(std::array::from_fn(|j| {
                let k = p + j % 4 + j / 4 * w;
                src[k] as i32 - pred[k] as i32
            }));
            if separate {
                dc[i] = v[0];
                v[0] = 0
            }
            let mut any = false;
            for (j, &k) in SCAN.iter().enumerate() {
                let cat = (k & 1) + ((k >> 2) & 1);
                let l = quant(v[k], cat, false);
                any |= l != 0;
                out.ac[first + i][j] = l;
                v[k] = deq(l, cat);
            }
            if any {
                if ch == 0 {
                    out.cbp |= 1 << ((i / 8) * 2 + (i % 4) / 2)
                } else {
                    out.cbp = (out.cbp & 15) | 32
                }
            }
            blocks[i] = v;
        }
        if separate {
            let mut v = if ch == 0 {
                had(dc).map(|x| (x + 1) >> 1)
            } else {
                had2(dc)
            };
            for j in 0..n {
                let k = if ch == 0 { SCAN[j] } else { j };
                let l = quant(v[k], 0, true);
                v[k] = l;
                out.dc[ch][j] = l;
                if ch > 0 && l != 0 && out.cbp < 16 {
                    out.cbp |= 16
                }
            }
            let r = if ch == 0 { had(v) } else { had2(v) };
            for i in 0..n {
                blocks[i][0] = if ch == 0 {
                    (deq(r[i], 0) + 2) >> 2
                } else {
                    deq(r[i], 0) >> 1
                }
            }
        }
        for i in 0..n {
            let v = inverse(blocks[i]);
            let p = offset(i);
            for (j, &x) in v.iter().enumerate() {
                let k = p + j % 4 + j / 4 * w;
                pred[k] = (pred[k] as i32 + ((x + 32) >> 6)).clamp(0, 255) as u8
            }
        }
    }
    if intra && out.cbp & 15 != 0 {
        out.cbp |= 15
    }
    out
}

// Reconstruct immediately. Adjacent intra predictors read these samples
// before the macroblock is filtered.
pub(super) fn intra_block(delta: Block, q: usize) -> (Block, Block) {
    let mut v = forward(delta);
    let mut levels = [0; 16];
    let shift = 15 + q / 6;
    for (j, &k) in SCAN.iter().enumerate() {
        let cat = (k & 1) + ((k >> 2) & 1);
        let l = v[k].signum() * ((v[k].abs() * MF[q % 6][cat] + (1 << shift) / 3) >> shift);
        levels[j] = l;
        v[k] = (l * V[q % 6][cat]) << (q / 6);
    }
    (levels, inverse(v).map(|x| (x + 32) >> 6))
}
