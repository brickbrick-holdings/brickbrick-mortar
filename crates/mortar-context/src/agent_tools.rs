//! One shared, bounded command surface for interactive drafts and MCP sessions.
pub(crate) mod story;
use super::{clips, editorial, macros};
use mortar_engine::{
    commands::{stage, text, unique},
    model::*,
    Session,
};
use serde_json::{json, Value};
use std::path::Path;
type R<T> = Result<T, String>;
pub const QUERIES: &[&str] = &[
    "query_timeline",
    "query_assets",
    "query_shots",
    "query_transcript",
    "query_beats",
    "inspect_clip",
    "inspect_frame",
];
pub const EDITS: &[&str] = &[
    "insert_clip",
    "move_clip",
    "trim_clip",
    "split_clip",
    "delete_clip",
    "duplicate_clip",
    "unlink_clips",
    "link_clips",
    "create_compound",
    "add_track",
    "update_track",
    "set_aspect",
    "switch_sequence",
    "fit_clips",
    "set_transition",
    "remove_transition",
    "set_fades",
    "set_transform",
    "set_crop",
    "set_mask",
    "set_curve_keys",
    "auto_reframe",
    "track_and_pin",
    "set_color",
    "set_effects",
    "set_modulator",
    "set_speed",
    "set_audio",
    "set_text",
    "set_marker",
    "batch_mark_beats",
    "macro_story_cut",
    "macro_grade_project",
    "macro_jl_cut",
    "macro_beat_montage",
    "macro_broll_on_transcript",
    "macro_remove_silences",
    "macro_apply_pacing_arc",
    "macro_mix_and_level",
];
pub const GUIDE:&str="Use absolute timeline frames and exact clip/track IDs. Source times are seconds. Query before guessing. For whole-project color grading use macro_grade_project with prompt (warm, cool, soft, vivid, cinematic, muted or monochrome); set_color for individual shots. query_timeline filters: trackId/start/end/name/kind. query_assets, query_shots, query_transcript use assetId and query or phrase. query_beats kind kick/snare/hat/accent. inspect_clip id. inspect_frame frame. Edits use id and direct fields. insert_clip trackId/assetId or text/start/duration/sourceIn; move_clip or duplicate_clip trackId/start/newId; add_track trackId/kind visual|audio; trim_clip mode/edge/delta; split_clip frame/newId; fit_clips ids/end; link_clips/unlink_clips/create_compound ids. set_transition left/right/kind/duration. set_transform normalized x/y/scale (0.05..8)/rotation/opacity/blendMode. set_mask shape rounded|rectangle|ellipse radius/feather 0..0.5. set_curve_keys channel/keys [{frame,value,mode}]. set_speed speed 0.25..4/interpolation nearest|blend|flow. set_fades fadeOut/fadeIn/fadeBlack. set_color temperature -1..1 contrast/saturation 0..3. set_effects effects [{kind:dropShadow|filmGrain|halation|bloom|motionBlur|sharpen|chromaKey|vignette|gaussianBlur|chromaticAberration,amount:0..1,radius:0..64}], append optional. set_modulator audio (clip id)/source/target/amount. set_marker frame/color #rrggbb/label; batch_mark_beats kind/color. macro_broll_on_transcript phrase/assetId/duration. Use track_and_pin id/target and x/y. macro_story_cut uses assetIds, optional musicAssetId, targetSeconds, prompt. Use ids for editorial macros.";
fn clip<'a>(p: &'a Project, id: &str) -> R<&'a Clip> {
    clips(p)
        .find(|c| c.id == id)
        .ok_or_else(|| format!("No clip {id}"))
}
fn asset_filter(a: &Value, id: &str) -> bool {
    a["assetId"].as_str().is_none_or(|x| x == id)
}
fn matches(a: &Value, k: &str, s: &str) -> bool {
    a[k].as_str()
        .is_none_or(|q| s.to_lowercase().contains(&q.to_lowercase()))
}
fn sidecar(root: Option<&Path>, id: &str, file: &str) -> Option<Value> {
    let file = macros::asset_dir(root?, id).ok()?.join(file);
    let meta = file.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 32 << 20 {
        return None;
    }
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
}
fn transcript(p: &Project, root: Option<&Path>, id: &str) -> Value {
    if let Some(v) = p
        .transcripts
        .as_ref()
        .and_then(|s| s.get(id))
        .filter(|s| s.as_array().is_some_and(|l| !l.is_empty()))
    {
        return json!({"words":v});
    }
    sidecar(root, id, "transcript.json").unwrap_or(Value::Null)
}
fn shots(p: &Project, root: Option<&Path>, id: &str) -> Value {
    if let Some(list) = p.shot_index.as_ref().and_then(|v| v.get(id)) {
        return list.clone();
    }
    let mut analysis = sidecar(root, id, "analysis.json").unwrap_or(Value::Null);
    analysis
        .get_mut("shots")
        .map(Value::take)
        .unwrap_or(Value::Null)
}
pub fn query(p: &Project, name: &str, a: &Value, root: Option<&Path>) -> R<Value> {
    let mut out = vec![];
    let skip = a["offset"].as_u64().unwrap_or(0) as usize;
    let take = a["limit"].as_u64().unwrap_or(1000).clamp(1, 10000) as usize;
    let kind = a["kind"].as_str();
    let mut seen = 0usize;
    let mut put = |v: Value| {
        if seen >= skip && out.len() < take {
            out.push(v)
        }
        seen += 1;
    };
    match name {
        "query_timeline" => {
            let begin = a["start"].as_i64().unwrap_or(0);
            let end = a["end"].as_i64().unwrap_or(i64::MAX);
            let mut tracks = vec![];
            for t in &p.tracks {
                if a["trackId"].as_str().is_some_and(|s| s != t.id) {
                    continue;
                }
                let mut rows = vec![];
                for c in &t.clips {
                    if c.start + c.duration <= begin
                        || c.start >= end
                        || !matches(a, "name", &c.name)
                    {
                        continue;
                    }
                    let category = if c.caption {
                        "caption"
                    } else if c.text.is_some() {
                        "text"
                    } else if c.adjustment {
                        "adjustment"
                    } else if c.compound.is_some() {
                        "compound"
                    } else if t.kind == "audio" {
                        "audio"
                    } else {
                        p.assets
                            .iter()
                            .find(|v| Some(&v.id) == c.asset_id.as_ref())
                            .map_or("visual", |v| v.kind.as_str())
                    };
                    if kind.is_some_and(|k| k != t.kind && k != category) {
                        continue;
                    }
                    seen += 1;
                    if seen <= skip || seen - skip > take {
                        continue;
                    }
                    rows.push(json!({"id":c.id,"name":c.name,"kind":category,"assetId":c.asset_id,"start":c.start,"duration":c.duration,"sourceIn":c.source_in,"speed":c.speed,"link":c.link,"markers":c.markers,"disabled":c.disabled}));
                }
                tracks.push(json!({"id":t.id,"kind":t.kind,"muted":t.muted,"solo":t.solo,"locked":t.locked,"mix":t.mix,"clips":rows}));
            }
            let seq = p
                .sequences
                .as_ref()
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|v| &v["name"])
                .collect::<Vec<_>>();
            return Ok(
                json!({"tracks":tracks,"transitions":p.transitions,"markers":p.markers,"aspect":p.aspect,"fps":p.fps,"end":p.end(),"totalClips":seen,"sequences":seq,"active":p.sequence_name,"playhead":a["playhead"],"selection":a["selection"]}),
            );
        }
        "inspect_clip" => return Ok(json!(clip(p, text(a, "id")?)?)),
        "query_assets" | "query_shots" | "query_transcript" => {
            for asset in p.assets.iter().filter(|v| asset_filter(a, &v.id)) {
                let id = &asset.id;
                if name == "query_assets" {
                    if !matches(a, "name", &asset.name)
                        || !matches(a, "query", &asset.name)
                        || kind.is_some_and(|k| k != asset.kind)
                    {
                        continue;
                    }
                    let mut gaps = clips(p)
                        .filter(|c| c.asset_id.as_ref() == Some(id))
                        .flat_map(|c| c.beats.windows(2))
                        .map(|v| v[1] - v[0])
                        .filter(|v| *v > 0)
                        .collect::<Vec<_>>();
                    gaps.sort_unstable();
                    let bpm = gaps.get(gaps.len() / 2).map(|n| 60. * p.fps / *n as f64);
                    put(
                        json!({"id":id,"name":asset.name,"kind":asset.kind,"durationSec":asset.duration_sec,"width":asset.width,"height":asset.height,"hasAudio":asset.has_audio,"hasEnvelope":!asset.rms.is_empty(),"bpm":bpm,"shotCount":shots(p,root,id).as_array().map(Vec::len),"words":transcript(p,root,id)["words"].as_array().map(Vec::len)}),
                    );
                } else if name == "query_shots" {
                    for v in shots(p, root, id).as_array().into_iter().flatten() {
                        let energy = v["energy"].as_f64().unwrap_or(0.);
                        if matches(a, "query", &v.to_string())
                            && matches(
                                a,
                                "motion",
                                &format!(
                                    "{} {} {}",
                                    v["motion_direction"], v["incoming"], v["outgoing"]
                                ),
                            )
                            && matches(a, "subject", &v["subject"].to_string())
                            && matches(a, "framing", &v["framing"].to_string())
                            && energy >= a["minEnergy"].as_f64().unwrap_or(0.)
                            && energy <= a["maxEnergy"].as_f64().unwrap_or(f64::MAX)
                        {
                            put(
                                json!({"assetId":id,"startSec":mortar_engine::seconds(v["start"].as_i64().unwrap_or(0)),"endSec":mortar_engine::seconds(v["end"].as_i64().unwrap_or(0)),"shot":v}),
                            )
                        }
                    }
                } else {
                    let data = transcript(p, root, id);
                    let norm = |s: &str| {
                        s.split_whitespace()
                            .map(|w| {
                                w.trim_matches(|c: char| !c.is_alphanumeric())
                                    .to_lowercase()
                            })
                            .collect::<Vec<_>>()
                            .join(" ")
                    };
                    let phrase = norm(a["phrase"].as_str().or(a["query"].as_str()).unwrap_or(""));
                    let n = phrase.split_whitespace().count().max(1);
                    let words = data["words"].as_array();
                    if kind == Some("utterance") || words.is_none() {
                        for item in data["utterances"].as_array().into_iter().flatten() {
                            if norm(item["text"].as_str().unwrap_or("")).contains(&phrase) {
                                put(
                                    json!({"assetId":id,"text":item["text"],"start":item["start"],"end":item["end"]}),
                                )
                            }
                        }
                    } else if let Some(words) = words {
                        for span in words.windows(n) {
                            let s = span
                                .iter()
                                .map(|v| v["word"].as_str().or(v["text"].as_str()).unwrap_or(""))
                                .collect::<Vec<_>>()
                                .join(" ");
                            if phrase.is_empty() || norm(&s).contains(&phrase) {
                                put(
                                    json!({"assetId":id,"text":s,"start":span[0]["start"],"end":span[n-1]["end"]}),
                                );
                            }
                        }
                    }
                }
            }
        }
        "query_beats" => {
            let mut beats = vec![];
            for t in p.tracks.iter().filter(|t| t.kind == "audio") {
                for c in &t.clips {
                    if a["id"].as_str().is_some_and(|id| id != c.id) {
                        continue;
                    }
                    for b in &c.beat_marks {
                        if kind.is_none_or(|k| json!(b.kind) == k) {
                            beats.push((c.start + b.frame, &c.id, json!(b.kind), b.strength))
                        }
                    }
                    if kind.is_none() || kind == Some("beat") {
                        for &b in &c.beats {
                            if !c.beat_marks.iter().any(|k| k.frame == b) {
                                beats.push((c.start + b, &c.id, json!("beat"), 1.))
                            }
                        }
                    }
                }
            }
            beats.sort_by_key(|x| x.0);
            for (f, id, k, s) in beats {
                if f >= a["start"].as_i64().unwrap_or(0)
                    && f < a["end"].as_i64().unwrap_or(i64::MAX)
                {
                    put(json!({"id":id,"frame":f,"kind":k,"strength":s}))
                }
            }
        }
        "inspect_frame" => return Err("Frame inspection requires a rendering host".into()),
        _ => return Err(format!("Unknown query {name}")),
    }
    Ok(Value::Array(out))
}
fn overlay(p: &mut Project, a: &Value, root: Option<&Path>) -> R<()> {
    let mut first = None;
    let hits = query(
        p,
        "query_transcript",
        &json!({"phrase":text(a,"phrase")?,"assetId":a["speechAssetId"]}),
        root,
    )?;
    for hit in hits.as_array().into_iter().flatten() {
        for c in clips(p).filter(|c| {
            !c.disabled
                && !c.reverse
                && c.asset_id.as_deref() == hit["assetId"].as_str()
                && !c.curves.contains_key("speed")
        }) {
            let Some((s, e)) = hit["start"].as_f64().zip(hit["end"].as_f64()) else {
                continue;
            };
            let frame = ((s - c.source_in) * p.fps / c.speed).round() as i64;
            if (0..c.duration).contains(&frame) {
                let d = ((e - s) * p.fps / c.speed).ceil() as i64;
                first = Some(first.map_or((c.start + frame, d), |x: (i64, i64)| {
                    x.min((c.start + frame, d))
                }));
            }
        }
    }
    let (at, d) =
        first.ok_or("Phrase not present on the active timeline. Query the transcript first.")?;
    let dst = if let Some(t) = a["trackId"].as_str() {
        t.into()
    } else {
        let id = unique(p, "overlay");
        stage(p, &json!({"op":"add_track","trackId":id,"kind":"visual"}))?;
        id
    };
    stage(
        p,
        &json!({"op":"insert_clip","trackId":dst,"assetId":text(a,"assetId")?,"start":at,"duration":a["duration"].as_i64().unwrap_or(d.max(1)),"sourceIn":a["sourceIn"].as_f64().unwrap_or(0.)}),
    )
}

