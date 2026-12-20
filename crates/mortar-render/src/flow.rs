//! Reference implementation for the eight-pixel flow tiles.
pub fn interpolate(
    a: &[u8],
    b: &[u8],
    w: u32,
    h: u32,
    t: f32,
    flow: bool,
) -> Result<Vec<u8>, String> {
    if w == 0
        || h == 0
        || w.max(h) > 8192
        || a.len() != w as usize * h as usize * 4
        || a.len() != b.len()
        || !(0.0..=1.).contains(&t)
    {
        return Err("Invalid flow input".into());
    }
    let (w, h) = (w as i32, h as i32);
    let t = (t * 65536.).round() / 65536.;
    let table = std::array::from_fn::<_, 256, _>(|i| crate::reference::linear(i as f32 / 255.));
    let get = |src: &[u8], x: i32, y: i32, c: usize| {
        let v = src[((y.clamp(0, h - 1) * w + x.clamp(0, w - 1)) * 4) as usize + c] as usize;
        if c == 3 {
            v as f32 / 255.
        } else {
            table[v]
        }
    };
    let luma =
        |src: &[u8], x, y| (get(src, x, y, 0) + 2. * get(src, x, y, 1) + get(src, x, y, 2)) * 255.;
    let mix = |x: f32, y: f32, t: f32| x + (y - x) * t;
    let sample = |src: &[u8], x: f32, y: f32, c| {
        let (i, j) = (x.floor() as i32, y.floor() as i32);
        let row = |k| {
            mix(
                get(src, i, k, c) as f32,
                get(src, i + 1, k, c) as f32,
                x - x.floor(),
            )
        };
        mix(row(j), row(j + 1), y - y.floor())
    };
    let mut out = vec![0; a.len()];
    for y in (0..h).step_by(8) {
        for x in (0..w).step_by(8) {
            let cost = |dx: i32, dy: i32| {
                let mut sum = dx.abs() + dy.abs();
                for j in (y..y + 8).step_by(2) {
                    for i in (x..x + 8).step_by(2) {
                        sum += (luma(a, i, j) - luma(b, i + dx, j + dy)).abs() as i32
                    }
                }
                sum
            };
            let mut v = (0, 0);
            if flow {
                let mut best = cost(0, 0);
                for step in [4, 2, 1] {
                    let base = v;
                    for j in -1..=1 {
                        for i in -1..=1 {
                            let next = (base.0 + i * step, base.1 + j * step);
                            let s = cost(next.0, next.1);
                            if s < best {
                                v = next;
                                best = s
                            }
                        }
                    }
                }
                if best > 3000 {
                    v = (0, 0)
                }
            }
            let (dx, dy) = (v.0 as f32, v.1 as f32);
            for j in y..h.min(y + 8) {
                for i in x..w.min(x + 8) {
                    for c in 0..4 {
                        let s = sample(a, i as f32 - t * dx, j as f32 - t * dy, c);
                        let e = sample(b, i as f32 + (1. - t) * dx, j as f32 + (1. - t) * dy, c);
                        let v = mix(s, e, t);
                        out[((j * w + i) * 4) as usize + c] =
                            ((if c == 3 { v } else { crate::reference::srgb(v) }) * 255.).round()
                                as u8;
                    }
                }
            }
        }
    }
    Ok(out)
}
