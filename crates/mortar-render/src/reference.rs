//! Deterministic reference for the compute pass, also usable without an adapter.
fn mix(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}
fn linear(x: f32) -> f32 {
    if x <= 0.04045 {
        x / 12.92
    } else {
        ((x + 0.055) / 1.055).powf(2.4)
    }
}
fn srgb(x: f32) -> f32 {
    if x <= 0.0031308 {
        x * 12.92
    } else {
        1.055 * x.powf(1. / 2.4) - 0.055
    }
}
fn grade(p: &[f32], color: [f32; 3]) -> [f32; 3] {
    let n = p[9] as usize;
    if n < 2 {
        if p.len() >= 33 {
            let v = color.map(|x| (x * p[29].exp2() - 0.5) * p[30] + 0.5);
            let l = v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722;
            return std::array::from_fn(|i| mix(l, v[i], p[31]) + [0.15, 0., -0.15][i] * p[32]);
        }
        return color;
    }
    let pos = color.map(|v| v.clamp(0., 1.) * (n - 1) as f32);
    let mut out = [0.; 3];
    for k in 0..8 {
        let mut index = 0;
        let mut wt = 1.;
        for i in (0..3).rev() {
            let t = pos[i].fract();
            let hi = k >> i & 1;
            index = index * n + ((pos[i] as usize + hi).min(n - 1));
            wt *= if hi == 0 { 1. - t } else { t };
        }
        for c in 0..3 {
            out[c] += wt * p[16 + index * 3 + c]
        }
    }
    out
}
fn blend(a: [f32; 3], b: [f32; 3], mode: u8) -> [f32; 3] {
    let luma = |v: [f32; 3]| v[0] * 0.3 + v[1] * 0.59 + v[2] * 0.11;
    let overlay = |x: f32, y: f32| {
        if x <= 0.5 {
            2. * x * y
        } else {
            1. - 2. * (1. - x) * (1. - y)
        }
    };
    std::array::from_fn(|i| {
        let (x, y) = (a[i], b[i]);
        match mode {
            1 => x * y,
            2 => x + y - x * y,
            3 => overlay(x, y),
            4 => {
                let d = if x < 0.25 {
                    ((16. * x - 12.) * x + 4.) * x
                } else {
                    x.sqrt()
                };
                if y <= 0.5 {
                    x - (1. - 2. * y) * x * (1. - x)
                } else {
                    x + (2. * y - 1.) * (d - x)
                }
            }
            5 => overlay(y, x),
            6 => x + y,
            7 => x.min(y),
            8 => x.max(y),
            9 => (x - y).abs(),
            10 => x + y - 2. * x * y,
            11 => y + luma(a) - luma(b),
            _ => y,
        }
        .clamp(0., 1.)
    })
}
fn coverage(a: &[f32], x: f32, y: f32) -> f32 {
    if a.len() < 12 {
        return 1.;
    }
    if x < a[8] || y < a[9] || x >= a[10] || y >= a[11] {
        return 0.;
    }
    if a[1] == 0. {
        return 1.;
    }
    let (u, v) = ((x - a[4]).abs() * 2. / a[6], (y - a[5]).abs() * 2. / a[7]);
    let distance = if a[1] == 1. { u.max(v) } else { u.hypot(v) };
    let f = if a[3] == 0. {
        if distance <= 1. {
            1.
        } else {
            0.
        }
    } else {
        let t = ((1. - distance) / a[3] + 0.5).clamp(0., 1.);
        t * t * (3. - 2. * t)
    };
    if a[2] > 0. {
        1. - f
    } else {
        f
    }
}
pub fn layer(bg: &[u8], src: &[u8], p: &[f32]) -> Result<Vec<u8>, String> {
    if p.len() < 16
        || p.iter().any(|v| !v.is_finite())
        || p[..4].iter().any(|&v| !(1.0..=65536.).contains(&v))
        || p[6] <= 0.
        || !(0.0..=65.).contains(&p[9])
        || p.len() < 16 + 3 * (p[9] as usize).pow(3)
    {
        return Err("Invalid layer".into());
    }
    let [w, h, sw, sh] = [p[0], p[1], p[2], p[3]].map(|v| v as usize);
    if bg.len() != w * h * 4 || src.len() != sw * sh * 4 {
        return Err("Invalid surfaces".into());
    }
    let sample = |x: f32, y: f32| {
        let k = 4 * ((y as usize).min(sh - 1) * sw + (x as usize).min(sw - 1));
        let v: [f32; 4] = std::array::from_fn(|i| src[k + i] as f32 / 255.);
        if p[14] == 0. {
            return v;
        }
        let y = (v[0] - 16. / 255.) * 1.164;
        let u = v[1] - 128. / 255.;
        let v = v[2] - 128. / 255.;
        if p[14] == 2. {
            return [y + 1.793 * v, y - 0.213 * u - 0.533 * v, y + 2.112 * u, 1.];
        }
        [y + 1.596 * v, y - 0.392 * u - 0.813 * v, y + 2.017 * u, 1.]
    };
    let extra = &p[16 + 3 * (p[9] as usize).pow(3)..];
    let mut out = bg.to_vec();
    let (sin, cos) = p[7].sin_cos();
    for (i, dst) in out.chunks_exact_mut(4).enumerate() {
        let x = (i % w) as f32 + 0.5;
        let y = (i / w) as f32 + 0.5;
        let (u, v) = (x / p[0], y / p[1]);
        let (dx, dy) = (x - p[4] * p[0], y - p[5] * p[1]);
        let (x, y) = (
            (cos * dx + sin * dy) / p[6] + p[2] * 0.5,
            (-sin * dx + cos * dy) / (p[6] * extra.get(12).copied().unwrap_or(1.).max(0.05))
                + p[3] * 0.5,
        );
        if !(0.0..p[2]).contains(&x) || !(0.0..p[3]).contains(&y) {
            continue;
        }
        let matte = coverage(extra, x / p[2], y / p[3]);
        if matte == 0. {
            continue;
        }
        let r = (u - 0.5).hypot(v - 0.5) * std::f32::consts::SQRT_2;
        let m = p[11];
        if match p[10] as i32 {
            1 => u < 1. - m,
            2 => u > m,
            3 => u + v > m * 2.,
            4 => r > m,
            5 => r < 1. - m,
            _ => false,
        } {
            continue;
        }
        let (l, t) = ((x - 0.5).floor(), (y - 0.5).floor());
        let (a, b) = (x - 0.5 - l, y - 0.5 - t);
        let (lt, rt, lb, rb) = (
            sample(l, t),
            sample(l + 1., t),
            sample(l, t + 1.),
            sample(l + 1., t + 1.),
        );
        let mut fg: [f32; 4] =
            std::array::from_fn(|i| mix(mix(lt[i], rt[i], a), mix(lb[i], rb[i], a), b));
        if p[15] > 0. {
            let mut sum = [0f32; 4];
            let mut total = 0.;
            for j in -4..=4 {
                for i in -4..=4 {
                    let weight = (-0.125 * ((i * i + j * j) as f32)).exp();
                    let offset = |v: i32| {
                        let z = v as f32 * p[15] * 0.5;
                        z.round_ties_even()
                    };
                    let pixel = sample(x + offset(i), y + offset(j));
                    for k in 0..3 {
                        sum[k] += linear(pixel[k].clamp(0., 1.)) * pixel[3] * weight
                    }
                    sum[3] += pixel[3] * weight;
                    total += weight;
                }
            }
            for k in 0..3 {
                fg[k] = srgb(sum[k] / sum[3].max(0.00001))
            }
            fg[3] = sum[3] / total;
        }
        let fg_rgb = grade(p, [fg[0], fg[1], fg[2]]);
        let rgb = blend(
            std::array::from_fn(|k| dst[k] as f32 / 255.),
            fg_rgb.map(|v| mix(v, p[13], p[12]).clamp(0., 1.)),
            extra.first().copied().unwrap_or(0.) as u8,
        );
        for k in 0..3 {
            let old = linear(dst[k] as f32 / 255.);
            let new = linear(rgb[k]);
            dst[k] =
                (255. * srgb(mix(old, new, (fg[3] * p[8] * matte).clamp(0., 1.)))).round() as u8;
        }
        dst[3] = 255;
    }
    Ok(out)
}
