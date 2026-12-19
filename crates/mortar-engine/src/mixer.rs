//! Interleaved stereo processing at the editor mix rate of 48 kHz.
use crate::model::Mix;
#[derive(Default)]
pub struct Strip {
    z1: [f32; 2],
    z2: [f32; 2],
}
impl Strip {
    pub fn process(&mut self, audio: &mut [f32], settings: &Mix) {
        if settings.mute {
            audio.fill(0.);
            return;
        }
        if settings.neutral() {
            return;
        }
        let gain = 10f32.powf(settings.db / 20.);
        let balance = [
            gain * (1. - settings.pan.max(0.)),
            gain * (1. + settings.pan.min(0.)),
        ];
        let omega = std::f32::consts::TAU * 80. / 48000.;
        let alpha = omega.sin() * std::f32::consts::FRAC_1_SQRT_2;
        let b = (1. + omega.cos()) / (2. * (1. + alpha));
        let a1 = -2. * omega.cos() / (1. + alpha);
        let a2 = (1. - alpha) / (1. + alpha);
        for (idx, sample) in audio.iter_mut().enumerate() {
            let n = idx % 2;
            if settings.eq {
                let x = b * *sample;
                let y = x + self.z1[n];
                self.z1[n] = self.z2[n] - 2. * x - a1 * y;
                self.z2[n] = x - a2 * y;
                *sample = y;
            }
            // Memoryless 3:1 log-domain transfer above -12.04 dBFS.
            if settings.compressor && sample.abs() > 0.25 {
                *sample = sample.signum() * 0.25 * (sample.abs().min(4.) * 4.).cbrt()
            }
            *sample *= balance[n]
        }
    }
}
#[test]
fn gain_pan_mute_and_dc_rejection() {
    let mut fx = Strip::default();
    let mut v = vec![1.; 9600];
    let mut m = Mix {
        pan: -1.,
        db: -6.,
        ..Mix::default()
    };
    fx.process(&mut v, &m);
    assert!((v[0] - 0.501187).abs() < 0.0001);
    assert_eq!(v[1], 0.);
    m.db = 0.;
    m.pan = 0.;
    m.eq = true;
    fx.process(&mut v, &m);
    assert!(v[9598].abs() < 0.001);
    m.eq = false;
    m.compressor = true;
    v.fill(1.);
    fx.process(&mut v, &m);
    assert!((v[1] - 0.39685).abs() < 0.0001);
    m.mute = true;
    fx.process(&mut v, &m);
    assert!(v.iter().all(|&x| x == 0.));
}
