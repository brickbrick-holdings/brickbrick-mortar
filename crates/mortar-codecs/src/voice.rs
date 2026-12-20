//! A 48 kHz peaking filter, linked stereo compressor and ceiling for clips.
//! The offline copy, native mix and browser audio worklet share this kernel.
#[derive(Default)]
pub struct Voice {
    z: [[f64; 2]; 2],
    env: f64,
    coeff: [f64; 4],
    threshold: f64,
}
impl Voice {
    pub fn configure(&mut self, [hz, q, gain, threshold]: [f64; 4]) {
        let a = 10f64.powf(gain.clamp(-18., 18.) / 40.);
        let w = std::f64::consts::TAU * hz.clamp(30., 16000.) / 48000.;
        let alpha = w.sin() / (2. * q.clamp(0.1, 12.));
        let a0 = 1. + alpha / a;
        self.coeff = [
            (1. + alpha * a) / a0,
            -2. * w.cos() / a0,
            (1. - alpha * a) / a0,
            (1. - alpha / a) / a0,
        ];
        self.threshold = 10f64.powf(threshold.clamp(-60., 0.) / 20.);
    }
    pub fn process(&mut self, l: f32, r: f32) -> [f32; 2] {
        let [b0, b1, b2, a2] = self.coeff;
        let mut pair = [l as f64, r as f64];
        for (x, s) in pair.iter_mut().zip(&mut self.z) {
            let y = b0 * *x + s[0];
            s[0] = b1 * (*x - y) + s[1];
            s[1] = b2 * *x - a2 * y;
            *x = y;
        }
        let peak = pair[0].abs().max(pair[1].abs()).max(1e-10);
        self.env += (peak - self.env) * if peak > self.env { 0.00416 } else { 0.000208 };
        let scale = (self.threshold / self.env.max(self.threshold))
            .powf(0.75)
            .min(0.8912509381337456 / peak);
        pair.map(|v| (v * scale) as f32)
    }
}
#[cfg(test)]
mod tests {
    use super::Voice;
    #[test]
    fn selects_tone_and_links_stereo() {
        let amplitude = |freq, threshold| {
            let mut v = Voice::default();
            v.configure([freq, 2., -12., threshold]);
            let mut peak = 0f32;
            for n in 0..48000 {
                let x = 0.25 * (std::f32::consts::TAU * n as f32 / 96.).sin();
                let [l, r] = v.process(x, -x);
                assert_eq!(l, -r);
                if n >= 24000 {
                    peak = peak.max(l.abs());
                }
            }
            peak
        };
        assert!((amplitude(500., 0.) - 0.0628).abs() < 0.001);
        assert!(amplitude(2700., 0.) > 0.24);
        assert!(amplitude(2700., -36.) < 0.06);
    }
}
