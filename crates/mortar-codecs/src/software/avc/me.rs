//! Progressive 4:2:0, one reference. Motion vectors stay in quarter-luma units.
use super::Mb;
pub type Vector = [i32; 2];
pub const INTRA: Vector = [i32::MAX; 2];
// Vector for each 8x8 quadrant. Split partitions share two entries.
pub type Field = [Vector; 4];
pub fn predict(m: &[Field], w: usize) -> (Vector, Vector) {
    let i = m.len();
    let a = if i % w > 0 { m[i - 1][1] } else { INTRA };
    let b = if i >= w { m[i - w][2] } else { INTRA };
    let pmv = partition_predictor(m, w, 0, 0, INTRA);
    (
        pmv,
        if i % w == 0 || i < w || a == [0; 2] || b == [0; 2] {
            [0; 2]
        } else {
            pmv
        },
    )
}
fn partition_predictor(m: &[Field], w: usize, kind: usize, part: usize, first: Vector) -> Vector {
    let i = m.len();
    let left = if i % w != 0 { m[i - 1] } else { [INTRA; 4] };
    let top = if i >= w { m[i - w] } else { [INTRA; 4] };
    let corner = if i > w && i % w != 0 {
        m[i - w - 1][3]
    } else {
        INTRA
    };
    let right = if i >= w && i % w + 1 < w {
        Some(m[i - w + 1][2])
    } else {
        None
    };
    let (a, b, c, preferred) = match (kind, part) {
        (1, 0) => (left[1], top[2], right.unwrap_or(corner), top[2]),
        (1, 1) => (left[3], first, left[1], left[3]),
        (2, 0) => (left[1], top[2], top[3], left[1]),
        (2, 1) => (
            first,
            top[3],
            right.unwrap_or(top[2]),
            right.unwrap_or(top[2]),
        ),
        _ => (left[1], top[2], right.unwrap_or(corner), INTRA),
    };
    if preferred != INTRA {
        return preferred;
    }
    let [x, y, z] = [a, b, c].map(|v| if v == INTRA { [0; 2] } else { v });
    if [a, b, c].iter().filter(|&&v| v != INTRA).count() == 1 {
        [a, b, c].into_iter().find(|&v| v != INTRA).unwrap()
    } else {
        std::array::from_fn(|j| x[j].min(y[j]).max(z[j].min(x[j].max(y[j]))))
    }
}

