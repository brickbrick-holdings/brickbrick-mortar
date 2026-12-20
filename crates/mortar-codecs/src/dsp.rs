#[path="rack.rs"]
pub mod rack;
use ebur128::{EbuR128, Mode};
use std::path::Path;
pub fn master(
    src: &Path,
    dest: &Path,
    hz: f64,
    q: f64,
    gain: f64,
    threshold: f64,
) -> Result<Option<f64>, String> {
    if !(30.0..=16000.).contains(&hz)
        || !(0.1..=12.).contains(&q)
        || !(-18.0..=18.).contains(&gain)
        || !(-60.0..=0.).contains(&threshold)
    {
        return Err("Invalid audio processing controls".into());
    }
    let err = |e: hound::Error| e.to_string();
    let mut input = hound::WavReader::open(src).map_err(err)?;
    let spec = input.spec();
    if spec.channels != 2
        || spec.sample_rate != 48000
        || spec.sample_format != hound::SampleFormat::Float
    {
        return Err("Expected 48 kHz stereo float PCM".into());
    }
    let mut out = hound::WavWriter::create(dest, spec).map_err(err)?;
    let mut meter = EbuR128::new(2, 48000, Mode::I).map_err(|e| e.to_string())?;
    let a = 10f64.powf(gain / 40.);
    let w = std::f64::consts::TAU * hz / 48000.;
    let alpha = w.sin() / (2. * q);
    let a0 = 1. + alpha / a;
    let (b0, b1, b2, a2) = (
        (1. + alpha * a) / a0,
        -2. * w.cos() / a0,
        (1. - alpha * a) / a0,
        (1. - alpha / a) / a0,
    );
    let mut z = [[0.; 2]; 2];
    let mut env = 0f64;
    let mut samples = input.samples::<f32>();
    let mut buf = vec![];
    let ceiling = 10f64.powf(-1. / 20.);
    while let Some(x) = samples.next() {
        let mut pair = [
            x.map_err(err)? as f64,
            samples
                .next()
                .ok_or("Incomplete stereo frame")?
                .map_err(err)? as f64,
        ];
        for (x, s) in pair.iter_mut().zip(z.iter_mut()) {
            let y = b0 * *x + s[0];
            s[0] = b1 * (*x - y) + s[1];
            s[1] = b2 * *x - a2 * y;
            *x = y
        }
        let peak = pair[0].abs().max(pair[1].abs()).max(1e-10);
        env += (peak - env) * if peak > env { 0.00416 } else { 0.000208 };
        let scale = 10f64
            .powf(-0.75 * (20. * env.log10() - threshold).max(0.) / 20.)
            .min(ceiling / peak);
        for v in pair {
            let s = (v * scale) as f32;
            out.write_sample(s).map_err(err)?;
            buf.push(s)
        }
        if buf.len() >= 9600 {
            meter.add_frames_f32(&buf).map_err(|e| e.to_string())?;
            buf.clear()
        }
    }
    if !buf.is_empty() {
        meter.add_frames_f32(&buf).map_err(|e| e.to_string())?
    }
    out.finalize().map_err(err)?;
    Ok(meter.loudness_global().ok().filter(|v| v.is_finite()))
}

/// Stream a complete mix through the integrated loudness meter before rendering.
pub struct Normalize(EbuR128);
impl Normalize {
    pub fn new() -> Result<Self, String> {
        EbuR128::new(2, 48000, Mode::I | Mode::TRUE_PEAK)
            .map(Self)
            .map_err(|e| e.to_string())
    }
    pub fn observe(&mut self, pcm: &[f32]) -> Result<(), String> {
        self.0.add_frames_f32(pcm).map_err(|e| e.to_string())
    }
    pub fn gain(&self) -> Result<f32, String> {
        self.gain_for(-16.)
    }
    pub fn gain_for(&self, target: f64) -> Result<f32, String> {
        if !(-40.0..=-5.).contains(&target) {
            return Err("Invalid LUFS target".into());
        }
        let lufs = self.0.loudness_global().map_err(|e| e.to_string())?;
        let peak = self
            .0
            .true_peak(0)
            .map_err(|e| e.to_string())?
            .max(self.0.true_peak(1).map_err(|e| e.to_string())?);
        let ratio = if lufs.is_finite() {
            10f64.powf((target - lufs) / 20.)
        } else {
            1.
        };
        Ok(ratio.min(0.89125094 / peak.max(1e-10)) as f32)
    }
}
#[test]
fn integrated_mix_at_target() {
    let mut song = (0..96000)
        .flat_map(|i| [0.023 * (i as f32 * 440. * std::f32::consts::TAU / 48000.).sin(); 2])
        .collect::<Vec<_>>();
    let mut meter = Normalize::new().unwrap();
    meter.observe(&song).unwrap();
    let gain = meter.gain().unwrap();
    for s in &mut song {
        *s *= gain
    }
    let mut check = Normalize::new().unwrap();
    check.observe(&song).unwrap();
    assert!((check.0.loudness_global().unwrap() + 16.).abs() < 0.5)
}