fn animate(p: &mut Project, a: &Value) -> R<()> {
    let id = text(a, "id")?;
    let c = clip(p, id)?;
    let audio = clip(p, text(a, "audio")?)?;
    let target = text(a, "target")?;
    if c.duration > 4096
        || c.duration < 1
        || audio.curves.contains_key("speed")
        || c.curves.contains_key("speed")
    {
        return Err("Bind a constant-speed shot of 1 to 4096 frames".into());
    }
    let Some(m) = c.modulators.iter().find(|m| m.target == target) else {
        return Ok(());
    };
    if !m.valid() {
        return Err("Invalid modulator".into());
    }
    let mut levels = vec![0.; c.duration as usize];
    let attack = (m.attack as f64 * p.fps / 1000.).round() as i64;
    let decay = (m.decay as f64 * p.fps / 1000.).round().max(1.) as i64;
    for i in 0..c.duration {
        let local = c.start + i - audio.start;
        if !(0..audio.duration).contains(&local) {
            continue;
        }
        let val = match m.source.as_str() {
            "rms" => super::energy(p, audio, local, false).unwrap_or(0.),
            "sub" => {
                let t = audio.source_in
                    + (if audio.reverse {
                        audio.duration - 1 - local
                    } else {
                        local
                    }) as f64
                        * audio.speed
                        / p.fps
                    - m.bass_start.unwrap_or(0.);
                if t < 0. {
                    0.
                } else {
                    m.bass.get((t * 100.) as usize).copied().unwrap_or(0.)
                }
            }
            _ => audio
                .beat_marks
                .binary_search_by_key(&local, |b| b.frame)
                .ok()
                .map(|i| &audio.beat_marks[i])
                .filter(|b| json!(b.kind) == m.source)
                .map(|b| b.strength)
                .unwrap_or(0.),
        };
        if val <= 0. || val < m.threshold {
            continue;
        }
        for f in (i - attack).max(0)..=(i + decay).min(c.duration - 1) {
            let w = if f < i {
                1. - (i - f) as f64 / attack as f64
            } else {
                (1. - (f - i) as f64 / decay as f64).powi(2)
            };
            levels[f as usize] = f64::max(levels[f as usize], w * val as f64);
        }
    }
    if !levels.iter().any(|v| *v > 0.) {
        return Err("No matching audio in the shot. Check timing, analysis and threshold".into());
    }
    let amount = m.amount as f64;
    let axes = match target {
        "shake" => vec![("x", c.x, 0.0006, 9.), ("y", c.y, 0.0006, 9.)],
        "exposure" => vec![("exposure", c.exposure, 0.03, 3.)],
        "blur" => vec![("blur", c.blur, 1., 100.)],
        "scale" => vec![("scale", c.scale, c.scale * 0.01, 8.)],
        "bloom" | "halation" | "aberration" => {
            let (axis, kind) = match target {
                "bloom" => ("fx9", 9),
                "halation" => ("fx10", 10),
                _ => ("fx4", 4),
            };
            if !c.effects.iter().any(|e| e.kind == kind) {
                stage(
                    p,
                    &json!({"op":"set_effects","id":id,"effects":[{"kind":kind}],"append":true}),
                )?
            }
            vec![(axis, 0., 0.01, 1.)]
        }
        _ => return Err("Unsupported modulation".into()),
    };
    for (axis, base, factor, max) in axes {
        let mut keys = vec![];
        for (i, v) in levels.iter().enumerate() {
            if *v == 0.
                && i > 0
                && i + 1 < levels.len()
                && levels[i - 1] == 0.
                && levels[i + 1] == 0.
            {
                continue;
            }
            let phase = match axis {
                "x" => (i as f64 * 2.399 + 1.).sin(),
                "y" => (i as f64 * 1.761).cos(),
                _ => 1.,
            };
            keys.push(
                json!({"frame":i,"mode":"Linear","value":(base+factor*v*amount*phase).min(max)}),
            );
        }
        stage(
            p,
            &json!({"op":"set_curve_keys","id":id,"channel":axis,"keys":keys}),
        )?
    }
    Ok(())
}
#[cfg(feature = "system-media")]
fn track_motion(p: &mut Project, op: &str, a: &Value, root: Option<&Path>) -> R<()> {
    let c = clip(p, text(a, "id")?)?;
    let target = if op == "auto_reframe" {
        c
    } else {
        clip(p, text(a, "target")?)?
    };
    let start = c.start.max(target.start);
    let end = (c.start + c.duration).min(target.start + target.duration);
    if !(1..=4096).contains(&(end - start)) || c.reverse || c.curves.contains_key("speed") {
        return Err("Track up to 4096 overlapping forward frames at constant speed".into());
    }
    let path = macros::source(
        root.ok_or("Open the associated media library")?,
        c.asset_id.as_deref().ok_or("Choose video")?,
    )?;
    let mut reader = mortar_codecs::Reader::open(&path)?;
    let mut tracker = None;
    let x = a["x"].as_f64().unwrap_or(0.5) as f32;
    let y = a["y"].as_f64().unwrap_or(0.5) as f32;
    let mut xs = vec![];
    let mut ys = vec![];
    let mut last = None;
    for f in start..end {
        let image = reader.at(c.source_in + (f - c.start) as f64 * c.speed / p.fps)?;
        let w = 320usize;
        let h = (image.height() as usize * w / image.width() as usize).clamp(32, 640);
        let mut pixels = Vec::with_capacity(w * h);
        for row in 0..h {
            for col in 0..w {
                let rgb = image.get_pixel(
                    (col * image.width() as usize / w) as u32,
                    (row * image.height() as usize / h) as u32,
                );
                pixels.push(
                    ((rgb[0] as u32 * 54 + rgb[1] as u32 * 183 + rgb[2] as u32 * 19) >> 8) as u8,
                )
            }
        }
        if tracker.is_none() {
            tracker = Some(super::tracker::Tracker::new(&pixels, w, x, y)?)
        }
        let [xf, yf, _] = tracker.as_mut().unwrap().step(&pixels)?;
        let (tx, ty) = if op == "auto_reframe" {
            let dx = 0.5 - (xf as f64 - 0.5) * c.scale;
            let dy = 0.5 - (yf as f64 - 0.5) * c.scale;
            let (px, py) = last.unwrap_or((dx, dy));
            let pos = (px * 0.75 + dx * 0.25, py * 0.75 + dy * 0.25);
            last = Some(pos);
            pos
        } else {
            (
                c.x + (xf as f64 - 0.5) * c.scale,
                c.y + (yf as f64 - 0.5) * c.scale,
            )
        };
        xs.push(json!({"frame":f-target.start,"value":tx}));
        ys.push(json!({"frame":f-target.start,"value":ty}));
    }
    let id = target.id.clone();
    for (channel, keys) in [("x", xs), ("y", ys)] {
        stage(
            p,
            &json!({"op":"set_curve_keys","id":id,"channel":channel,"keys":keys}),
        )?
    }
    Ok(())
}
fn silences(p: &mut Project, a: &Value) -> R<()> {
    let c = clip(p, text(a, "id")?)?.clone();
    if c.reverse || c.curves.contains_key("speed") || c.link.is_some() {
        return Err("Select an unlinked, forward, constant-speed dialogue clip".into());
    }
    let min = a["minFrames"]
        .as_i64()
        .unwrap_or((p.fps * 0.45).ceil() as i64)
        .clamp(2, 648000);
    let threshold = a["threshold"].as_f64().unwrap_or(0.012).clamp(0., 1.) as f32;
    let mut spans = vec![];
    let mut left = 0;
    let mut end = 0;
    for i in 0..=c.duration {
        if i == c.duration
            || super::energy(p, &c, i, false).ok_or("Missing audio levels")? >= threshold
        {
            if i - end >= min {
                if left < end {
                    spans.push((left, end))
                }
                left = i
            }
            end = i + 1;
        }
    }
    if left < c.duration {
        spans.push((left, c.duration))
    }
    if spans.is_empty() || spans == vec![(0, c.duration)] || spans.len() > 512 {
        return Err("No usable speech range or more than 512 edits".into());
    }
    let stem = unique(p, "speech");
    let mut pos = c.start;
    stage(p, &json!({"op":"delete_clip","id":c.id}))?;
    let track = p
        .tracks
        .iter_mut()
        .find(|t| t.id == a["trackId"])
        .ok_or("Missing original track")?;
    for (i, (left, right)) in spans.into_iter().enumerate() {
        let mut piece = c.clone();
        mortar_engine::window(&mut piece, left, right - c.duration, p.fps)?;
        if i > 0 {
            piece.id = format!("{stem}_{i}")
        }
        piece.start = pos;
        pos += piece.duration;
        track.clips.push(piece);
    }
    Ok(())
}
fn execute(p: &mut Project, a: &Value, root: Option<&Path>) -> R<()> {
    let op = text(a, "op")?;
    match op {
        "batch_mark_beats" => {
            let beats = query(p, "query_beats", a, root)?;
            let beats = beats
                .as_array()
                .filter(|v| !v.is_empty())
                .ok_or("No detected beats match")?;
            for b in beats {
                stage(
                    p,
                    &json!({"op":"set_marker","label":a.get("label").unwrap_or(&b["kind"]),"color":text(a,"color")?,"frame":b["frame"]}),
                )?;
            }
        }
        "macro_story_cut" => {
            story::assemble(p, a, root)?;
        }
        "macro_broll_on_transcript" if a["assetId"].is_string() => overlay(p, a, root)?,
        "macro_remove_silences" => {
            let mut spec = a.clone();
            spec["trackId"] = json!(
                p.tracks
                    .iter()
                    .find(|t| t.clips.iter().any(|c| c.id == a["id"]))
                    .ok_or("Select a clip")?
                    .id
            );
            silences(p, &spec)?
        }
        "macro_jl_cut"
        | "macro_grade_project"
        | "macro_mix_and_level"
        | "macro_broll_on_transcript"
        | "macro_beat_montage"
        | "macro_apply_pacing_arc" => {
            let key = if op == "macro_apply_pacing_arc" {
                "macro.pacing".into()
            } else {
                op.replacen('_', ".", 1)
            };
            let mut result = macros::run(p.clone(), &key, a, root)?;
            *p = serde_json::from_value(result["project"].take()).map_err(|e| e.to_string())?;
        }
        #[cfg(not(feature = "system-media"))]
        "track_and_pin" | "auto_reframe" => {
            return Err("Motion tracking requires a media-enabled build".into())
        }
        #[cfg(feature = "system-media")]
        "track_and_pin" | "auto_reframe" => track_motion(p, op, a, root)?,
        "set_audio" if a["autoDuck"] == true || a["normalizeLufs"].is_number() => {
            let id = text(a, "id")?;
            let mut opts = a.clone();
            #[cfg(not(feature = "system-media"))]
            if a["normalizeLufs"].is_number() {
                return Err("Loudness measurement requires a media-enabled build".into());
            }
            #[cfg(feature = "system-media")]
            if let Some(target) = a["normalizeLufs"].as_f64() {
                let c = clip(p, id)?;
                if !(-40.0..=-5.).contains(&target) {
                    return Err("Choose -40 through -5 LUFS".into());
                }
                let path = macros::source(
                    root.ok_or("Open the media library")?,
                    c.asset_id.as_deref().ok_or("Choose audio")?,
                )?;
                let mut meter = mortar_codecs::dsp::Normalize::new()?;
                mortar_codecs::decode_pcm(
                    &path,
                    c.source_in,
                    c.duration as f64 * c.speed / p.fps,
                    |_, samples| meter.observe(samples),
                )?;
                opts["gainDb"] =
                    json!((20. * (meter.gain_for(target)? as f64).log10()).clamp(-60., 24.));
            }
            if a["autoDuck"] == true {
                editorial::duck(p, &[id.to_string()])?;
                opts["keys"] = json!(clip(p, id)?.keys)
            }
            stage(p, &opts)?;
        }
        "set_modulator" => {
            let analyze =
                matches!(a["source"].as_str(), Some("subBass" | "sub")) && !a["bass"].is_array();
            #[cfg(not(feature = "system-media"))]
            let spec = if analyze {
                return Err("Provide a bass envelope in this build".into());
            } else {
                a.clone()
            };
            #[cfg(feature = "system-media")]
            let mut spec = a.clone();
            #[cfg(feature = "system-media")]
            if analyze {
                let c = clip(p, text(a, "audio")?)?;
                let seconds = c.duration as f64 * c.speed / p.fps;
                if seconds > 600. {
                    return Err("Select up to ten minutes of sub-bass audio".into());
                }
                let path = macros::source(
                    root.ok_or("Open the local library")?,
                    c.asset_id.as_deref().ok_or("Missing audio source")?,
                )?;
                let mut bass = super::bass::Bass::default();
                mortar_codecs::decode_pcm(&path, c.source_in, seconds, |_, samples| {
                    bass.push(samples);
                    Ok(())
                })?;
                spec["bass"] = json!(bass.finish());
                spec["bassStart"] = json!(c.source_in);
            }
            stage(p, &spec)?;
            animate(p, &spec)?
        }
        _ if EDITS.contains(&op) => stage(p, a)?,
        _ => return Err(format!("Unknown edit {op}")),
    }
    Ok(())
}
pub fn apply(session: &mut Session, ops: &[Value], root: Option<&Path>) -> R<Value> {
    if ops.is_empty() || ops.len() > 256 {
        return Err("Submit 1 to 256 edits".into());
    }
    let mut draft = (*session.project).clone();
    for (i, a) in ops.iter().enumerate() {
        let protected = draft
            .tracks
            .iter()
            .filter(|t| {
                t.locked
                    && a["op"] != "switch_sequence"
                    && !(a["op"] == "update_track" && (a["trackId"] == t.id || a["id"] == t.id))
            })
            .map(|t| (t.id.clone(), json!(t)))
            .collect::<Vec<_>>();
        execute(&mut draft, a, root)
            .and_then(|_| {
                for (id, state) in protected {
                    if !draft.tracks.iter().any(|t| t.id == id && json!(t) == state) {
                        return Err(format!("Track {id} is locked"));
                    }
                }
                draft.validate()
            })
            .map_err(|err| format!("Edit {} ({}): {err}. Batch rolled back.", i + 1, a["op"]))?;
    }
    let diff = editorial::diff(&session.project, &draft);
    session.execute("timeline.replace", json!({"project":draft}))?;
    Ok(diff)
}

