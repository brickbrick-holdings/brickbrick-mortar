//! Deterministic reference for the compute pass, also usable without an adapter.
fn mix(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}
pub(crate) fn linear(x: f32) -> f32 {
    if x <= 0.04045 {
        x / 12.92
    } else {
        ((x + 0.055) / 1.055).powf(2.4)
    }
}
pub(crate) fn srgb(x: f32) -> f32 {
    if x <= 0.0031308 {
        x * 12.92
    } else {
        1.055 * x.powf(1. / 2.4) - 0.055
    }
}
// Seven equally spaced offsets per spline. Hue wraps across the red boundary.
fn spline(knots: &[f32; 7], t: f32, cyclic: bool) -> f32 {
    let u = t.clamp(0., 1.) * 6.;
    let i = (u.floor() as i32).min(5);
    let x = u - i as f32;
    let [a, b, c, d] = [i - 1, i, i + 1, i + 2].map(|k| {
        knots[if cyclic {
            k.rem_euclid(6)
        } else {
            k.clamp(0, 6)
        } as usize]
    });
    b + 0.5 * x * (c - a + x * (2. * a - 5. * b + 4. * c - d + x * (3. * (b - c) + d - a)))
}
fn secondary(rgb: [f32; 3], s: &[f32]) -> [f32; 3] {
    let [r, g, b] = rgb.map(|x| x.clamp(0., 1.));
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let chroma = max - min;
    let light = (max + min) * 0.5;
    let sat = chroma / (1. - (2. * light - 1.).abs()).max(1e-6);
    let hue = if chroma < 1e-6 {
        0.
    } else if r == max {
        ((g - b) / chroma).rem_euclid(6.) / 6.
    } else if g == max {
        ((b - r) / chroma + 2.) / 6.
    } else {
        ((r - g) / chroma + 4.) / 6.
    };
    let delta = (hue - s[1]).abs();
    let fade = |v: f32| (v * 24. + 0.5).clamp(0., 1.);
    let weight = if s[0] != 0. {
        fade(s[2] * 0.5 - delta.min(1. - delta))
            * fade(sat - s[3])
            * fade(light - s[4])
            * fade(s[5] - light)
    } else {
        1.
    };
    let k: [[f32; 7]; 7] = std::array::from_fn(|i| std::array::from_fn(|j| s[6 + i * 7 + j]));
    let h = (hue + spline(&k[4], hue, true)).rem_euclid(1.) * 6.;
    let saturation = (sat + spline(&k[5], hue, true)).clamp(0., 1.);
    let l = (light + spline(&k[6], hue, true)).clamp(0., 1.);
    let ch = (1. - (2. * l - 1.).abs()) * saturation;
    let mid = ch * (1. - (h.rem_euclid(2.) - 1.).abs());
    let raw = match h as u32 {
        0 => [ch, mid, 0.],
        1 => [mid, ch, 0.],
        2 => [0., ch, mid],
        3 => [0., mid, ch],
        4 => [mid, 0., ch],
        _ => [ch, 0., mid],
    };
    let lum = spline(&k[0], r * 0.2126 + g * 0.7152 + b * 0.0722, false);
    std::array::from_fn(|i| {
        let v = raw[i] + l - ch * 0.5;
        rgb[i] + weight * (v + lum + spline(&k[i + 1], v, false) - rgb[i])
    })
}
fn grade(p: &[f32], mut color: [f32; 3]) -> [f32; 3] {
    let n = p[9] as usize;
    let start = 29 + 3 * n.pow(3);
    if p.len() >= start + 4 {
        let a = &p[start..];
        let rgb = color.map(|v| (v * a[0].exp2() - 0.5) * a[1] + 0.5);
        let l = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
        color = std::array::from_fn(|i| mix(l, rgb[i], a[2]) + [0.15, 0., -0.15][i] * a[3]);
        if a.len() >= 13 {
            let t = l.clamp(0., 1.);
            for (wheel, weight) in
                a[4..13]
                    .chunks_exact(3)
                    .zip([(1. - t).powi(2), 2. * t * (1. - t), t * t])
            {
                let (x, y) = (wheel[0], wheel[1] * 0.866);
                for (v, d) in color.iter_mut().zip([x, -0.5 * x - y, -0.5 * x + y]) {
                    *v += weight * (0.32 * d + wheel[2] * 0.5);
                }
            }
        }
        if a.len() >= 68 {
            color = secondary(color, &a[13..]);
        }
    }
    if n < 2 {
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
    let packed = p[14] > 0. && (sw | sh) & 1 == 0 && src.len() == sw * sh * 3 / 2;
    let vector = if p[14] == 7. {
        if src.len() != 48 {
            return Err("Invalid vector descriptor".into());
        }
        Some(std::array::from_fn::<_, 12, _>(|i| {
            f32::from_le_bytes(src[4 * i..4 * i + 4].try_into().unwrap())
        }))
    } else {
        None
    };
    if bg.len() != w * h * 4 || (vector.is_none() && !packed && src.len() != sw * sh * 4) {
        return Err("Invalid surfaces".into());
    }
    let sample = |x: f32, y: f32| {
        if let Some(v) = &vector {
            return vector_pixel(
                v,
                x.floor() + 0.5 - sw as f32 * 0.5,
                y.floor() + 0.5 - sh as f32 * 0.5,
                sh as f32 / 1080.,
            );
        }
        let k = 4 * ((y as usize).min(sh - 1) * sw + (x as usize).min(sw - 1));
        let v: [f32; 4] = if packed {
            let n = k / 4;
            let uv = sw * sh + n / sw / 2 * sw + (n % sw & !1);
            [src[n], src[uv], src[uv + 1], 255].map(|v| v as f32 / 255.)
        } else {
            std::array::from_fn(|i| src[k + i] as f32 / 255.)
        };
        if p[14] < 0. {
            return [v[2], v[1], v[0], 1.];
        }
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
        let mut base = p;
        if extra.len() >= 92 {
            base = &p[..p.len() - extra.len() + (extra[81] as usize).min(81)];
            let mut inside = false;
            let mut dist = 1e9f32;
            for v in extra[83..].chunks_exact(9) {
                if v[0] == 11. {
                    let (dx, dy) = (x / sw as f32 - v[1], y / sh as f32 - v[2]);
                    let (ex, ey) = (v[3] - v[1], v[4] - v[2]);
                    let t = ((dx * ex + dy * ey) / (ex * ex + ey * ey).max(1e-12)).clamp(0., 1.);
                    dist = dist.min((dx - ex * t).powi(2) + (dy - ey * t).powi(2));
                    if (v[2] > y / sh as f32) != (v[4] > y / sh as f32) && dx < ex * dy / ey {
                        inside = !inside;
                    }
                    if v[8] > 0. {
                        let sd = if inside { dist.sqrt() } else { -dist.sqrt() } + v[6];
                        let f = (0.5 + sd / (2. * v[5].max(0.00001))).clamp(0., 1.);
                        let a = f * f * (3. - 2. * f);
                        fg[3] *= if v[7] > 0. { 1. - a } else { a };
                    }
                    continue;
                }
                let kind = v[0] as u8;
                let amt = v[1];
                let r = v[2];
                let key = &v[3..6];
                if amt == 0. {
                    continue;
                }
                let (u, vv) = (x / sw as f32 - 0.5, y / sh as f32 - 0.5);
                match kind {
                    1 => {
                        let d = ((0..3).map(|i| (fg[i] - key[i]).powi(2)).sum::<f32>()).sqrt()
                            * 0.57735027;
                        let z = ((d - amt - v[8] * 0.2) / v[6].max(0.001)).clamp(0., 1.);
                        let a = z * z * (3. - 2. * z);
                        fg[3] *= a;
                        let avg = (fg[0] + fg[1] + fg[2]) / 3.;
                        for i in 0..3 {
                            fg[i] = mix(fg[i], fg[i].min(avg), key[i] * v[7] * (1. - a))
                        }
                    }
                    2 => {
                        for c in &mut fg[..3] {
                            *c *= 1. - amt * ((u * u + vv * vv) * 2.4).clamp(0., 1.)
                        }
                    }
                    3 => {
                        let noise = |px: u32, py: u32, f: u32| {
                            let mut h = px
                                .wrapping_mul(1664525)
                                .wrapping_add(py.wrapping_mul(1013904223))
                                .wrapping_add(f.wrapping_mul(2246822519));
                            h = (h ^ (h >> 16)).wrapping_mul(2246822519);
                            h ^= h >> 13;
                            (h & 65535) as f32 / 65535. - 0.5
                        };
                        let l = (fg[0] * 0.2126 + fg[1] * 0.7152 + fg[2] * 0.0722).clamp(0., 1.);
                        let (a, b, k, frame) = (
                            x as u32,
                            y as u32,
                            r.round_ties_even().clamp(2., 5.) as u32,
                            extra[82] as u32,
                        );
                        let grain = mix(
                            noise(a, b, frame),
                            noise(a / k, b / k, frame.wrapping_add(311)),
                            0.52 * (1. - l),
                        ) * amt
                            * (l * (1. - l)).sqrt();
                        for channel in &mut fg[..3] {
                            *channel += grain
                        }
                    }
                    12 => {
                        let block = (r + 0.5).floor().max(1.);
                        let pixel = sample(
                            ((x / block).floor() + 0.5) * block,
                            ((y / block).floor() + 0.5) * block,
                        );
                        let dist = (x - key[0] * sw as f32).hypot(y - key[1] * sh as f32)
                            / sw.min(sh) as f32;
                        let t = ((dist - key[2] * 0.9) / (key[2] * 0.1 + 0.00001)).clamp(0., 1.);
                        for i in 0..3 {
                            fg[i] = mix(fg[i], pixel[i], amt * (1. - t * t * (3. - 2. * t)))
                        }
                    }
                    4 => {
                        fg[0] = mix(fg[0], sample(x + u * r, y + vv * r)[0], amt);
                        fg[2] = mix(fg[2], sample(x - u * r, y - vv * r)[2], amt)
                    }
                    5 => {
                        let a = sample(x - r, y - r)[3] * amt * (1. - fg[3]);
                        for i in 0..3 {
                            fg[i] = (fg[i] * fg[3] + key[i] * a) / (fg[3] + a).max(0.00001)
                        }
                        fg[3] += a;
                    }
                    6 | 7 => {
                        let t = v[6] * std::f32::consts::TAU;
                        let (dx, dy) = if kind == 7 {
                            (u, vv)
                        } else {
                            (t.cos(), t.sin())
                        };
                        let mut acc = [0.; 3];
                        for n in -4..=4 {
                            let a =
                                sample(x + dx * r * n as f32 * 0.25, y + dy * r * n as f32 * 0.25);
                            for i in 0..3 {
                                acc[i] += a[i]
                            }
                        }
                        for i in 0..3 {
                            fg[i] = mix(fg[i], acc[i] / 9., amt)
                        }
                    }
                    _ => {
                        let a = sample(x + r, y);
                        let b = sample(x - r, y);
                        let c = sample(x, y + r);
                        let d = sample(x, y - r);
                        let avg: [f32; 3] =
                            std::array::from_fn(|i| (a[i] + b[i] + c[i] + d[i]) * 0.25);
                        let scatter = |d: f32| {
                            [(x + d, y), (x - d, y), (x, y + d), (x, y - d)]
                                .iter()
                                .map(|&(u, v)| {
                                    let c = sample(u, v);
                                    (c[0] * 0.3 + c[1] * 0.6 + c[2] * 0.1 - 0.62).max(0.) / 0.38
                                })
                                .sum::<f32>()
                                * 0.25
                        };
                        let halo = if kind == 10 {
                            let dark = 1. - (fg[0] * 0.3 + fg[1] * 0.6 + fg[2] * 0.1).clamp(0., 1.);
                            let near = scatter(r * 0.45);
                            let far = scatter(r * 1.6);
                            std::array::from_fn::<_, 3, _>(|i| {
                                dark * (near * [0.68, 0.19, 0.045][i]
                                    + far * [0.32, 0.04, 0.008][i])
                            })
                        } else {
                            [0.; 3]
                        };
                        for i in 0..3 {
                            fg[i] += amt
                                * match kind {
                                    8 => fg[i] - avg[i],
                                    9 => (avg[i] - 0.42).max(0.),
                                    _ => halo[i],
                                }
                        }
                    }
                }
                for c in &mut fg[..3] {
                    *c = c.clamp(0., 1.)
                }
            }
        }
        let fg_rgb = grade(base, [fg[0], fg[1], fg[2]]);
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

fn vector_pixel(v: &[f32; 12], x: f32, y: f32, k: f32) -> [f32; 4] {
    let (w, h) = (v[1].max(0.5), v[2].max(0.5));
    let distance = |x: f32, y: f32| {
        let a = x.abs();
        let b = y.abs();
        let r = match v[0] as u8 {
            1 => v[3].min(w.min(h)),
            2 => return ((x / w).hypot(y / h) - 1.) * w.min(h),
            3 => return (a - w).max(b - h),
            4 => {
                let head = (h * 1.6).min(w);
                return ((-x - w).max(x - w + head).max(b - h * 0.24))
                    .min((w - head - x).max((x - w + b * head / h) * 0.65));
            }
            5 => w.min(h),
            _ => 0.,
        };
        let (dx, dy) = (a - w + r, b - h + r);
        dx.max(0.).hypot(dy.max(0.)) + dx.max(dy).min(0.) - r
    };
    let d = distance(x, y);
    let u = ((distance(x - 4. * k, y - 10. * k) + 8. * k) / (30. * k)).clamp(0., 1.);
    let shadow = v[5] * (1. - u * u * (3. - 2. * u));
    let full = (0.5 - d).clamp(0., 1.);
    let inside = (0.5 - d - v[4]).clamp(0., 1.);
    let alpha = full + (1. - full) * shadow;
    std::array::from_fn(|i| {
        if i == 3 {
            alpha
        } else {
            (inside * v[6 + i] + (full - inside) * v[9 + i]) / alpha.max(0.000001)
        }
    })
}