/// Streaming waveform similarity overlap-add on stereo 48 kHz samples.
/// Both channels share a lag so the stereo image stays coherent.
#[derive(Default)]
pub struct Wsola {
    tail: Vec<f32>,
    pending: std::collections::VecDeque<f32>,
    next: Option<i64>,
}
impl Wsola {
    pub fn render(
        &mut self,
        input: &[f32],
        offset: f64,
        rate: f64,
        output_start: i64,
        frames: usize,
    ) -> Vec<f32> {
        const H: usize = 480;
        if self.next != Some(output_start) {
            self.pending.clear();
            self.tail.clear();
        }
        self.next = Some(output_start + frames as i64);
        let dir = if rate < 0. { -1 } else { 1 };
        let read = |pos: i64, channel: usize| {
            if pos < 0 {
                return 0.;
            }
            input.get(pos as usize * 2 + channel).copied().unwrap_or(0.)
        };
        while self.pending.len() < frames * 2 {
            let expected = (offset + rate * (self.pending.len() / 2) as f64).round() as i64;
            let mut best = expected;
            if !self.tail.is_empty() {
                let score = |p: i64| {
                    let (mut dot, mut energy) = (0f32, 0f32);
                    for j in (0..H).step_by(4) {
                        for ch in 0..2 {
                            let a = read(p + dir * j as i64, ch);
                            let b = self.tail[2 * j + ch];
                            dot += a * b;
                            energy += a * a + b * b;
                        }
                    }
                    2. * dot / (energy + 1e-9) - (p - expected).abs() as f32 * 0.00002
                };
                let mut top = score(best);
                for delta in (-240..=240).step_by(4) {
                    let v = score(expected + delta);
                    if v > top {
                        best = expected + delta;
                        top = v
                    }
                }
                for p in best - 3..=best + 3 {
                    let v = score(p);
                    if v > top {
                        best = p;
                        top = v
                    }
                }
            }
            let no_tail = self.tail.is_empty();
            self.tail.resize(H * 2, 0.);
            for j in 0..H {
                let weight = if no_tail {
                    1.
                } else {
                    0.5 - 0.5 * (std::f32::consts::PI * j as f32 / H as f32).cos()
                };
                for ch in 0..2 {
                    let k = 2 * j + ch;
                    let old = self.tail[k];
                    self.pending
                        .push_back(old + (read(best + dir * j as i64, ch) - old) * weight);
                    self.tail[k] = read(best + dir * (j + H) as i64, ch);
                }
            }
        }
        self.pending.drain(..frames * 2).collect()
    }
}
#[cfg(test)]
mod pitch_tests {
    use super::*;
    #[test]
    fn pitch_survives_block_boundaries() {
        let samples = (0..144000)
            .flat_map(|i| [(std::f32::consts::TAU * 440. * i as f32 / 48000.).sin(); 2])
            .collect::<Vec<_>>();
        for rate in [0.5, 1.5, 2., -1.5] {
            let mut synth = Wsola::default();
            let mut out = vec![];
            for f in 0..30 {
                out.extend(synth.render(
                    &samples,
                    if rate > 0. { 1000. } else { 120000. } + rate * (f * 1600) as f64,
                    rate,
                    f * 1600,
                    1600,
                ))
            }
            let count = out
                .chunks_exact(2)
                .map(|v| v[0])
                .collect::<Vec<_>>()
                .windows(2)
                .filter(|v| v[0] <= 0. && v[1] > 0.)
                .count();
            assert!(count.abs_diff(440) < 4, "{rate} produced {count} Hz");
            assert!(out.chunks_exact(2).all(|p| p[0] == p[1]));
        }
    }
}

#[path = "isolation.rs"]
pub mod isolation;