pub fn description(op: &str) -> &'static str {
    match op{
 "query_timeline"=>"Track states, clips and timing, transitions, markers and sequence names. Start and end are timeline frames.",
 "query_assets"=>"Search the bin for source metadata, available transcripts, shots and tempo.",
 "query_shots"=>"Filter indexed shots by tags, framing, direction and energy.",
 "query_transcript"=>"Find timed words, phrases or utterances in the local transcript.",
 "query_beats"=>"Find classified audio hits in absolute sequence frames.",
 "inspect_clip"=>"Read the complete editable state for this clip ID.",
 "inspect_frame"=>"Composite the current frame locally and return a 4 by 4 RGB grid plus clipping and darkness.",
 "fit_clips"=>"Fit the specified ordered clips to equal lengths ending on an exact frame.",
 "set_modulator"=>"Bind audio to a visual property and generate editable response curves.",
 "set_curve_keys"=>"Replace a channel with clip-local frame, value and interpolation keys.",
 "track_and_pin"=>"Track a normalized source point and animate the target clip over the shared time range.",
 "auto_reframe"=>"Keep a tracked point centered with smoothed position curves.",
 "set_transform"=>"Position a clip with normalized x/y, scale 0.05 to 8, rotation in degrees, opacity 0 to 1 and blend mode.",
 "set_mask"=>"Add a rectangle, ellipse, rounded or pen mask with feather controls.",
 "set_color"=>"Set temperature, exposure, contrast, saturation, wheels or curves.",
 "set_effects"=>"Replace or append the rack of GPU effects. Effects use kind, amount and radius.",
 "set_speed"=>"Set source speed, reverse, pitch and nearest, blend or flow interpolation.",
 "set_marker"=>"Add a sequence marker or clip-local marker with hex color.",
 "batch_mark_beats"=>"Mark matching kick, snare, hat or accent hits with hex color.",
 "macro_broll_on_transcript"=>"Place a bin asset at a spoken phrase on an overlay track.",
 "macro_remove_silences"=>"Cut quiet regions on an unlinked dialogue clip using its measured RMS.",
 "macro_apply_pacing_arc"=>"Tighten the selected shots with the pacing macro.",
 "macro_mix_and_level"=>"Duck music beneath speech and measure integrated loudness.",
 "macro_beat_montage"=>"Cut indexed shots on detected beats.",
 "macro_grade_project"=>"Apply an editable grade to every unlocked media shot. Preserve titles and audio.",
 "macro_story_cut"=>"Build an editable hook, build, climax and outro sequence from the bin.",
 "macro_jl_cut"=>"Offset a dialogue seam and crossfade audio.",
 _=>"Apply an undoable edit in memory. Use exact IDs from query_timeline. Times are frames except sourceIn in seconds."
 }
}
pub fn schema(op: &str) -> Value {
    let fields = match op {
        "query_timeline" => "trackId kind name start end offset limit",
        "query_assets" => "assetId name query kind offset limit",
        "query_shots" => "assetId query motion subject framing minEnergy maxEnergy offset limit",
        "query_transcript" => "assetId phrase query kind offset limit",
        "query_beats" => "id kind start end offset limit",
        "inspect_frame" => "frame",
        "inspect_clip" | "delete_clip" => "id",
        "insert_clip" => "id assetId name text trackId start sourceIn duration adjustment caption",
        "move_clip" | "duplicate_clip" => "id newId trackId start",
        "trim_clip" => "id mode edge delta",
        "split_clip" => "id newId frame",
        "link_clips" | "unlink_clips" | "create_compound" => "ids trackId newId name",
        "add_track" => "trackId kind",
        "update_track" => "trackId mute solo lock gainDb pan voiceIsolation eq compressor",
        "set_aspect" => "aspect width height",
        "switch_sequence" => "index",
        "fit_clips" => "ids start end",
        "set_transition" => "left right kind duration",
        "remove_transition" => "left",
        "set_fades" => "id fadeIn fadeOut fadeBlack fadeCurve",
        "set_transform" => "id scale rotation x y opacity blendMode",
        "set_crop" => "id left right top bottom",
        "set_mask" => "id shape radius feather invert pen x y width height",
        "set_curve_keys" => "id channel keys",
        "auto_reframe" | "track_and_pin" => "id target x y",
        "set_color" => {
            "id temperature exposure contrast saturation intensity look colorCurves wheels"
        }
        "set_effects" => "id effects append",
        "set_modulator" => "id audio source target amount attack decay threshold bass bassStart",
        "set_speed" => "id speed reverse maintainPitch interpolation ramp",
        "set_audio" => "id gainDb pan fill gainKeys voiceIsolation autoDuck normalizeLufs",
        "set_text" => "id text fontSize color titleStyle caption fontId preset",
        "set_marker" => "id label frame color absolute",
        "batch_mark_beats" => "id label kind color start end",
        "macro_broll_on_transcript" => "assetId ids phrase trackId duration sourceIn speechAssetId",
        "macro_grade_project" => "prompt",
        "macro_story_cut" => "assetIds musicAssetId targetSeconds prompt",
        "macro_remove_silences" => "id minFrames threshold",
        _ => "ids direction frames prompt",
    };
    let mut props = json!({});
    for field in fields.split_whitespace() {
        props[field] = match field {
            "start" | "end" | "frame" | "duration" | "delta" | "frames" | "index" | "offset"
            | "limit" | "minFrames" => json!({"type":"integer"}),
            "mute" | "solo" | "lock" | "eq" | "compressor" | "adjustment" | "caption"
            | "invert" | "append" | "reverse" | "maintainPitch" | "autoDuck" | "fadeBlack"
            | "absolute" => json!({"type":"boolean"}),
            "targetSeconds" => json!({"type":"number","minimum":1,"maximum":300}),
            "ids" | "assetIds" => json!({"type":"array","items":{"type":"string"}}),
            "keys" | "gainKeys" | "effects" | "ramp" => {
                json!({"type":"array","items":{"type":"object"}})
            }
            "bass" | "wheels" => json!({"type":"array"}),
            "colorCurves" | "titleStyle" | "pen" => json!({"type":"object"}),
            "left" | "right" if op != "set_crop" => json!({"type":"string"}),
            "amount" | "attack" | "threshold" | "decay" | "gainDb" | "pan" | "speed"
            | "minEnergy" | "maxEnergy" | "voiceIsolation" | "radius" | "width" | "height"
            | "exposure" | "contrast" | "temperature" | "saturation" | "scale" | "rotation"
            | "x" | "y" | "opacity" | "sourceIn" | "left" | "right" | "top" | "bottom"
            | "normalizeLufs" | "fontSize" | "intensity" | "feather" | "bassStart" => {
                json!({"type":"number"})
            }
            _ => json!({"type":"string"}),
        };
    }
    json!({"type":"object","properties":props,"additionalProperties":false})
}
