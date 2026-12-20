//! Shared 48 kHz voice filter for native mixing and the audio worklet.
//! A sine window gives constant power at 50 percent overlap.
const N: usize = 256;
const H: usize = N / 2;
use std::f32::consts::PI;
type Bin = (f32, f32);
fn fft(a: &mut [Bin; N], inverse: bool) {
    for i in 0..N {
        let j = (i as u8).reverse_bits() as usize;
        if j > i {
            a.swap(i, j)
        }
    }
    let mut span = 2;
    while span <= N {
        let (s, c) = (if inverse { 2. } else { -2. } * PI / span as f32).sin_cos();
        for chunk in a.chunks_exact_mut(span) {
            let mut w = (1., 0.);
            for k in 0..span / 2 {
                let l = chunk[k];
                let r = chunk[k + span / 2];
                let t = (w.0 * r.0 - w.1 * r.1, w.1 * r.0 + w.0 * r.1);
                chunk[k] = (l.0 + t.0, l.1 + t.1);
                chunk[k + span / 2] = (l.0 - t.0, l.1 - t.1);
                w = (w.0 * c - w.1 * s, w.0 * s + w.1 * c)
            }
        }
        span *= 2
    }
}
#[derive(Clone, Copy, Default)]
struct Notch {
    prev: [f32; 4],
}
impl Notch {
    fn run(&mut self, v: f32, c: f32) -> f32 {
        let [x1, x2, y1, y2] = self.prev;
        let r = 0.9993;
        let y = v - c * x1 + x2 + c * r * y1 - r * r * y2;
        self.prev = [v, x1, y, y1];
        y
    }
}
pub struct Voice {
    previous: [f32; H],
    tail: [f32; H],
    window: [f32; N],
    floor: [f32; H + 1],
    gain: [f32; H + 1],
    hum: [Notch; 2],
    rate: f32,
}
impl Voice {
    pub fn new(rate: f32) -> Self {
        Self {
            previous: [0.; H],
            tail: [0.; H],
            window: std::array::from_fn(|i| ((i as f32 + 0.5) * PI / N as f32).sin()),
            floor: [0.001; H + 1],
            gain: [1.; H + 1],
            hum: Default::default(),
            rate,
        }
    }
    pub fn process(&mut self, pcm: &mut [f32], strength: f32) {
        let mut buf = [(0., 0.); N];
        let a = strength.clamp(0., 1.);
        let [c, d] = [50., 60.].map(|hz| 2. * (2. * PI * hz / self.rate).cos());
        for i in 0..H {
            let x = pcm[i];
            let clean = self.hum[0].run(x, c);
            let clean = self.hum[1].run(clean, d);
            buf[i].0 = self.previous[i] * self.window[i];
            self.previous[i] = x + (clean - x) * a;
            buf[i + H].0 = self.previous[i] * self.window[i + H];
        }
        fft(&mut buf, false);
        let power = |x: Bin| x.0 * x.0 + x.1 * x.1;
        let mut bands = [0., 0., 0.];
        for (i, &x) in buf.iter().take(H + 1).enumerate() {
            let hz = i as f32 * self.rate / N as f32;
            bands[if hz < 5000. {
                0
            } else if hz < 10500. {
                1
            } else {
                2
            }] += power(x)
        }
        let hiss = (bands[1] / (bands[0] + 0.01) * 2. - 0.25).clamp(0., 1.);
        let broadband = (bands[2] / 70.).clamp(0.00001, 0.4);
        for i in 0..=H {
            let p = power(buf[i]);
            let hz = i as f32 * self.rate / N as f32;
            let noise = &mut self.floor[i];
            *noise +=
                if p < *noise { 0.16 } else { 0.002 } * (p.min(broadband * 4. + 0.002) - *noise);
            let wiener = (1. - 1.7 * noise.max(broadband * 0.7) / (p + 1e-9)).clamp(0.08, 1.);
            let weight = if hz > 10500. {
                0.25
            } else if hz > 5000. {
                1. - 0.55 * hiss
            } else {
                1.
            };
            let target = 1. + a * (wiener * weight - 1.);
            let g = &mut self.gain[i];
            *g += if target > *g { 0.7 } else { 0.25 } * (target - *g);
            buf[i].0 *= *g;
            buf[i].1 *= *g;
            if i > 0 && i < H {
                buf[N - i] = (buf[i].0, -buf[i].1)
            }
        }
        fft(&mut buf, true);
        for i in 0..H {
            pcm[i] = self.tail[i] + buf[i].0 * self.window[i] / N as f32;
            self.tail[i] = buf[i + H].0 * self.window[i + H] / N as f32
        }
    }
}
pub fn isolate(pcm: &mut [f32], strength: f32) {
    if strength <= 0. {
        return;
    }
    let len = pcm.len() / 2;
    for ch in 0..2 {
        let mut voice = Voice::new(48000.);
        for n in 0..=len.div_ceil(H) {
            let mut block = [0.; H];
            for (i, x) in block.iter_mut().enumerate() {
                *x = pcm.get(2 * (n * H + i) + ch).copied().unwrap_or(0.)
            }
            voice.process(&mut block, strength);
            if n > 0 {
                for (i, x) in block.iter().enumerate() {
                    if let Some(dst) = pcm.get_mut(2 * ((n - 1) * H + i) + ch) {
                        *dst = *x
                    }
                }
            }
        }
    }
}
#[cfg(target_arch = "wasm32")]
mod worklet {
    use super::*;
    struct Processor {
        voices: [Voice; 2],
        samples: [f32; N],
    }
    #[no_mangle]
    pub fn init(rate: f32) -> *mut u8 {
        Box::into_raw(Box::new(Processor {
            voices: std::array::from_fn(|_| Voice::new(rate)),
            samples: [0.; N],
        }))
        .cast()
    }
    #[no_mangle]
    pub unsafe fn buffer(instance: *mut u8) -> *mut f32 {
        (*instance.cast::<Processor>()).samples.as_mut_ptr()
    }
    #[no_mangle]
    pub unsafe fn process(instance: *mut u8, strength: f32) {
        let state = &mut *instance.cast::<Processor>();
        for (channel, block) in state
            .voices
            .iter_mut()
            .zip(state.samples.chunks_exact_mut(H))
        {
            channel.process(block, strength)
        }
    }
}
#[test]
fn improves_speech_band_snr() {
    let mut seed = 3u32;
    let mut noisy = Vec::new();
    let mut clean = Vec::new();
    for n in 0..96000 {
        let t = n as f32 / 48000.;
        let v = 0.22 * (2. * PI * 750. * t).sin() + 0.06 * (2. * PI * 1500. * t).sin();
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let hum = 0.07 * (2. * PI * 60. * t).sin();
        let sample = v + hum + 0.09 * (seed as f32 / u32::MAX as f32 - 0.5);
        clean.extend([v, v]);
        noisy.extend([sample, sample]);
    }
    let err = |pcm: &[f32]| {
        pcm.iter()
            .zip(&clean)
            .skip(48000)
            .map(|(x, y)| (x - y).powi(2))
            .sum::<f32>()
    };
    let before = err(&noisy);
    isolate(&mut noisy, 1.);
    let gain = 10. * (before / err(&noisy)).log10();
    println!("SNR gain {gain:.2} dB");
    assert!(gain > 5.);
}
