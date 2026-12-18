use crate::lifecycle::MediaChild;
use crate::media::{cmd, msg, Studio, R};
use std::{collections::VecDeque, process::Stdio};
use tokio::io::AsyncReadExt;

// Analyze 10 ms windows. Low-band energy tracks kicks; sample differences pick up sharper attacks.
#[derive(Default)]
struct Onsets {
    history: VecDeque<f64>,
    last: [f64; 2],
    previous_sample: f64,
    ticks: Vec<(usize, f64)>,
    index: usize,
}
impl Onsets {
    fn push(&mut self, pcm: &[u8]) {
        let (mut low, mut high) = (0.0, 0.0);
        for bytes in pcm.chunks_exact(2) {
            let sample = i16::from_le_bytes([bytes[0], bytes[1]]) as f64 / 32768.;
            low += sample * sample;
            let delta = sample - self.previous_sample;
            high += delta * delta;
            self.previous_sample = sample;
        }
        let n = (pcm.len() / 2).max(1) as f64;
        let bands = [
            (1. + 80. * (low / n).sqrt()).ln(),
            (1. + 40. * (high / n).sqrt()).ln(),
        ];
        let flux = (bands[0] - self.last[0]).max(0.) + (bands[1] - self.last[1]).max(0.);
        self.last = bands;
        let floor = self.history.iter().sum::<f64>() / self.history.len().max(1) as f64;
        if flux > (floor * 3.0 + 0.16).max(0.24) {
            match self.ticks.last_mut() {
                Some((i, v)) if self.index - *i < 16 => {
                    if flux > *v {
                        *i = self.index;
                        *v = flux;
                    }
                }
                _ => self.ticks.push((self.index, flux)),
            }
        }
        self.history.push_back(flux);
        if self.history.len() > 45 {
            self.history.pop_front();
        }
        self.index += 1;
    }
}
pub async fn beats(st: &Studio, id: &str, start: f64, duration: f64) -> R<Vec<f64>> {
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
            let mut buf = Vec::with_capacity(960);
            mortar_codecs::decode_pcm(&file, start, duration, |_, samples| {
                for &x in samples {
                    buf.push(x);
                    if buf.len() == 960 {
                        let bytes = buf
                            .chunks_exact(12)
                            .flat_map(|a| {
                                ((a.iter().sum::<f32>() / 12. * 32767.) as i16).to_le_bytes()
                            })
                            .collect::<Vec<_>>();
                        detector.push(&bytes);
                        buf.clear();
                    }
                }
                Ok(())
            })?;
            R::Ok(
                detector
                    .ticks
                    .iter()
                    .map(|(i, _)| *i as f64 / 100.)
                    .collect(),
            )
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
            "8000",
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
    let mut buf = [0u8; 160];
    loop {
        match pipe.read_exact(&mut buf).await {
            Ok(_) => detector.push(&buf),
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(msg(e)),
        }
    }
    if !child.wait().await.map_err(msg)?.success() {
        return Err("Could not decode this audio clip".into());
    }
    Ok(detector
        .ticks
        .iter()
        .map(|(i, _)| *i as f64 / 100.)
        .collect())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn finds_clicks_and_ignores_silence() {
        let mut d = Onsets::default();
        for i in 0..250 {
            let mut b = [0u8; 160];
            if i % 50 == 20 {
                for p in b.chunks_exact_mut(2) {
                    p.copy_from_slice(&12000_i16.to_le_bytes());
                }
            }
            d.push(&b);
        }
        assert_eq!(
            d.ticks.iter().map(|t| t.0).collect::<Vec<_>>(),
            vec![20, 70, 120, 170, 220]
        );
    }
}
