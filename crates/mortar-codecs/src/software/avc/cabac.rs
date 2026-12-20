//! Progressive CABAC for the 4:2:0 syntax used by Mortar. Each row band
//! owns its context state, including neighbours and pending carry bits.
mod tables;
use super::{me::Vector, transform::Coeff, Bits, Counts, ORDER};
#[derive(Default, Clone, Copy)]
struct Neighbour {
    active: bool,
    wide: bool,
    non_direct: bool,
    cbp: usize,
    chroma: usize,
    coded: [bool; 27],
    delta: [Vector; 4],
}
pub struct Encoder {
    bits: Bits,
    low: u16,
    range: u16,
    pending: usize,
    first: bool,
    states: [u8; 276],
    width: usize,
    row: Vec<Neighbour>,
    a: Option<Neighbour>,
    b: Option<Neighbour>,
    curr: Neighbour,
    index: usize,
    slice: usize,
}
impl Encoder {
    pub fn new(header: &mut Bits, slice: usize, q: usize, width: usize) -> Self {
        while header.len % 8 != 0 {
            header.push(1, 1)
        }
        let init = if slice == 2 {
            tables::INTRA
        } else {
            tables::INTER
        };
        Self {
            bits: std::mem::take(header),
            low: 0,
            range: 510,
            pending: 0,
            first: true,
            states: init.map(|(m, n)| {
                let z = (((q as i32 * m as i32) >> 4) + n as i32).clamp(1, 126) as u8;
                if z <= 63 {
                    (63 - z) * 2
                } else {
                    (z - 64) * 2 + 1
                }
            }),
            width,
            row: vec![Neighbour::default(); width],
            a: None,
            b: None,
            curr: Neighbour::default(),
            index: 0,
            slice,
        }
    }
    #[inline]
    fn put(&mut self, bit: usize) {
        if self.first {
            self.first = false
        } else {
            self.bits.push(bit, 1)
        }
        while self.pending > 0 {
            self.bits.push(1 - bit, 1);
            self.pending -= 1
        }
    }
    #[inline]
    fn normalize(&mut self) {
        while self.range < 256 {
            if self.low < 256 {
                self.put(0)
            } else if self.low >= 512 {
                self.low -= 512;
                self.put(1)
            } else {
                self.pending += 1;
                self.low -= 256
            }
            self.low <<= 1;
            self.range <<= 1;
        }
    }
    #[inline]
    fn bin(&mut self, k: usize, bit: bool) {
        let s = self.states[k];
        let p = (s >> 1) as usize;
        let l = tables::LPS[p][((self.range >> 6) & 3) as usize];
        self.range -= l;
        self.states[k] = if bit as u8 != s & 1 {
            self.low += self.range;
            self.range = l;
            tables::NEXT[p] * 2 + ((s & 1) ^ u8::from(p == 0))
        } else if p < 62 {
            s + 2
        } else {
            s
        };
        self.normalize()
    }
    fn bypass(&mut self, bit: bool) {
        self.low <<= 1;
        if bit {
            self.low += self.range
        }
        if self.low >= 1024 {
            self.low -= 1024;
            self.put(1)
        } else if self.low < 512 {
            self.put(0)
        } else {
            self.low -= 512;
            self.pending += 1
        }
    }
    fn exp(&mut self, mut n: usize, mut k: usize) {
        while n >= 1 << k {
            self.bypass(true);
            n -= 1 << k;
            k += 1
        }
        self.bypass(false);
        for j in (0..k).rev() {
            self.bypass(n & (1 << j) != 0)
        }
    }
    fn more(&mut self) {
        self.range -= 2;
        self.normalize()
    }
    pub fn finish(mut self, nal: u8) -> Vec<u8> {
        self.low += self.range - 2;
        self.range = 2;
        self.normalize();
        self.put((self.low >> 9) as usize);
        self.bits.push((self.low >> 8) as usize, 1);
        self.bits.rbsp(nal)
    }
    fn context(&self, test: impl Fn(Neighbour) -> bool) -> usize {
        self.a.is_some_and(&test) as usize + self.b.is_some_and(test) as usize
    }
    pub fn start(&mut self, skip: bool) {
        let x = self.index % self.width;
        if self.index > 0 {
            self.more();
            self.row[(self.index - 1) % self.width] = self.curr;
        }
        self.a = (x != 0).then(|| self.curr);
        self.b = (self.index >= self.width).then(|| self.row[x]);
        self.index += 1;
        self.curr = Neighbour::default();
        self.curr.active = !skip;
        if self.slice != 2 {
            self.bin(
                if self.slice == 0 { 11 } else { 24 } + self.context(|n| n.active),
                skip,
            );
        }
    }
    pub fn intra(
        &mut self,
        luma: usize,
        chroma: usize,
        modes: Option<([u8; 16], [u8; 16])>,
        v: &Coeff,
        cnt: &mut Counts,
    ) {
        self.start(false);
        let wide = modes.is_none();
        let idr = self.slice == 2;
        self.curr.wide = wide;
        self.curr.chroma = chroma;
        if idr {
            self.bin(3 + self.context(|n| n.wide), wide)
        } else {
            self.bin(14, true);
            self.bin(17, wide)
        }
        if let Some((m, p)) = modes {
            for j in ORDER {
                self.bin(68, m[j] == p[j]);
                if m[j] != p[j] {
                    let r = m[j] - u8::from(m[j] > p[j]);
                    for b in 0..3 {
                        self.bin(69, r & (1 << b) != 0)
                    }
                }
            }
        } else {
            self.more(); // not I_PCM
            self.bin(if idr { 6 } else { 18 }, v.cbp & 15 != 0);
            self.bin(if idr { 7 } else { 19 }, v.cbp >= 16);
            if v.cbp >= 16 {
                self.bin(if idr { 8 } else { 19 }, v.cbp >= 32)
            }
            self.bin(if idr { 9 } else { 20 }, luma >= 2);
            self.bin(if idr { 10 } else { 20 }, luma & 1 != 0);
        }
        self.bin(64 + self.context(|n| n.chroma != 0), chroma != 0);
        if chroma != 0 {
            self.bin(67, chroma >= 2);
            if chroma >= 2 {
                self.bin(67, chroma == 3)
            }
        }
        self.residual(v, cnt, true)
    }
    pub fn inter(&mut self, kind: usize, deltas: [Vector; 2], v: &Coeff, cnt: &mut Counts) {
        self.start(false);
        self.bin(14, false);
        self.bin(15, kind != 0);
        self.bin(if kind == 0 { 16 } else { 17 }, kind == 1);
        for part in 0..if kind == 0 { 1 } else { 2 } {
            let left = match (kind, part) {
                (2, 1) => deltas[0],
                (1, 1) => self.a.unwrap_or_default().delta[3],
                _ => self.a.unwrap_or_default().delta[1],
            };
            let top = match (kind, part) {
                (1, 1) => deltas[0],
                (2, 1) => self.b.unwrap_or_default().delta[3],
                _ => self.b.unwrap_or_default().delta[2],
            };
            for axis in 0..2 {
                let k = 40 + axis * 7;
                let size = left[axis].abs() + top[axis].abs();
                let val = deltas[part][axis];
                let abs = val.unsigned_abs() as usize;
                self.bin(k + usize::from(size >= 3) + usize::from(size > 32), abs > 0);
                if abs > 0 {
                    for j in 1..=abs.min(8) {
                        self.bin(k + (j + 2).min(6), j < abs)
                    }
                    if abs >= 9 {
                        self.exp(abs - 9, 3)
                    }
                    self.bypass(val < 0)
                }
            }
        }
        self.curr.delta = std::array::from_fn(|z| {
            deltas[match kind {
                1 => z / 2,
                2 => z % 2,
                _ => 0,
            }]
        });
        self.residual(v, cnt, false)
    }
    pub fn bidirectional(&mut self, kind: usize, v: &Coeff, cnt: &mut Counts) {
        self.start(false);
        self.curr.non_direct = kind != 0;
        self.bin(27 + self.context(|n| n.non_direct), kind != 0);
        if kind != 0 {
            self.bin(30, kind == 3);
            if kind == 3 {
                self.bin(31, false);
                for _ in 0..3 {
                    self.bin(32, false)
                }
            } else {
                self.bin(32, kind == 2)
            }
            for _ in 0..kind.count_ones() {
                self.bin(40, false);
                self.bin(47, false)
            }
        }
        self.residual(v, cnt, false)
    }
    fn residual(&mut self, v: &Coeff, cnt: &mut Counts, intra: bool) {
        self.curr.cbp = v.cbp;
        let wide = self.curr.wide;
        if !wide {
            for j in 0..4 {
                let a = if j & 1 != 0 {
                    v.cbp & (1 << (j - 1)) == 0
                } else {
                    self.a.is_some_and(|a| a.cbp & (1 << (j + 1)) == 0)
                };
                let b = if j >= 2 {
                    v.cbp & (1 << (j - 2)) == 0
                } else {
                    self.b.is_some_and(|b| b.cbp & (1 << (j + 2)) == 0)
                };
                self.bin(73 + a as usize + 2 * b as usize, v.cbp & (1 << j) != 0)
            }
            for d in [16, 32] {
                let a = self.a.is_some_and(|n| n.cbp >= d);
                let b = self.b.is_some_and(|n| n.cbp >= d);
                self.bin(
                    if d == 16 { 77 } else { 81 } + a as usize + 2 * b as usize,
                    v.cbp >= d,
                );
                if v.cbp < d {
                    break;
                }
            }
        }
        if wide || v.cbp != 0 {
            self.bin(60, false)
        }
        if wide {
            self.block(&v.dc[0], 24, 0, true);
        }
        for (j, k) in ORDER.into_iter().enumerate() {
            if v.cbp & (1 << (j / 4)) != 0 {
                cnt[k] = self.block(
                    &v.ac[k][wide as usize..],
                    k,
                    if wide { 1 } else { 2 },
                    intra,
                );
            }
        }
        if v.cbp >= 16 {
            for ch in 1..3 {
                self.block(&v.dc[ch][..4], 24 + ch, 3, intra);
            }
        }
        if v.cbp >= 32 {
            for k in 16..24 {
                cnt[k] = self.block(&v.ac[k][1..], k, 4, intra);
            }
        }
    }
    fn block(&mut self, levels: &[i32], k: usize, cat: usize, intra: bool) -> u8 {
        let n = if k < 16 { 4 } else { 2 };
        let a = if k < 24 && k % n > 0 {
            self.curr.coded[k - 1]
        } else {
            self.a
                .map_or(intra, |a| a.coded[if k >= 24 { k } else { k + n - 1 }])
        };
        let b = if k < 24 && k % (n * n) >= n {
            self.curr.coded[k - n]
        } else {
            self.b
                .map_or(intra, |b| b.coded[if k >= 24 { k } else { k + n * n - n }])
        };
        let last = levels.iter().rposition(|&v| v != 0);
        self.bin(85 + cat * 4 + a as usize + 2 * b as usize, last.is_some());
        let Some(last) = last else { return 0 };
        self.curr.coded[k] = true;
        let base = [0, 15, 29, 44, 47][cat];
        for j in 0..=last.min(levels.len() - 2) {
            self.bin(105 + base + j, levels[j] != 0);
            if levels[j] != 0 {
                self.bin(166 + base + j, j == last)
            }
        }
        let ctx = 227 + [0, 10, 20, 30, 39][cat];
        let (mut ones, mut large) = (0usize, 0usize);
        for &val in levels[..=last].iter().rev().filter(|&&x| x != 0) {
            let abs = val.unsigned_abs() as usize;
            self.bin(ctx + if large > 0 { 0 } else { (ones + 1).min(4) }, abs > 1);
            if abs > 1 {
                let follow = ctx + 5 + large.min(if cat == 3 { 3 } else { 4 });
                for i in 2..=abs.min(14) {
                    self.bin(follow, i < abs)
                }
                if abs >= 15 {
                    self.exp(abs - 15, 0)
                }
                large += 1;
            } else {
                ones += 1
            }
            self.bypass(val < 0);
        }
        (ones + large) as u8
    }
}
