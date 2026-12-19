use super::{transform::satd, Mb};
pub fn intra(src: &Mb, back: &[Mb], stride: usize) -> (Mb, usize, usize) {
    let i = back.len();
    let top = i >= stride;
    let left = i % stride != 0;
    let mut pred = [128; 384];
    let mut modes = [0; 2];
    for color in 0..2 {
        let w = 16 >> color;
        let mut best = i32::MAX;
        for mode in 0..4 {
            if (mode == 0 && !top) || (mode == 1 && !left) || (mode == 3 && !(left && top)) {
                continue;
            }
            let mut score = 0;
            let mut p = [128; 384];
            for offset in if color == 0 {
                &[0][..]
            } else {
                &[256, 320][..]
            } {
                let a = |x: usize| back[i - stride][offset + w * (w - 1) + x] as i32;
                let l = |y: usize| back[i - 1][offset + w - 1 + w * y] as i32;
                match mode {
                    0 => {
                        for y in 0..w {
                            for x in 0..w {
                                p[offset + y * w + x] = a(x) as u8
                            }
                        }
                    }
                    1 => {
                        for y in 0..w {
                            p[offset + y * w..offset + (y + 1) * w].fill(l(y) as u8)
                        }
                    }
                    2 => {
                        let step = if color == 0 { 16 } else { 4 };
                        for y in (0..w).step_by(step) {
                            for x in (0..w).step_by(step) {
                                let mut count = 0;
                                let mut sum = 0;
                                if top && !(left && x == 0 && y != 0) {
                                    count += step;
                                    sum += (x..x + step).map(a).sum::<i32>()
                                }
                                if left && !(top && x != 0 && y == 0) {
                                    count += step;
                                    sum += (y..y + step).map(l).sum::<i32>()
                                }
                                if count > 0 {
                                    let v = (sum + count as i32 / 2) / count as i32;
                                    for j in y..y + step {
                                        p[offset + j * w + x..offset + j * w + x + step]
                                            .fill(v as u8)
                                    }
                                }
                            }
                        }
                    }
                    _ => {
                        let corner = back[i - stride - 1][offset + w * w - 1] as i32;
                        let slope = |f: &dyn Fn(usize) -> i32| {
                            let v = (1..=w / 2)
                                .map(|r| {
                                    r as i32
                                        * (f(w / 2 - 1 + r)
                                            - if r == w / 2 { corner } else { f(w / 2 - 1 - r) })
                                })
                                .sum::<i32>();
                            if w == 16 {
                                (5 * v + 32) >> 6
                            } else {
                                (17 * v + 16) >> 5
                            }
                        };
                        let (u, v, dc) = (slope(&a), slope(&l), 16 * (a(w - 1) + l(w - 1)));
                        for y in 0..w {
                            for x in 0..w {
                                p[offset + y * w + x] =
                                    ((dc + u * (x as i32 - w as i32 / 2 + 1)
                                        + v * (y as i32 - w as i32 / 2 + 1)
                                        + 16)
                                        >> 5)
                                        .clamp(0, 255) as u8
                            }
                        }
                    }
                }
                for y in (0..w).step_by(4) {
                    for x in (0..w).step_by(4) {
                        score += satd(std::array::from_fn(|k| {
                            let j = offset + (y + k / 4) * w + x + k % 4;
                            src[j] as i32 - p[j] as i32
                        }))
                    }
                }
            }
            if score < best {
                best = score;
                modes[color] = mode;
                let r = if color == 0 { 0..256 } else { 256..384 };
                pred[r.clone()].copy_from_slice(&p[r])
            }
        }
    }
    (pred, modes[0], [2, 1, 0, 3][modes[1]])
}
