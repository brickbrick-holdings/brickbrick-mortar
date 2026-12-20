//! Point tracking in normalized source coordinates and independent audio clocks.
type Complex = [f64; 2];
fn mul([a, b]: Complex, [c, d]: Complex) -> Complex {
    [a * c - b * d, a * d + b * c]
}
fn fft(x: &mut [Complex], inverse: bool) {
    let n = x.len();
    for i in 1..n {
        let j = i.reverse_bits() >> (usize::BITS - n.trailing_zeros());
        if j > i {
            x.swap(i, j)
        }
    }
    let mut m = 2;
    while m <= n {
        let phase = std::f64::consts::TAU / m as f64 * if inverse { 1. } else { -1. };
        let step = [phase.cos(), phase.sin()];
        for block in x.chunks_exact_mut(m) {
            let (l, r) = block.split_at_mut(m / 2);
            let mut w = [1., 0.];
            for (a, b) in l.iter_mut().zip(r) {
                let v = mul(w, *b);
                *b = [a[0] - v[0], a[1] - v[1]];
                *a = [a[0] + v[0], a[1] + v[1]];
                w = mul(w, step);
            }
        }
        m *= 2;
    }
}
/// Positive offset means B's first sample occurs after A's first sample.
/// Low-pass and decimate 48 kHz stereo to a 6 kHz mono correlation signal.
pub fn offset(a: &[f32], b: &[f32]) -> Result<f64, String> {
    let n = (a.len() / 16 + b.len() / 16).next_power_of_two();
    if n > 1 << 22 || a.len().min(b.len()) < 48000 {
        return Err("Use at least half a second of common audio".into());
    }
    let spectrum = |v: &[f32]| {
        let mut x = vec![[0., 0.]; n];
        let mut energy = vec![0.];
        let mut last = 0.;
        for (z, b) in x.iter_mut().zip(v.chunks_exact(16)) {
            let y = b.iter().map(|v| *v as f64).sum::<f64>();
            z[0] = y - last;
            last = y;
            energy.push(energy.last().unwrap() + z[0] * z[0]);
        }
        fft(&mut x, false);
        (x, energy)
    };
    let (mut x, ea) = spectrum(a);
    let (y, eb) = spectrum(b);
    for (v, [r, i]) in x.iter_mut().zip(y) {
        *v = mul(*v, [r, -i]);
    }
    fft(&mut x, true);
    let (na, nb) = (ea.len() - 1, eb.len() - 1);
    let minimum = (na.min(nb) / 4).max(3000);
    let mut best = (0., 0isize);
    let mut scores = Vec::new();
    for lag in -(nb as isize - minimum as isize)..=(na - minimum) as isize {
        let (i, j) = (lag.max(0) as usize, (-lag).max(0) as usize);
        let count = (na - i).min(nb - j);
        let norm = ((ea[i + count] - ea[i]) * (eb[j + count] - eb[j])).sqrt();
        if norm < 1e-6 {
            continue;
        }
        let score = x[lag.rem_euclid(n as isize) as usize][0].abs() / n as f64 / norm;
        if score > best.0 {
            best = (score, lag)
        }
        if score > 0.14 {
            scores.push((score, lag))
        }
    }
    if best.0 < 0.15
        || scores
            .iter()
            .any(|(s, l)| l.abs_diff(best.1) > 60 && *s > best.0 * 0.97)
    {
        return Err("No unique waveform match. Choose clips with shared, distinct audio.".into());
    }
    Ok(best.1 as f64 / 6000.)
}

