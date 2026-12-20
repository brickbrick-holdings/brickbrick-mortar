use crate::lifecycle::MediaChild;
use crate::media::{cmd, msg, Studio, R};
use std::{collections::VecDeque, process::Stdio};
use tokio::io::AsyncReadExt;

use crate::model::{BeatMark, Drum};
const N: usize = 2048;
const HOP: usize = 480;

#[derive(Clone, Debug, serde::Serialize)]
pub struct Hit {
    pub seconds: f64,
    pub kind: Drum,
    pub strength: f32,
}
struct Candidate {
    at: usize,
    power: f32,
    bands: [f32; 4],
    flat: f32,
}
struct Onsets {
    pcm: Vec<f32>,
    window: Vec<f32>,
    roots: Vec<(f32, f32)>,
    bins: Vec<(f32, f32)>,
    previous: Vec<f32>,
    history: VecDeque<f32>,
    hop: usize,
    found: Vec<Candidate>,
}
impl Default for Onsets {
    fn default() -> Self {
        let step = std::f32::consts::TAU / N as f32;
        Self {
            pcm: vec![0.; N - HOP],
            window: (0..N)
                .map(|i| 0.5 - 0.5 * (i as f32 * step).cos())
                .collect(),
            roots: (0..N / 2).map(|i| (-(i as f32) * step).sin_cos()).collect(),
            bins: vec![(0., 0.); N],
            previous: vec![0.; N / 2],
            history: VecDeque::new(),
            hop: 0,
            found: vec![],
        }
    }
}
impl Onsets {
    fn push(&mut self, x: f32) {
        self.pcm.push(x);
        if self.pcm.len() < N {
            return;
        }
        // In-place radix-2 FFT. Keep tables and scratch space across overlapping windows.
        for i in 0..N {
            self.bins[i.reverse_bits() >> (usize::BITS - N.ilog2())] =
                (self.pcm[i] * self.window[i], 0.);
        }
        let mut m = 1;
        while m < N {
            for block in self.bins.chunks_exact_mut(2 * m) {
                for j in 0..m {
                    let (sin, cos) = self.roots[j * N / (2 * m)];
                    let (a, b) = block[j];
                    let (c, d) = block[j + m];
                    let re = c * cos - d * sin;
                    let im = c * sin + d * cos;
                    block[j] = (a + re, b + im);
                    block[j + m] = (a - re, b - im);
                }
            }
            m *= 2;
        }
        self.pcm.copy_within(HOP.., 0);
        self.pcm.truncate(N - HOP);
        let mut bands = [0f32; 4];
        let (mut logs, mut sum, mut count) = (0f32, 0f32, 0f32);
        for k in 2..N / 2 {
            let (r, i) = self.bins[k];
            let amplitude = (r * r + i * i).sqrt() / N as f32;
            let diff = (amplitude - self.previous[k]).max(0.);
            self.previous[k] = amplitude;
            let hz = k * 48000 / N;
            if (2000..=8000).contains(&hz) {
                logs += amplitude.max(1e-9).ln();
                sum += amplitude;
                count += 1.;
                bands[2] += diff * diff;
            }
            match hz {
                35..=130 => bands[0] += diff * diff,
                180..=400 => bands[1] += diff * diff,
                7001.. => bands[3] += diff * diff,
                _ => {}
            }
        }
        let flat = (logs / count).exp() * count / sum.max(1e-8);
        let power = bands.iter().sum::<f32>().sqrt();
        let floor = self.history.iter().sum::<f32>() / self.history.len().max(1) as f32;
        let at = self.hop.saturating_sub(1);
        if power > (floor * 3.4 + 0.002).max(0.004) {
            let next = Candidate {
                at,
                power,
                bands,
                flat,
            };
            match self.found.last_mut() {
                Some(p) if at - p.at < 8 => {
                    if power > p.power {
                        *p = next
                    }
                }
                _ => self.found.push(next),
            }
        }
        self.hop += 1;
        self.history.push_back(power);
        if self.history.len() > 45 {
            self.history.pop_front();
        }
    }
    fn finish(mut self) -> Vec<Hit> {
        for _ in 0..N {
            self.push(0.)
        }
        // Vote from local intervals, then fit a four-beat bar phase to the strongest compound hits.
        let mut votes = [0u32; 101];
        let mut peak = 0.001f32;
        for (i, a) in self.found.iter().enumerate() {
            peak = peak.max(a.power);
            for b in &self.found[i + 1..] {
                let gap = b.at - a.at;
                if gap > 100 {
                    break;
                }
                if gap >= 30 {
                    votes[gap] += 1;
                }
            }
        }
        let period = (30..=100).max_by_key(|&i| (votes[i], 100 - i)).unwrap();
        let bar = period * 4;
        let multi = |h: &Candidate| {
            h.bands
                .iter()
                .filter(|&&e| e > h.power * h.power * 0.055)
                .count()
                >= 3
        };
        let mut phases = vec![0f32; bar];
        for h in self.found.iter().filter(|x| multi(x)) {
            phases[h.at % bar] += h.power;
        }
        let phase = (0..bar)
            .max_by(|&i, &j| phases[i].total_cmp(&phases[j]))
            .unwrap();
        self.found
            .into_iter()
            .map(|h| {
                let [bass, body, noise, high] = h.bands;
                let distance = (h.at % bar).abs_diff(phase);
                let kind = if votes[period] >= 3 && multi(&h) && distance.min(bar - distance) <= 4 {
                    Drum::Accent
                } else if body > bass * 0.55
                    && body > high * 0.025
                    && noise > 0.000001
                    && h.flat > 0.38
                {
                    Drum::Snare
                } else if high > (bass + body) * 2. && high > noise * 0.6 {
                    Drum::Hat
                } else if bass > body && high < bass * 0.5 {
                    Drum::Kick
                } else {
                    Drum::Snare
                };
                Hit {
                    seconds: h.at as f64 / 100.,
                    kind,
                    strength: h.power / peak,
                }
            })
            .collect()
    }
}
pub async fn marks(st: &Studio, id: &str, start: f64, duration: f64, fps: f64) -> R<Vec<BeatMark>> {
    if !fps.is_finite() || !(1.0..=240.).contains(&fps) {
        return Err("Invalid frame rate".into());
    }
    let hits = beats(st, id, start, duration).await?;
    let mut marks: Vec<_> = hits
        .iter()
        .map(|h| BeatMark {
            frame: (h.seconds * fps).round() as i64,
            kind: h.kind,
            strength: h.strength,
        })
        .collect();
    marks.dedup_by_key(|m| m.frame);
    let path = st.dir(id)?.join("analysis.v1.json");
    let value = serde_json::json!({"version":1,"sourceIn":start,"duration":duration,"fps":fps,"beatMarks":marks,"beats":marks.iter().map(|m|m.frame).collect::<Vec<_>>()});
    crate::media::atomic(&path, &serde_json::to_vec(&value).map_err(msg)?)?;
    Ok(marks)
}
pub async fn beats(st: &Studio, id: &str, start: f64, duration: f64) -> R<Vec<Hit>> {
    if !start.is_finite()
        || start < 0.
        || !duration.is_finite()
        || !(0.0..=86400.).contains(&duration)
    {
        return Err("Invalid audio analysis range".into());
    }
    if !st.legacy() {
        let file = st.source(id)?;
        return tokio::task::spawn_blocking(move || {
            let mut detector = Onsets::default();
            mortar_codecs::decode_pcm(&file, start, duration, |_, samples| {
                for lr in samples.chunks_exact(2) {
                    detector.push((lr[0] + lr[1]) * 0.5);
                }
                Ok(())
            })?;
            R::Ok(detector.finish())
        })
        .await
        .map_err(msg)?;
    }
    let mut child = cmd(&st.tools().await?.0)
        .args(["-nostdin", "-v", "error", "-ss", &start.to_string(), "-i"])
        .arg(st.source(id)?)
        .args([
            "-t",
            &duration.to_string(),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "48000",
            "-f",
            "s16le",
            "pipe:1",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .tracked_spawn()
        .map_err(msg)?;
    let mut pipe = child.stdout.take().ok_or("Audio decoder unavailable")?;
    let mut detector = Onsets::default();
    let mut buf = [0u8; 960];
    loop {
        match pipe.read_exact(&mut buf).await {
            Ok(_) => {
                for v in buf.chunks_exact(2) {
                    detector.push(i16::from_le_bytes([v[0], v[1]]) as f32 / 32768.)
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(msg(e)),
        }
    }
    if !child.wait().await.map_err(msg)?.success() {
        return Err("Could not decode this audio clip".into());
    }
    Ok(detector.finish())
}

#[cfg(test)]
#[path = "rhythm_tests.rs"]
mod tests;

// 48 kHz stereo. Preserve filter state across decoder packets. Two
// cascaded 20-80 Hz stages reject DC and upper harmonics before RMS.
#[derive(Default)]
pub struct Bass {
    state: [[f32; 4]; 2],
    energy: f32,
    count: usize,
    values: Vec<f32>,
}
impl Bass {
    pub fn push(&mut self, samples: &[f32]) {
        let a = 1. - (-std::f32::consts::TAU * 20. / 48000.).exp();
        let b = 1. - (-std::f32::consts::TAU * 80. / 48000.).exp();
        for pair in samples.chunks_exact(2) {
            for (input, st) in pair.iter().zip(&mut self.state) {
                let mut v = *input;
                for j in [0, 2] {
                    st[j] += a * (v - st[j]);
                    st[j + 1] += b * (v - st[j] - st[j + 1]);
                    v = st[j + 1];
                }
                self.energy += v * v;
            }
            self.count += 1;
            if self.count == 480 {
                self.flush();
            }
        }
    }
    fn flush(&mut self) {
        if self.count > 0 {
            self.values
                .push((self.energy / (self.count * 2) as f32).sqrt());
            self.energy = 0.;
            self.count = 0;
        }
    }
    pub fn finish(mut self) -> Vec<f32> {
        self.flush();
        let peak = self.values.iter().copied().fold(0.08f32, f32::max);
        self.values.iter_mut().for_each(|x| *x /= peak);
        self.values
    }
}
#[test]
fn bass_envelope_is_packet_independent_and_rejects_treble() {
    let samples = (0..48000)
        .flat_map(|i| {
            let hz = if i < 24000 { 45. } else { 1500. };
            let x = (std::f32::consts::TAU * i as f32 * hz / 48000.).sin();
            [x, -x]
        })
        .collect::<Vec<_>>();
    let mut one = Bass::default();
    one.push(&samples);
    let mut many = Bass::default();
    for block in samples.chunks(602) {
        many.push(block)
    }
    let a = one.finish();
    assert_eq!(a, many.finish());
    assert_eq!(a.len(), 100);
    assert!(a[10..45].iter().copied().fold(0.0f32, f32::max) > 0.85);
    assert!(a[60..].iter().all(|v| *v < 0.02));
}
