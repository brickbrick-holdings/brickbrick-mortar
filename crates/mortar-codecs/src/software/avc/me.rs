use super::Mb;
pub type Vector = [i32; 2];
pub fn predict(m: &[Vector], w: usize) -> (Vector, Vector) {
    let i = m.len();
    let left = i % w != 0;
    let a = if left { m[i - 1] } else { [0; 2] };
    let b = if i >= w { m[i - w] } else { [0; 2] };
    let c = if i >= w && i % w + 1 < w {
        m[i - w + 1]
    } else if i >= w && left {
        m[i - w - 1]
    } else {
        [0; 2]
    };
    let median = if i < w {
        a
    } else {
        std::array::from_fn(|j| a[j].min(b[j]).max(c[j].min(a[j].max(b[j]))))
    };
    (
        median,
        if a == [0; 2] || b == [0; 2] {
            [0; 2]
        } else {
            median
        },
    )
}
pub fn sad(a: &Mb, b: &Mb) -> i32 {
    a.iter().zip(b).map(|(a, b)| a.abs_diff(*b) as i32).sum()
}
/// Integer luma motion means a half-sample chroma displacement on odd steps.
fn copy(src: &[Mb], w: usize, x: usize, y: usize, dst: &mut Mb) {
    let index = |x: usize, y: usize| &src[y / 16 * w + x / 16];
    for j in 0..16 {
        let sy = y + j;
        let t = x % 16;
        let off = (sy % 16) * 16;
        let row = &mut dst[j * 16..j * 16 + 16];
        row[..16 - t].copy_from_slice(&index(x, sy)[off + t..off + 16]);
        if t > 0 {
            row[16 - t..].copy_from_slice(&index(x + 16, sy)[off..off + t]);
        }
    }
    for base in [256, 320] {
        let u = x & 1;
        let v = y & 1;
        let chroma = |a: usize, b: usize| index(a * 2, b * 2)[base + b % 8 * 8 + a % 8] as u16;
        for j in 0..8 {
            for i in 0..8 {
                let a = x / 2 + i;
                let b = y / 2 + j;
                dst[base + j * 8 + i] = ((chroma(a, b)
                    + chroma(a + u, b)
                    + chroma(a, b + v)
                    + chroma(a + u, b + v)
                    + 2)
                    >> 2) as u8;
            }
        }
    }
}
fn luma(src: &Mb, prev: &[Mb], w: usize, x: usize, y: usize, bound: i32) -> i32 {
    let mut score = 0;
    for j in [0, 8, 4, 12, 2, 6, 10, 14] {
        let sy = y + j;
        let t = x % 16;
        let off = (sy % 16) * 16;
        let k = sy / 16 * w + x / 16;
        let mut row = [0u8; 16];
        row[..16 - t].copy_from_slice(&prev[k][off + t..off + 16]);
        if t != 0 {
            row[16 - t..].copy_from_slice(&prev[k + 1][off..off + t])
        }
        score += row
            .iter()
            .zip(&src[j * 16..j * 16 + 16])
            .map(|(a, b)| a.abs_diff(*b) as i32)
            .sum::<i32>();
        if score >= bound {
            break;
        }
    }
    score
}
pub fn search(
    src: &Mb,
    prev: &[Mb],
    i: usize,
    w: usize,
    mv: Vector,
    col: Vector,
    quality: usize,
) -> (Vector, Mb) {
    let x = (i % w * 16) as i32;
    let y = (i / w * 16) as i32;
    let mut best = [0, 0];
    let mut score = luma(src, prev, w, x as usize, y as usize, i32::MAX);
    if score < 100 {
        return (best, prev[i]);
    }
    let penalty = (quality as i32 - 15).max(1);
    let test = |v: Vector, best: &mut Vector, score: &mut i32| {
        let [a, b] = v;
        if v == *best
            || x + a < 0
            || y + b < 0
            || x + a + 16 > w as i32 * 16
            || y + b + 16 > (prev.len() / w * 16) as i32
            || a.abs() > 48
            || b.abs() > 48
        {
            return;
        }
        let bits = ((a - mv[0]).abs() + (b - mv[1]).abs() + 1).ilog2() as i32;
        let value = luma(src, prev, w, (x + a) as usize, (y + b) as usize, *score) + bits * penalty;
        if value < *score {
            *score = value;
            *best = v
        }
    };
    test(mv, &mut best, &mut score);
    test(col, &mut best, &mut score);
    for step in [1, 4, 2, 1] {
        if score < 110 {
            break;
        }
        let [a, b] = best;
        for v in [[a + step, b], [a - step, b], [a, b + step], [a, b - step]] {
            test(v, &mut best, &mut score)
        }
    }
    let mut block = prev[i];
    if best != [0, 0] {
        copy(
            prev,
            w,
            (x + best[0]) as usize,
            (y + best[1]) as usize,
            &mut block,
        )
    }
    (best, block)
}
