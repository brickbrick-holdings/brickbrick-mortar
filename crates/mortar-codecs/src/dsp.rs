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
        let lufs = self.0.loudness_global().map_err(|e| e.to_string())?;
        let peak = self
            .0
            .true_peak(0)
            .map_err(|e| e.to_string())?
            .max(self.0.true_peak(1).map_err(|e| e.to_string())?);
        let ratio = if lufs.is_finite() {
            10f64.powf((-16. - lufs) / 20.)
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
