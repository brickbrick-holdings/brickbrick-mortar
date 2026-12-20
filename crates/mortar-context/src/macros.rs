//! Editable timeline operations shared by the desktop Director and MCP.
use super::*;
use std::path::{Path, PathBuf};
pub const SKILLS: [(&str, &str); 7] = [
    (
        "macro.grade_project",
        "Grade every unlocked visual shot in the current timeline",
    ),
    (
        "macro.story_cut",
        "Create a new story sequence from the bin",
    ),
    ("macro.pacing", "Tighten pacing in a selected range"),
    (
        "macro.beat_montage",
        "Assemble indexed shots on measured beats",
    ),
    (
        "macro.jl_cut",
        "Offset the audio seam between adjacent clips and add a constant-power crossfade",
    ),
    (
        "macro.broll_on_transcript",
        "Overlay selected B-roll at the first matching spoken phrase",
    ),
    (
        "macro.mix_and_level",
        "Duck a music clip beneath dialogue and level the measured stereo mix to -16 LUFS",
    ),
];
pub fn schema() -> Value {
    json!({"type":"object","properties":{"ids":{"type":"array","items":{"type":"string"}},"direction":{"type":"string","enum":["J","L"]},"frames":{"type":"integer","minimum":1,"maximum":240},"phrase":{"type":"string"},"prompt":{"type":"string"}},"additionalProperties":false})
}
pub(crate) fn asset_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("Invalid media ID".into());
    }
    let base = root
        .join("assets")
        .canonicalize()
        .map_err(|_| "Open the associated media library first")?;
    let folder = base
        .join(id)
        .canonicalize()
        .map_err(|_| "Original media unavailable")?;
    if !folder.starts_with(&base) {
        return Err("Media outside the selected library".into());
    }
    Ok(folder)
}
pub(crate) fn source(root: &Path, id: &str) -> Result<PathBuf, String> {
    let dir = asset_dir(root, id)?;
    for item in std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        let path = item.path();
        if path.file_stem().is_some_and(|v| v == "source")
            && item.file_type().is_ok_and(|v| v.is_file())
        {
            return Ok(path);
        }
    }
    Err("Missing original for loudness analysis".into())
}
fn jl(p: &mut Project, ids: &[String], j: bool, n: i64) -> Result<String, String> {
    let shift = if j { -n } else { n };
    let fps = p.fps;
    let linked = clips(p)
        .filter(|c| ids.contains(&c.id))
        .filter_map(|c| c.link.clone())
        .collect::<Vec<_>>();
    let selected = |c: &Clip| {
        ids.is_empty() || ids.contains(&c.id) || c.link.as_ref().is_some_and(|v| linked.contains(v))
    };
    for track in p
        .tracks
        .iter_mut()
        .filter(|t| t.kind == "audio" && !t.locked && !t.muted)
    {
        for i in 0..track.clips.len() {
            let a = &track.clips[i];
            let Some(b) = track.clips.iter().find(|c| c.start == a.start + a.duration) else {
                continue;
            };
            if (!selected(a) && !selected(b))
                || a.disabled
                || b.disabled
                || a.reverse
                || b.reverse
                || a.curves.contains_key("speed")
                || b.curves.contains_key("speed")
            {
                continue;
            }
            if p.transitions.iter().any(|t| t.left == a.id) {
                return Err("This seam already has a transition".into());
            }
            let end = p
                .assets
                .iter()
                .find(|v| Some(&v.id) == a.asset_id.as_ref())
                .ok_or("Missing outgoing media")?
                .duration_sec;
            let new_in = b.source_in + shift as f64 * b.speed / fps;
            if new_in < 0.
                || a.source_in + (a.duration + shift) as f64 * a.speed / fps > end + 1e-6
                || a.duration + shift < 2
                || b.duration - shift < 2
            {
                return Err(
                    "Insufficient source handles for this split edit. Reduce the frame offset."
                        .into(),
                );
            }
            let len = ((fps * 0.12).round() as i64)
                .max(2)
                .min(a.duration + shift)
                .min(b.duration - shift);
            let (left, right) = (a.id.clone(), b.id.clone());
            let id = (0..)
                .map(|i| format!("split_audio_{i}"))
                .find(|id| p.transitions.iter().all(|t| t.id != *id))
                .unwrap();
            for c in &mut track.clips {
                if c.id == left {
                    c.duration += shift;
                    c.link = None
                }
                if c.id == right {
                    c.source_in = new_in;
                    c.start += shift;
                    c.duration -= shift;
                    c.link = None;
                    for k in &mut c.keys {
                        k.frame -= shift
                    }
                    for k in &mut c.markers {
                        k.frame -= shift
                    }
                    for m in &mut c.beat_marks {
                        m.frame -= shift
                    }
                    for k in &mut c.beats {
                        *k -= shift
                    }
                }
                if c.id == left || c.id == right {
                    c.beat_marks.retain(|m| (0..c.duration).contains(&m.frame));
                    c.beats.retain(|k| *k >= 0 && *k < c.duration);
                    if c.keys.iter().any(|k| k.frame < 0 || k.frame >= c.duration)
                        || c.markers
                            .iter()
                            .any(|k| k.frame < 0 || k.frame >= c.duration)
                    {
                        return Err("Split would remove audio keys or markers".into());
                    }
                }
            }
            p.transitions.push(Transition {
                id,
                left,
                right,
                kind: "power".into(),
                duration: len,
            });
            return Ok(format!(
                "{} cut, {n} frames with a {len} frame power crossfade",
                if j { "J" } else { "L" }
            ));
        }
    }
    Err("Select a seam between two adjacent, unlocked audio clips".into())
}
fn broll(p: &mut Project, ids: &[String], root: &Path, phrase: &str) -> Result<String, String> {
    let template = p
        .tracks
        .iter()
        .filter(|t| t.kind == "visual" && !t.locked)
        .flat_map(|t| &t.clips)
        .find(|c| {
            ids.contains(&c.id)
                && c.asset_id.is_some()
                && !c.disabled
                && !c.reverse
                && !c.curves.contains_key("speed")
        })
        .ok_or("Select the B-roll clip to overlay")?
        .clone();
    let mut hits = vec![];
    for c in p
        .tracks
        .iter()
        .filter(|t| t.kind == "audio" && !t.muted)
        .flat_map(|t| &t.clips)
        .filter(|c| !c.disabled && !c.reverse && !c.curves.contains_key("speed"))
    {
        let Some(id) = &c.asset_id else { continue };
        let Ok(folder) = asset_dir(root, id) else {
            continue;
        };
        let path = folder.join("transcript.json");
        if !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() < 32 << 20)
        {
            continue;
        }
        let data: Value = serde_json::from_slice(&std::fs::read(path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
        for u in data["utterances"].as_array().into_iter().flatten() {
            if !u["text"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .contains(&phrase.to_lowercase())
            {
                continue;
            }
            let Some((a, b)) = u["start"].as_f64().zip(u["end"].as_f64()) else {
                continue;
            };
            let frame = |t: f64| ((t - c.source_in) * p.fps / c.speed).round() as i64;
            let (first, last) = (frame(a).max(0), frame(b).min(c.duration));
            if first < last {
                hits.push((c.start + first, last - first))
            }
        }
    }
    let (at, len) = hits
        .into_iter()
        .min()
        .ok_or("No matching speech. Generate captions for the dialogue first.")?;
    let mut clip = template;
    let n = (0..)
        .find(|i| {
            !clips(p).any(|c| c.id == format!("broll_{i}"))
                && p.tracks.iter().all(|t| t.id != format!("overlay_{i}"))
        })
        .unwrap();
    clip.id = format!("broll_{n}");
    clip.link = None;
    clip.start = at;
    clip.duration = len.min(clip.duration);
    clip.markers.retain(|m| m.frame < clip.duration);
    for (i, m) in clip.markers.iter_mut().enumerate() {
        m.id = format!("broll_{n}_{i}")
    }
    clip.beat_marks.retain(|m| m.frame < clip.duration);
    clip.beats.retain(|k| *k < clip.duration);
    clip.motion.retain(|k| k.frame < clip.duration);
    clip.keys.retain(|k| k.frame < clip.duration);
    clip.fade_in = clip.fade_in.min(clip.duration / 2);
    clip.fade_out = clip.fade_out.min(clip.duration / 2);
    let index = p.tracks.iter().rposition(|t| t.kind == "visual").unwrap() + 1;
    p.tracks.insert(
        index,
        Track {
            id: format!("overlay_{n}"),
            kind: "visual".into(),
            mix: Default::default(),
            muted: false,
            locked: false,
            solo: false,
            clips: vec![clip],
        },
    );
    Ok(format!("B-roll on spoken dialogue at frame {at}"))
}
fn grade_project(project: &mut Project, request: &str) -> Result<String, String> {
    let style = request.to_lowercase();
    let mono = [
        "monochrome",
        "black and white",
        "black & white",
        "grayscale",
        "greyscale",
    ]
    .iter()
    .any(|word| style.contains(word));
    let temp = if style.contains("warm") {
        0.12
    } else if style.contains("cool") {
        -0.12
    } else {
        0.
    };
    let contrast = if style.contains("soft") {
        0.94
    } else if style.contains("cinematic") {
        1.14
    } else {
        1.06
    };
    let saturation = if style.contains("muted") {
        0.82
    } else if style.contains("vivid") {
        1.18
    } else {
        1.04
    };
    let mut count = 0;
    for track in &mut project.tracks {
        if track.kind != "visual" || track.locked {
            continue;
        }
        for c in &mut track.clips {
            // Grade a compound once at its output. Preserve any existing LUT,
            // color wheels and per-shot differences, including white balance.
            if c.asset_id.is_none() && c.compound.is_none() {
                continue;
            }
            c.temperature = (c.temperature + temp).clamp(-1., 1.);
            c.contrast = (c.contrast * contrast).clamp(0., 3.);
            c.saturation = if mono {
                0.
            } else {
                (c.saturation * saturation).clamp(0., 3.)
            };
            count += 1;
        }
    }
    if count == 0 {
        return Err("Add media to an unlocked video track before grading".into());
    }
    let tone = if mono {
        "monochrome"
    } else if temp > 0. {
        "warm"
    } else if temp < 0. {
        "cool"
    } else {
        "neutral"
    };
    Ok(format!("Applied a {tone} grade to {count} shots on unlocked video tracks. Adjust each shot in Color."))
}

pub fn run(
    mut p: Project,
    name: &str,
    args: &Value,
    library: Option<&Path>,
) -> Result<Value, String> {
    p.validate()?;
    let ids: Vec<String> = if args["ids"].is_null() {
        vec![]
    } else {
        serde_json::from_value(args["ids"].clone()).map_err(|e| e.to_string())?
    };
    let prompt = args["prompt"].as_str().unwrap_or("");
    let library = || library.ok_or("Open MCP with --library pointing to the Mortar data folder");
    let old = p.clone();
    let summary = match name {
        "macro.grade_project" => grade_project(&mut p, prompt)?,
        "macro.story_cut" => crate::agent_tools::story::assemble(&mut p, args, library().ok())?,
        "macro.pacing" => {
            return editorial::compound(p, &ids, &format!("tighten pacing {prompt}"), 1., 1)
        }
        "macro.beat_montage" => return assemble(p, &ids, &format!("beat montage {prompt}"), 1., 1),
        "macro.jl_cut" => jl(
            &mut p,
            &ids,
            args["direction"] != "L",
            args["frames"].as_i64().unwrap_or(6).clamp(1, 240),
        )?,
        "macro.broll_on_transcript" => broll(
            &mut p,
            &ids,
            library()?,
            args["phrase"].as_str().unwrap_or(""),
        )?,
        "macro.mix_and_level" => {
            let library = library()?;
            if p.master.mute {
                return Err("Unmute the master bus first".into());
            }
            let spans = editorial::duck(&mut p, &ids)?;
            let mut meter = mortar_codecs::dsp::Normalize::new()?;
            let mut bus = audio::Bus::default();
            let mut sources = std::collections::HashMap::<String, PathBuf>::new();
            for c in p
                .tracks
                .iter()
                .filter(|t| t.kind == "audio" && !t.muted)
                .flat_map(|t| &t.clips)
                .filter(|c| !c.disabled)
            {
                if let Some(id) = &c.asset_id {
                    if !sources.contains_key(id) {
                        sources.insert(id.clone(), source(library, id)?);
                    }
                }
            }
            for f in 0..p.end() {
                meter.observe(&bus.mix(
                    |id| sources.get(id).cloned().ok_or("Missing source".into()),
                    &p,
                    f,
                )?)?;
            }
            let delta = 20. * meter.gain()?.log10();
            p.master.db = (p.master.db + delta).clamp(-80., 12.);
            format!("Ducked {spans} active dialogue regions. Master {:.1} dB, targeting -16 LUFS with a true peak ceiling",p.master.db)
        }
        _ => return Err("Unknown editorial macro".into()),
    };
    p.validate()?;
    Ok(
        json!({"summary":summary,"diff":editorial::diff(&old,&p),"review":editorial::report(&p),"project":p}),
    )
}
