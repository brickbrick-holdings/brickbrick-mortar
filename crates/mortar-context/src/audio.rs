//! Shared source clocks and stereo bus for export and editorial loudness measurement.
use mortar_engine::{
    curves::Clock,
    model::{Clip, Project},
};
use std::collections::HashMap;
pub struct Timing<'a> {
    pub frame: f64,
    pub effect: &'a str,
    pub mix: f64,
    pub incoming: bool,
}
pub fn timing<'a>(p: &'a Project, c: &Clip, f: f64) -> Option<Timing<'a>> {
    if c.disabled {
        return None;
    }
    let local = f - c.start as f64;
    let end = c.duration as f64;
    for t in &p.transitions {
        let incoming = t.right == c.id;
        if !incoming && t.left != c.id {
            continue;
        }
        let d = t.duration as f64;
        let half = (d * 0.5).floor();
        let mix = (local + half - if incoming { 0. } else { end }) / d;
        if (0.0..1.0).contains(&mix) {
            return Some(Timing {
                frame: if incoming {
                    mix * (d - half)
                } else {
                    end - half + mix * half
                },
                effect: &t.kind,
                mix,
                incoming,
            });
        }
    }
    (0.0..end).contains(&local).then_some(Timing {
        frame: local,
        effect: "",
        mix: 1.,
        incoming: false,
    })
}
pub fn fade(c: &Clip, t: f64) -> f64 {
    let edge = |n: i64, t: f64| {
        if n == 0 {
            1.
        } else {
            (t / n as f64).clamp(0., 1.)
        }
    };
    edge(c.fade_in, t) * edge(c.fade_out, c.duration as f64 - t)
}
struct Audio {
    base: i64,
    pcm: Vec<f32>,
}
#[derive(Default)]
pub struct Bus {
    voices: HashMap<String, (i64, mortar_codecs::dsp::voice::Voice)>,
    channels: HashMap<String, mortar_engine::mixer::Strip>,
    master: mortar_engine::mixer::Strip,
    clocks: HashMap<String, Clock>,
    audio: HashMap<String, Audio>,
    stretch: HashMap<String, mortar_codecs::dsp::Wsola>,
}
impl Bus {
    pub fn source(&mut self, c: &Clip, t: f64, fps: f64) -> f64 {
        if self.clocks.len() > 64 {
            self.clocks.clear()
        }
        let samples = if c.curves.contains_key("speed") {
            let key = format!(
                "{}:{}:{}:{:?}",
                c.id, c.duration, c.speed, c.curves["speed"]
            );
            self.clocks
                .entry(key)
                .or_insert_with(|| Clock::new(c))
                .source(t)
        } else {
            t * c.speed
        };
        c.source_in
            + (if c.reverse {
                ((c.duration as f64 - 1.) * c.speed - samples).max(0.)
            } else {
                samples
            }) / fps
    }
    pub fn mix(
        &mut self,
        source: impl Fn(&str) -> Result<std::path::PathBuf, String>,
        p: &Project,
        f: i64,
    ) -> Result<Vec<f32>, String> {
        let sample = |k: i64| (k as f64 * 48000. / p.fps).round() as i64;
        let (start, end) = (sample(f), sample(f + 1));
        let mut total = vec![0.; (end - start) as usize * 2];
        let mut mix = vec![0.; total.len()];
        let solo = p.tracks.iter().any(|t| t.kind == "audio" && t.solo);
        for track in p
            .tracks
            .iter()
            .filter(|t| t.kind == "audio" && !t.muted && (!solo || t.solo))
        {
            mix.fill(0.);
            for c in &track.clips {
                let Some(id) = &c.asset_id else { continue };
                let Some(t) = timing(p, c, f as f64) else {
                    continue;
                };
                let tail = timing(p, c, (f + 1) as f64).map_or(c.duration as f64, |v| v.frame);
                let a = self.source(c, t.frame, p.fps) * 48000.;
                let b = self.source(c, tail, p.fps) * 48000.;
                let key = &c.id;
                let keep = c.maintain_pitch
                    && ((c.speed - 1.).abs() > 0.0001 || c.curves.contains_key("speed"));
                let margin = if keep { 1600 } else { 0 };
                if !self.audio.get(key).is_some_and(|v| {
                    v.base <= (a.min(b) as i64 - margin).max(0)
                        && a.max(b) < (v.base + v.pcm.len() as i64 / 2 - margin) as f64
                }) {
                    let base =
                        (a.min(b) as i64 - if c.reverse { 192000 } else { margin + 2 }).max(0);
                    let file = source(id)?;
                    let mut pcm = mortar_codecs::pcm(&file, base as f64 / 48000., 5.)?;
                    let isolation =
                        1. - (1. - track.mix.isolation) * (1. - c.isolation.unwrap_or(0.));
                    mortar_codecs::dsp::isolation::isolate(&mut pcm, isolation);
                    pcm.resize(480000, 0.);
                    self.audio.insert(key.clone(), Audio { base, pcm });
                }
                let data = &self.audio[key];
                let stretched = keep.then(|| {
                    self.stretch.entry(key.clone()).or_default().render(
                        &data.pcm,
                        a - data.base as f64,
                        (b - a) / (end - start) as f64,
                        start,
                        (end - start) as usize,
                    )
                });
                let mut voice = c.voice_params().map(|params| {
                    let (next, filter) = self.voices.entry(key.clone()).or_default();
                    if *next != start {
                        *filter = Default::default();
                    }
                    filter.configure(params);
                    *next = end;
                    filter
                });
                for (j, pair) in mix.chunks_exact_mut(2).enumerate() {
                    let u = j as f64 / (end - start) as f64;
                    let local = t.frame + (tail - t.frame) * u;
                    let pos = (a + (b - a) * u - data.base as f64).max(0.);
                    let i = pos as usize * 2;
                    let sample = |k: usize| {
                        if let Some(samples) = &stretched {
                            return samples[2 * j + k];
                        }
                        let x = data.pcm.get(i + k).copied().unwrap_or(0.);
                        x + (data.pcm.get(i + k + 2).copied().unwrap_or(x) - x) * pos.fract() as f32
                    };
                    let (mut l, mut r) = (sample(0), sample(1));
                    if let Some(filter) = &mut voice {
                        [l, r] = filter.process(l, r);
                    }
                    match c.fill.as_str() {
                        "mono" => {
                            l = (l + r) / 2.;
                            r = l
                        }
                        "leftFromRight" => l = r,
                        "rightFromLeft" => r = l,
                        _ => {}
                    }
                    let k = c.keys.partition_point(|key| key.frame as f64 <= local);
                    let db = if c.keys.is_empty() {
                        0.
                    } else {
                        let x = &c.keys[k.saturating_sub(1)];
                        let y = &c.keys[k.min(c.keys.len() - 1)];
                        x.db + (y.db - x.db)
                            * ((local - x.frame as f64) / (y.frame - x.frame).max(1) as f64)
                                .clamp(0., 1.)
                    };
                    let db = mortar_engine::curves::value(c, "gain", local, db).clamp(-80., 24.);
                    let fade = fade(c, local);
                    let level = match c.fade_curve.as_deref() {
                        Some("exponential") => fade * fade,
                        Some("logarithmic") => fade.sqrt(),
                        _ => fade,
                    };
                    let q = if t.incoming { t.mix } else { 1. - t.mix };
                    let trans = match t.effect {
                        "" => 1.,
                        "power" => (q * std::f64::consts::FRAC_PI_2).sin(),
                        "exponential" => q * q,
                        _ => q,
                    };
                    let gain = (10f64.powf((c.gain_db + db) / 20.) * level * trans) as f32;
                    pair[0] += l * gain * (1. - c.pan.max(0.)) as f32;
                    pair[1] += r * gain * (1. + c.pan.min(0.)) as f32;
                }
            }
            self.channels
                .entry(track.id.clone())
                .or_default()
                .process_at(&mut mix, &track.mix, f as f64);
            for (bus, v) in total.iter_mut().zip(&mix) {
                *bus += *v
            }
        }
        self.master.process_at(&mut total, &p.master, f as f64);
        self.voices.retain(|_, (next, _)| *next == end);
        self.audio.retain(|id, _| {
            p.tracks
                .iter()
                .flat_map(|t| &t.clips)
                .any(|c| &c.id == id && c.start + c.duration + 120 >= f)
        });
        Ok(total)
    }
}
