//! ITU-T H.264 section 8.7, 8-bit progressive frame pictures with one L0 reference.
use super::{
    me::{Field, Plane, INTRA},
    transform, Counts,
};
const A: [i32; 52] = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 5, 6, 7, 8, 9, 10, 12, 13, 15, 17, 20,
    22, 25, 28, 32, 36, 40, 45, 50, 56, 63, 71, 80, 90, 101, 113, 127, 144, 162, 182, 203, 226,
    255, 255,
];
const B: [i32; 52] = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 6, 6, 7, 7, 8, 8,
    9, 9, 10, 10, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15, 16, 16, 17, 17, 18, 18,
];
const TC: [[i32; 52]; 3] = [
    [
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1,
        1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 6, 6, 7, 8, 9, 10, 11, 13,
    ],
    [
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1,
        1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 5, 5, 6, 7, 8, 8, 10, 11, 12, 13, 15, 17,
    ],
    [
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2,
        2, 3, 3, 3, 4, 4, 4, 5, 6, 6, 7, 8, 9, 10, 11, 13, 14, 16, 18, 20, 23, 25,
    ],
];

#[inline(always)]
fn filter(data: &mut [u8], k: usize, d: usize, q: usize, bs: usize, chroma: bool) {
    let (a, b) = (A[q], B[q]);
    let (p0, q0) = (data[k - d] as i32, data[k] as i32);
    if p0 == q0
        && data[k - 2 * d] == data[k + d]
        && data[k - 2 * d] == p0 as u8
        && data[k - 3 * d] == p0 as u8
        && data[k + 2 * d] == q0 as u8
        && bs < 4
    {
        return;
    }
    if (p0 - q0).abs() >= a {
        return;
    }
    let (p1, q1) = (data[k - 2 * d] as i32, data[k + d] as i32);
    if (p1 - p0).abs() >= b || (q1 - q0).abs() >= b {
        return;
    }
    let (p2, q2) = (data[k - 3 * d] as i32, data[k + 2 * d] as i32);
    let (ap, aq) = (
        !chroma && (p2 - p0).abs() < b,
        !chroma && (q2 - q0).abs() < b,
    );
    if bs == 4 {
        let strong = (p0 - q0).abs() < (a >> 2) + 2;
        if ap && strong {
            let p3 = data[k - 4 * d] as i32;
            data[k - d] = ((p2 + 2 * p1 + 2 * p0 + 2 * q0 + q1 + 4) >> 3) as u8;
            data[k - 2 * d] = ((p2 + p1 + p0 + q0 + 2) >> 2) as u8;
            data[k - 3 * d] = ((2 * p3 + 3 * p2 + p1 + p0 + q0 + 4) >> 3) as u8;
        } else {
            data[k - d] = ((2 * p1 + p0 + q1 + 2) >> 2) as u8
        }
        if aq && strong {
            let q3 = data[k + 3 * d] as i32;
            data[k] = ((q2 + 2 * q1 + 2 * q0 + 2 * p0 + p1 + 4) >> 3) as u8;
            data[k + d] = ((q2 + q1 + q0 + p0 + 2) >> 2) as u8;
            data[k + 2 * d] = ((2 * q3 + 3 * q2 + q1 + q0 + p0 + 4) >> 3) as u8;
        } else {
            data[k] = ((2 * q1 + q0 + p1 + 2) >> 2) as u8
        }
    } else {
        let t = TC[bs - 1][q];
        let lim = t + ap as i32 + aq as i32 + chroma as i32;
        let delta = ((4 * (q0 - p0) + p1 - q1 + 4) >> 3).clamp(-lim, lim);
        data[k - d] = (p0 + delta).clamp(0, 255) as u8;
        data[k] = (q0 - delta).clamp(0, 255) as u8;
        let avg = (p0 + q0 + 1) >> 1;
        if ap {
            data[k - 2 * d] = (p1 + ((p2 + avg - 2 * p1) >> 1).clamp(-t, t)) as u8;
        }
        if aq {
            data[k + d] = (q1 + ((q2 + avg - 2 * q1) >> 1).clamp(-t, t)) as u8;
        }
    }
}
pub fn apply(p: &mut Plane, cols: usize, v: &[Field], cnt: &[Counts], q: usize, chroma: bool) {
    let q = if chroma { transform::chroma(q) } else { q };
    if A[q] == 0 {
        return;
    }
    let unit = if chroma { 2 } else { 4 };
    let n = 4 * unit;
    for i in 0..v.len() {
        let (x, y) = (i % cols, i / cols);
        let start = p.index(x * n, y * n);
        let intra = v[i][0] == INTRA;
        let residual = cnt[i][..16].iter().any(|&c| c > 0);
        for vertical in [true, false] {
            let (d, along, inc, block, outer) = if vertical {
                (1, p.stride, 1, 1, x > 0)
            } else {
                (p.stride, 1, 4, cols, y > 0)
            };
            for edge in (0..4).step_by(if chroma { 2 } else { 1 }) {
                if edge == 0 && !outer {
                    continue;
                }
                if edge > 0 && !intra && !residual && v[i][0] == v[i][3] {
                    break;
                }
                let j = if edge == 0 { i - block } else { i };
                let base = if intra || v[j][0] == INTRA {
                    if edge == 0 {
                        4
                    } else {
                        3
                    }
                } else {
                    0
                };
                if base == 0
                    && !residual
                    && v[i] == v[j]
                    && v[i][0] == v[i][3]
                    && cnt[j][..16].iter().all(|&z| z == 0)
                {
                    continue;
                }
                for part in 0..4 {
                    let r = edge * inc + part * (if vertical { 4 } else { 1 });
                    let l = if edge == 0 { r + 3 * inc } else { r - inc };
                    let quadrant = |z: usize| z / 8 * 2 + (z % 4) / 2;
                    let a = v[i][quadrant(r)];
                    let b = v[j][quadrant(l)];
                    let bs = if base < 2 && (cnt[i][r] != 0 || cnt[j][l] != 0) {
                        2
                    } else if base == 0 && (a[0].abs_diff(b[0]) >= 4 || a[1].abs_diff(b[1]) >= 4) {
                        1
                    } else {
                        base
                    };
                    if bs == 0 {
                        continue;
                    }
                    let k = start + edge * unit * d + part * unit * along;
                    for z in 0..unit {
                        filter(&mut p.data, k + z * along, d, q, bs, chroma)
                    }
                }
            }
        }
    }
}