const R: i32 = 6;
fn patch(p: &[u8], w: usize, x: i32, y: i32, scale: f32) -> ([f32; 169], f32) {
    let mut v = [0.; 169];
    let mut sum = 0.;
    let h = (p.len() / w) as i32;
    for (i, t) in v.iter_mut().enumerate() {
        let a = (x + ((i as i32 % 13 - R) as f32 * scale).round() as i32).clamp(0, w as i32 - 1);
        let b = (y + ((i as i32 / 13 - R) as f32 * scale).round() as i32).clamp(0, h - 1);
        *t = p[b as usize * w + a as usize] as f32;
        sum += *t;
    }
    let mut ss = 0.;
    for t in &mut v {
        *t -= sum / 169.;
        ss += *t * *t
    }
    (v, ss.sqrt())
}
pub struct Tracker {
    point: (i32, i32),
    scale: f32,
    template: [f32; 169],
    w: usize,
    h: usize,
}
impl Tracker {
    pub fn new(p: &[u8], w: usize, x: f32, y: f32) -> Result<Self, String> {
        if w < 13
            || p.len() / w < 13
            || p.len() % w != 0
            || !(0.0..=1.).contains(&x)
            || !(0.0..=1.).contains(&y)
        {
            return Err("Invalid tracking point".into());
        }
        let h = p.len() / w;
        let point = (
            (x * (w - 1) as f32).round() as i32,
            (y * (h - 1) as f32).round() as i32,
        );
        let (mut template, n) = patch(p, w, point.0, point.1, 1.);
        if n < 36. {
            return Err("Select a point with visible texture or edges".into());
        }
        for t in &mut template {
            *t /= n;
        }
        Ok(Self {
            point,
            scale: 1.,
            template,
            w,
            h,
        })
    }
    pub fn step(&mut self, p: &[u8]) -> Result<[f32; 3], String> {
        if p.len() != self.w * self.h {
            return Err("Source dimensions changed".into());
        }
        let (x, y) = self.point;
        let mut best = (-1., self.point, self.scale);
        for s in [
            self.scale,
            (self.scale * 0.90).max(0.5),
            (self.scale * 1.11).min(2.),
        ] {
            for j in (y - 12).max(0)..=(y + 12).min(self.h as i32 - 1) {
                for i in (x - 12).max(0)..=(x + 12).min(self.w as i32 - 1) {
                    let (v, n) = patch(p, self.w, i, j, s);
                    if n < 12. {
                        continue;
                    }
                    let score = v
                        .iter()
                        .zip(&self.template)
                        .map(|(a, b)| a * b)
                        .sum::<f32>()
                        / n
                        - 0.00028 * ((x - i).pow(2) + (y - j).pow(2)) as f32
                        - (s - self.scale).abs() * 0.03;
                    if score > best.0 {
                        best = (score, (i, j), s)
                    }
                }
            }
        }
        if best.0 < 0.38 {
            return Err("Lost the tracking point. Trim the shot or pick another feature.".into());
        }
        self.point = best.1;
        self.scale = best.2;
        Ok([
            self.point.0 as f32 / (self.w - 1) as f32,
            self.point.1 as f32 / (self.h - 1) as f32,
            self.scale,
        ])
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signed_subframe_lag() {
        let samples: Vec<f32> = (0..96000u32)
            .map(|i| i.wrapping_mul(i + 17).wrapping_mul(9568981) as f32 / u32::MAX as f32)
            .collect();
        for (a, b, sign) in [
            (&samples[..], &samples[3216..], 1.),
            (&samples[3216..], &samples[..], -1.),
        ] {
            assert!((offset(a, b).unwrap() - sign * 3216. / 96000.).abs() < 1e-6);
        }
        assert!(offset(&vec![0.; 96000], &samples).is_err());
    }
    #[test]
    fn follows_translated_texture() {
        let mut a = vec![0; 64 * 48];
        for y in 19..30 {
            for x in 27..38 {
                a[y * 64 + x] = ((x * 5 + y * 17) % 253) as u8;
            }
        }
        let mut t = Tracker::new(&a, 64, 0.5, 0.5).unwrap();
        a.rotate_right(4 + 64 * 3);
        let [x, y, _] = t.step(&a).unwrap();
        assert!((x - 36. / 63.).abs() < 0.001 && (y - 27. / 47.).abs() < 0.001)
    }
}
