//! A bounded foreground estimator. The outer border seeds a background
//! palette. Color distance and a center prior drive an edge-aware soft key.
//! Use a source-relative neighbor, never playback history, for random seeks.
type Pixel = [f32; 3];
fn delta(a: Pixel, b: Pixel) -> f32 {
    (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)
}
fn sample(data: &[u8], i: usize) -> Pixel {
    std::array::from_fn(|k| data[4 * i + k] as f32)
}
fn palette(data: &[u8], w: usize, h: usize) -> Vec<Pixel> {
    let mut bins = [([0f32; 3], 0usize); 512];
    for n in 0..96 {
        let x = n * (w - 1) / 95;
        let y = n * (h - 1) / 95;
        for i in [x, y * w, y * w + w - 1, (h - 1) * w + x] {
            if data[4 * i + 3] < 128 {
                continue;
            }
            let p = sample(data, i);
            let (sum, count) = &mut bins
                [(p[0] as usize / 32) * 64 + (p[1] as usize / 32) * 8 + p[2] as usize / 32];
            for k in 0..3 {
                sum[k] += p[k]
            }
            *count += 1;
        }
    }
    bins.sort_unstable_by_key(|(_, n)| std::cmp::Reverse(*n));
    bins.into_iter()
        .take(12)
        .filter(|(_, n)| *n >= 4)
        .map(|(p, n)| p.map(|v| v / n as f32))
        .collect()
}
fn confidence(p: Pixel, bg: &[Pixel], level: f32) -> f32 {
    let d = bg
        .iter()
        .map(|b| delta(*b, p))
        .fold(255f32.powi(2), f32::min)
        .sqrt();
    ((d - level) / 32. + 0.5).clamp(0., 1.)
}
pub fn isolate(
    data: &mut [u8],
    past: Option<&[u8]>,
    w: usize,
    h: usize,
    controls: [f32; 4],
) -> Result<(), String> {
    if w == 0
        || h == 0
        || w.checked_mul(h).and_then(|n| n.checked_mul(4)) != Some(data.len())
        || past.is_some_and(|x| x.len() != data.len())
        || controls.iter().any(|x| !x.is_finite())
    {
        return Err("Invalid subject frame".into());
    }
    let [threshold, choke, feather, blur] = controls;
    let bg = palette(data, w, h);
    let old = past.map(|x| palette(x, w, h));
    let mut matte = vec![0.; w * h];
    for (i, v) in matte.iter_mut().enumerate() {
        let x = (i % w) as f32 / w as f32 - 0.5;
        let y = (i / w) as f32 / h as f32 - 0.5;
        let level =
            threshold.clamp(0., 1.) * 145. + (x * x + y * y) * 60. + choke.clamp(-1., 1.) * 48.;
        let p = sample(data, i);
        *v = confidence(p, &bg, level);
        if let (Some(prev), Some(colors)) = (past, &old) {
            let q = sample(prev, i);
            let stable = 0.32 * (1. - delta(p, q) / 3600.).max(0.);
            *v += (confidence(q, colors, level) - *v) * stable;
        }
    }
    // Two sliding box filters keep the cost independent of the radius.
    let radius = ((w.min(h) as f32 * feather.clamp(0., 1.) * 0.04).round() as usize).min(48);
    if radius > 0 {
        let mut tmp = vec![0.; w * h];
        box_pass(&matte, &mut tmp, w, h, 1, w, radius);
        box_pass(&tmp, &mut matte, h, w, w, 1, radius);
    }
    let radius = (w.min(h) as f32 * blur.clamp(0., 1.) * 0.07).ceil() as usize;
    if radius > 0 {
        let mut planar = vec![0.; w * h];
        let mut tmp = planar.clone();
        for k in 0..3 {
            for (i, v) in planar.iter_mut().enumerate() {
                *v = data[i * 4 + k] as f32;
            }
            box_pass(&planar, &mut tmp, w, h, 1, w, radius);
            box_pass(&tmp, &mut planar, h, w, w, 1, radius);
            for (i, m) in matte.iter().enumerate() {
                let x = &mut data[4 * i + k];
                *x = (planar[i] + (*x as f32 - planar[i]) * m).round() as u8;
            }
        }
    } else {
        for (px, m) in data.chunks_exact_mut(4).zip(matte) {
            px[3] = (px[3] as f32 * m).round() as u8
        }
    }
    Ok(())
}
fn box_pass(
    src: &[f32],
    dst: &mut [f32],
    n: usize,
    lines: usize,
    step: usize,
    row: usize,
    r: usize,
) {
    for j in 0..lines {
        let base = j * row;
        let mut sum: f32 = (0..r.min(n)).map(|i| src[base + i * step]).sum();
        for i in 0..n {
            if i + r < n {
                sum += src[base + (i + r) * step]
            }
            if i > r {
                sum -= src[base + (i - r - 1) * step]
            }
            dst[base + i * step] = sum / ((i + r + 1).min(n) - i.saturating_sub(r)) as f32;
        }
    }
}
#[test]
fn foreground_is_stable_on_seek_and_respects_alpha() {
    let mut src = [12, 34, 52, 255].repeat(64 * 64);
    for y in 14..50 {
        for x in 14..50 {
            src[(64 * y + x) * 4] = 240
        }
    }
    let mut v = src.clone();
    isolate(&mut v, Some(&src), 64, 64, [0.3, 0., 0.6, 0.]).unwrap();
    assert_eq!(v[3], 0);
    assert_eq!(v[(32 * 64 + 32) * 4 + 3], 255);
    assert!((1..255).contains(&v[(32 * 64 + 14) * 4 + 3]));
    let mut second = src.clone();
    isolate(&mut second, None, 64, 64, [0.3, 0., 0.6, 0.]).unwrap();
    assert_eq!(second, v);
    isolate(&mut src, None, 64, 64, [0.3, 0., 0.6, 0.6]).unwrap();
    assert_eq!(src[3], 255);
    assert!(src[(32 * 64 + 13) * 4] > 12);
}
