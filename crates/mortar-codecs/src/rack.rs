//! The native mixer and Web Audio worklet both run this 48 kHz stereo kernel.
//! State survives arbitrary buffer boundaries. No allocation in the sample loop.
pub const BANDS: [[f32; 3]; 5] = [
    [80., 0., 0.70710677],
    [160., 0., 1.],
    [750., 0., 1.],
    [2800., 0., 1.],
    [8500., 0., 1.],
];
pub const N: usize = 25;
pub fn coeff(i: usize, band: [f32; 3]) -> [f32; 5] {
    let [freq, gain, q] = band;
    let (s, c) = (std::f32::consts::TAU * freq.clamp(20., 20000.) / 48000.).sin_cos();
    let alpha = s / (2. * q.clamp(0.1, 16.));
    let a = 10f32.powf(gain.clamp(-24., 24.) / 40.);
    let k = (2. * a).sqrt() * s;
    let (p, m) = (a + 1., a - 1.);
    let [b0, b1, b2, a0, a1, a2] = match i {
        0 => [
            (1. + c) * 0.5,
            -1. - c,
            (1. + c) * 0.5,
            1. + alpha,
            -2. * c,
            1. - alpha,
        ],
        1 => [
            a * (p - m * c + k),
            2. * a * (m - p * c),
            a * (p - m * c - k),
            p + m * c + k,
            -2. * (m + p * c),
            p + m * c - k,
        ],
        4 => [
            a * (p + m * c + k),
            -2. * a * (m + p * c),
            a * (p + m * c - k),
            p - m * c + k,
            2. * (m - p * c),
            p - m * c - k,
        ],
        _ => [
            1. + alpha * a,
            -2. * c,
            1. - alpha * a,
            1. + alpha / a,
            -2. * c,
            1. - alpha / a,
        ],
    };
    [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]
}
#[derive(Default)]
struct Tap {
    buf: Vec<f32>,
    index: usize,
}
impl Tap {
    fn resize(&mut self, n: usize) {
        if self.buf.len() != n {
            self.buf = vec![0.; n];
            self.index = 0;
        }
    }
    fn push(&mut self, x: f32, g: f32) -> f32 {
        let v = self.buf[self.index];
        self.buf[self.index] = x + v * g;
        self.index = (self.index + 1) % self.buf.len();
        v
    }
}
#[derive(Default)]
struct Lane {
    state: [[f32; 2]; 5],
    low: f32,
    mid: f32,
    env: [f32; 3],
    delay: Tap,
    room: [Tap; 4],
    history: [f32; 3],
    reduction: f32,
}
impl Lane {
    fn dynamics(&mut self, x: f32) -> f32 {
        self.low += 0.02584 * (x - self.low);
        self.mid += 0.32477 * (x - self.mid);
        let bands = [self.low, self.mid - self.low, x - self.mid];
        let mut y = 0.;
        for (i, b) in bands.into_iter().enumerate() {
            let v = &mut self.env[i];
            *v += (b.abs() - *v) * if b.abs() > *v { 0.02 } else { 0.00026 };
            let t = [0.24, 0.19, 0.14][i];
            y += b * (t / v.max(t)).powf(0.66);
        }
        y
    }
    fn limit(&mut self, x: f32) -> f32 {
        // Four-phase Catmull-Rom intersample peak detector and linked release.
        let [a, b, c] = self.history;
        self.history = [b, c, x];
        let mut peak = x.abs().max(c.abs()).max(b.abs());
        for t in [0.25, 0.5, 0.75] {
            let y = b + 0.5
                * t
                * ((c - a) + t * ((2. * a - 5. * b + 4. * c - x) + t * (3. * (b - c) + x - a)));
            peak = peak.max(y.abs())
        }
        self.reduction = (self.reduction * 0.99975).max(1. - 0.891251 / peak.max(0.891251));
        // Bound cubic overshoot even for discontinuous full-scale transients.
        x.signum() * (x.abs() * (1. - self.reduction)).min(0.891251 / 1.25)
    }
}
#[derive(Default)]
pub struct Rack {
    lanes: [Lane; 2],
    coefficients: [[f32; 5]; 5],
    controls: [f32; N],
    balance: [f32; 2],
}
impl Rack {
    pub fn configure(&mut self, p: [f32; N]) {
        self.controls = p;
        let g = 10f32.powf(p[0] / 20.);
        self.balance = [g * (1. - p[1].max(0.)), g * (1. + p[1].min(0.))];
        for i in 0..5 {
            self.coefficients[i] = coeff(i, p[10 + 3 * i..13 + 3 * i].try_into().unwrap());
        }
        for (ch, l) in self.lanes.iter_mut().enumerate() {
            if p[8] > 0. {
                l.delay
                    .resize((1440000. / p[9].clamp(30., 300.)).round() as usize)
            } else {
                l.delay = Tap::default()
            }
            for (i, t) in l.room.iter_mut().enumerate() {
                if p[7] > 0. {
                    t.resize([1429, 1867, 2131, 2591][i] + ch * 31)
                } else {
                    *t = Tap::default()
                }
            }
        }
    }
    pub fn process(&mut self, a: &mut [f32]) {
        let p = &self.controls;
        if p[2] > 0. {
            a.fill(0.);
            return;
        }
        for (idx, v) in a.iter_mut().enumerate() {
            let n = idx % 2;
            let l = &mut self.lanes[n];
            let mut x = *v;
            if p[3] > 0. {
                for (i, &[b0, b1, b2, a1, a2]) in self.coefficients.iter().enumerate() {
                    let z = &mut l.state[i];
                    let y = b0 * x + z[0];
                    z[0] = b1 * x - a1 * y + z[1];
                    z[1] = b2 * x - a2 * y;
                    x = y;
                }
            }
            if p[4] > 0. && x.abs() > 0.25 {
                x = x.signum() * 0.25 * (x.abs().min(4.) * 4.).cbrt()
            }
            if p[5] > 0. {
                x = l.dynamics(x)
            }
            let dry = x;
            if p[7] > 0. {
                for (i, t) in l.room.iter_mut().enumerate() {
                    x += 0.25 * p[7] * t.push(dry, 0.7 - i as f32 * 0.04)
                }
            }
            if p[8] > 0. {
                x += p[8] * l.delay.push(dry, 0.38)
            }
            x *= self.balance[n];
            *v = if p[6] > 0. { l.limit(x) } else { x };
        }
    }
}
#[test]
fn worklet_native_blocks_match() {
    let mut p = [0.; N];
    p[3..10].copy_from_slice(&[1., 1., 1., 1., 0.5, 0.4, 120.]);
    for (i, b) in BANDS.iter().enumerate() {
        p[10 + i * 3..13 + i * 3].copy_from_slice(b)
    }
    p[17] = 5.;
    let mut one = Rack::default();
    one.configure(p);
    let mut input = vec![0.; 60000];
    input[0] = 3.;
    input[1] = -3.;
    let mut chunks = input.clone();
    one.process(&mut input);
    let mut stream = Rack::default();
    stream.configure(p);
    for block in chunks.chunks_mut(256) {
        stream.process(block)
    }
    assert_eq!(chunks, input);
    assert!(input.iter().all(|v| v.abs() < 0.892));
    assert!(input[24000].abs() > 0.001 && input[2858].abs() > 0.001);
}