// Reuse whole-block search and test spatial and temporal candidates against
// both cuts. Charge for both deltas before deciding to spend extra bits.
pub fn split(
    src: &Mb,
    planes: &[Plane; 3],
    k: usize,
    w: usize,
    m: &[Field],
    q: usize,
    mv: Vector,
    pmv: Vector,
    prior: Vector,
    still: &Mb,
    full: &Mb,
) -> Option<(usize, Field, [Vector; 2], Mb)> {
    let candidates = [mv, [0; 2], pmv, prior];
    let mut blocks = [*full, *still, [0; 384], [0; 384]];
    let mut scores = [[i32::MAX; 4]; 4];
    let quadrant = |i: usize| {
        if i < 256 {
            ((i / 8) & 1) + 2 * (i / 128)
        } else {
            ((i / 4) & 1) + 2 * ((i / 32) & 1)
        }
    };
    for (j, &v) in candidates.iter().enumerate() {
        if v == INTRA || candidates[..j].contains(&v) {
            continue;
        }
        if j >= 2 {
            blocks[j] = copy(planes, k % w * 16, k / w * 16, v)
        }
        scores[j] = [0; 4];
        for (idx, (&a, &b)) in src.iter().zip(&blocks[j]).enumerate() {
            scores[j][quadrant(idx)] += a.abs_diff(b) as i32;
        }
    }
    let lambda = 1i32 << (q.saturating_sub(10) / 6);
    let cost = |v: Vector, p: Vector| -> i32 {
        lambda
            * (0..2)
                .map(|j| 1 + 2 * (1 + 2 * v[j].abs_diff(p[j])).ilog2() as i32)
                .sum::<i32>()
    };
    let mut best = scores[0].iter().sum::<i32>() + cost(mv, pmv);
    let mut output = None;
    for kind in [1, 2] {
        let group = |z: usize| if kind == 1 { z / 2 } else { z % 2 };
        let mut selected = [0; 2];
        let mut deltas = [[0; 2]; 2];
        let mut total = lambda * 8;
        for part in 0..2 {
            let p = partition_predictor(m, w, kind, part, candidates[selected[0]]);
            let mut value = i32::MAX;
            for (j, &v) in candidates.iter().enumerate() {
                if scores[j][0] == i32::MAX {
                    continue;
                }
                let sad = if kind == 1 {
                    scores[j][2 * part] + scores[j][2 * part + 1]
                } else {
                    scores[j][part] + scores[j][part + 2]
                };
                let price = sad + cost(v, p);
                if price < value {
                    selected[part] = j;
                    value = price;
                    deltas[part] = [v[0] - p[0], v[1] - p[1]];
                }
            }
            total += value;
        }
        if total < best && selected[0] != selected[1] {
            best = total;
            let field = std::array::from_fn(|z| candidates[selected[group(z)]]);
            let merged = std::array::from_fn(|z| blocks[selected[group(quadrant(z))]][z]);
            output = Some((kind, field, deltas, merged));
        }
    }
    output
}
pub fn sad(a: &Mb, b: &Mb) -> i32 {
    a.iter().zip(b).map(|(a, b)| a.abs_diff(*b) as i32).sum()
}
#[derive(Default)]
pub struct Plane {
    pub data: Vec<u8>,
    pub stride: usize,
    pad: usize,
}
impl Plane {
    pub fn index(&self, x: usize, y: usize) -> usize {
        (y + self.pad) * self.stride + x + self.pad
    }
    pub fn load(&mut self, mb: &[Mb], cols: usize, ch: usize) {
        let n = if ch == 0 { 16 } else { 8 };
        let pad = if ch == 0 { 36 } else { 18 };
        self.pad = pad;
        let w = cols * n;
        let h = mb.len() / cols * n;
        let s = w + pad * 2;
        self.stride = s;
        self.data.resize(s * (h + 2 * pad), 0);
        let off = [0, 256, 320][ch];
        for (i, block) in mb.iter().enumerate() {
            let mut k = self.index(i % cols * n, i / cols * n);
            for row in block[off..off + n * n].chunks_exact(n) {
                self.data[k..k + n].copy_from_slice(row);
                k += s;
            }
        }
    }
    pub fn extend(&mut self) {
        let s = self.stride;
        let p = self.pad;
        let end = self.data.len() - p * s;
        for row in self.data[p * s..end].chunks_exact_mut(s) {
            let (a, b) = (row[p], row[s - p - 1]);
            row[..p].fill(a);
            row[s - p..].fill(b);
        }
        for i in 0..p {
            self.data.copy_within(p * s..(p + 1) * s, i * s);
            self.data.copy_within(end - s..end, end + i * s);
        }
    }
}
#[inline(always)]
fn tap(v: &[u8], k: usize, s: usize) -> i32 {
    v[k - 2 * s] as i32 + v[k + 3 * s] as i32 - 5 * (v[k - s] as i32 + v[k + 2 * s] as i32)
        + 20 * (v[k] as i32 + v[k + s] as i32)
}
#[inline(always)]
fn sample(p: &Plane, k: usize, dx: bool, dy: bool) -> u8 {
    let s = p.stride;
    let d = &p.data;
    match (dx, dy) {
        (false, false) => d[k],
        (true, false) => ((tap(d, k, 1) + 16) >> 5).clamp(0, 255) as u8,
        (false, true) => ((tap(d, k, s) + 16) >> 5).clamp(0, 255) as u8,
        (true, true) => {
            let f = |i| tap(d, i, 1);
            ((f(k - 2 * s) + f(k + 3 * s) - 5 * (f(k - s) + f(k + 2 * s))
                + 20 * (f(k) + f(k + s))
                + 512)
                >> 10)
                .clamp(0, 255) as u8
        }
    }
}
// H.264 8.4.2.2.1. Diagonal odd phases average the two orthogonal
// half samples rather than bilinearly blending four integer pixels.
#[inline(always)]
fn quarter(p: &Plane, k: usize, x: i32, y: i32) -> u8 {
    let half = |a: i32, b: i32| {
        sample(
            p,
            k + (a >> 2) as usize + (b >> 2) as usize * p.stride,
            a & 2 != 0,
            b & 2 != 0,
        )
    };
    let (a, b) = match (x & 1, y & 1) {
        (0, 0) => return half(x, y),
        (1, 0) => (half(x - 1, y), half(x + 1, y)),
        (0, 1) => (half(x, y - 1), half(x, y + 1)),
        _ => (half(2, (y + 1) & 4), half((x + 1) & 4, 2)),
    };
    ((a as u16 + b as u16 + 1) >> 1) as u8
}
fn offset(p: &Plane, base: usize, [x, y]: Vector, bits: u32) -> usize {
    (base as isize + (x >> bits) as isize + (y >> bits) as isize * p.stride as isize) as usize
}
#[inline]
fn luma(src: &Mb, p: &Plane, base: usize, mv: Vector, bound: i32) -> i32 {
    let start = offset(p, base, mv, 2);
    let (dx, dy) = (mv[0] & 3, mv[1] & 3);
    let mut score = 0;
    for j in [0, 8, 4, 12, 2, 6, 10, 14] {
        let k = start + j * p.stride;
        let row = &src[j * 16..j * 16 + 16];
        score += if dx | dy == 0 {
            p.data[k..k + 16]
                .iter()
                .zip(row)
                .map(|(a, b)| a.abs_diff(*b) as i32)
                .sum::<i32>()
        } else {
            (0..16)
                .map(|r| row[r].abs_diff(quarter(p, k + r, dx, dy)) as i32)
                .sum()
        };
        if score >= bound {
            break;
        }
    }
    score
}
pub fn copy(planes: &[Plane; 3], x: usize, y: usize, v: Vector) -> Mb {
    let mut dst = [0; 384];
    let p = &planes[0];
    let start = offset(p, p.index(x, y), v, 2);
    let (dx, dy) = (v[0] & 3, v[1] & 3);
    for j in 0..16 {
        let k = start + j * p.stride;
        let row = &mut dst[j * 16..j * 16 + 16];
        if dx | dy == 0 {
            row.copy_from_slice(&p.data[k..k + 16])
        } else {
            for i in 0..16 {
                row[i] = quarter(p, k + i, dx, dy)
            }
        }
    }
    for (p, out) in planes[1..].iter().zip(dst[256..].chunks_exact_mut(64)) {
        let k = offset(p, p.index(x / 2, y / 2), v, 3);
        let s = p.stride;
        let (u, t) = (v[0] & 7, v[1] & 7);
        for j in 0..8 {
            let a = k + j * s;
            if u | t == 0 {
                out[j * 8..j * 8 + 8].copy_from_slice(&p.data[a..a + 8]);
                continue;
            }
            let f = |k: usize| p.data[k] as i32 * (8 - u) + p.data[k + 1] as i32 * u;
            for i in 0..8 {
                out[j * 8 + i] = ((f(a + i) * (8 - t) + f(a + i + s) * t + 32) >> 6) as u8
            }
        }
    }
    dst
}
pub fn search(
    src: &Mb,
    planes: &[Plane; 3],
    i: usize,
    w: usize,
    pmv: Vector,
    col: Vector,
    q: usize,
) -> (Vector, Mb) {
    let (x, y) = (i % w * 16, i / w * 16);
    let p = &planes[0];
    let base = p.index(x, y);
    let penalty = ((1 << (q.saturating_sub(12) / 6)) * 2).max(1);
    let mut best = [0; 2];
    let mut score = i32::MAX;
    let test = |v: Vector, best: &mut Vector, score: &mut i32| {
        if v == *best && *score != i32::MAX || v[0].abs() > 128 || v[1].abs() > 128 {
            return;
        }
        let bits = |j: usize| (2 * v[j].abs_diff(pmv[j]) + 1).ilog2() as i32;
        let cost = (bits(0) + bits(1)) * penalty;
        if cost >= *score {
            return;
        }
        let cand = luma(src, p, base, v, *score - cost) + cost;
        if cand < *score {
            *best = v;
            *score = cand
        }
    };
    for v in [[0, 0], pmv, col] {
        if v != INTRA {
            test(v.map(|a| (a + 2) & !3), &mut best, &mut score);
        }
    }
    for _ in 0..32 {
        if score < 110 {
            break;
        }
        let [a, b] = best;
        for [dx, dy] in [[8, 0], [4, 8], [-4, 8], [-8, 0], [-4, -8], [4, -8]] {
            test([a + dx, b + dy], &mut best, &mut score)
        }
        if best == [a, b] {
            break;
        }
    }
    if score >= 90 {
        let [a, b] = best;
        for [dx, dy] in [[0, 4], [0, -4], [4, 0], [-4, 0]] {
            test([a + dx, b + dy], &mut best, &mut score)
        }
        let [a, b] = best;
        for dy in [-2, 0, 2] {
            for dx in [-2, 0, 2] {
                if dx != 0 || dy != 0 {
                    test([a + dx, b + dy], &mut best, &mut score)
                }
            }
        }
    }
    if score >= 100 {
        if pmv != INTRA {
            test(pmv, &mut best, &mut score);
        }
        let [a, b] = best;
        for [dx, dy] in [
            [0, 1],
            [0, -1],
            [1, 0],
            [-1, 0],
            [1, 1],
            [-1, -1],
            [1, -1],
            [-1, 1],
        ] {
            test([a + dx, b + dy], &mut best, &mut score)
        }
    }
    (best, copy(planes, x, y, best))
}

#[test]
fn subpixel_linear_ramp_and_negative_offsets() {
    let mut plane = Plane::default();
    plane.stride = 16;
    plane.data = (0..256)
        .map(|i| ((i % 16) * 4 + (i / 16) * 8) as u8)
        .collect();
    for y in -5..=5 {
        for x in -5..=5 {
            let k = offset(&plane, 8 * 16 + 8, [x, y], 2);
            assert_eq!(quarter(&plane, k, x & 3, y & 3) as i32, 96 + x + 2 * y);
        }
    }
}
