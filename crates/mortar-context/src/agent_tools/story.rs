//! Build an editable sequence from local analysis. Preserve the current cut
//! as a separate sequence and never touch a source file or cloud provider.
use super::*;
#[derive(Clone)]
struct Moment {
    asset: String,
    begin: i64,
    end: i64,
    energy: f64,
    words: usize,
    rank: f64,
    sound: bool,
}
fn seconds(a: &Value) -> f64 {
    let prompt = a["prompt"].as_str().unwrap_or("").to_lowercase();
    let n = prompt.split_whitespace().collect::<Vec<_>>();
    a["targetSeconds"]
        .as_f64()
        .or_else(|| {
            n.iter().enumerate().find_map(|(i, w)| {
                let v = w.trim_end_matches(|c: char| !c.is_ascii_digit());
                let suffix = w.strip_prefix(v).unwrap_or("").trim_start_matches('-');
                if suffix.starts_with('s') || n.get(i + 1).is_some_and(|s| s.starts_with("sec")) {
                    v.parse().ok()
                } else {
                    None
                }
            })
        })
        .unwrap_or(30.)
        .clamp(1., 300.)
}
fn add(p: &mut Project, kind: &str) -> R<String> {
    let name = unique(p, "story");
    stage(p, &json!({"op":"add_track","trackId":name,"kind":kind}))?;
    Ok(name)
}
#[cfg(feature = "system-media")]
fn match_light(p: &mut Project, root: &Path) {
    let mut readers = std::collections::HashMap::new();
    let mut levels = vec![];
    for c in &p.tracks[0].clips {
        let id = c.asset_id.as_deref().unwrap_or("");
        if !readers.contains_key(id) {
            if readers.len() >= 4 {
                readers.clear()
            }
            if let Ok(r) =
                macros::source(root, id).and_then(|path| mortar_codecs::Reader::open(&path))
            {
                readers.insert(id, r);
            }
        }
        let light = readers
            .get_mut(id)
            .and_then(|r| r.at(c.source_in + c.duration as f64 / (2. * p.fps)).ok())
            .map(|img| {
                let mut v = 0.;
                let mut n = 0;
                for rgb in img.pixels().step_by((img.len() / 4096).max(1)) {
                    v += 0.2126 * rgb[0] as f64 + 0.7152 * rgb[1] as f64 + 0.0722 * rgb[2] as f64;
                    n += 1;
                }
                v / n.max(1) as f64
            });
        levels.push(light)
    }
    let mut vals: Vec<_> = levels.iter().flatten().copied().collect();
    vals.sort_by(f64::total_cmp);
    if let Some(median) = vals.get(vals.len() / 2) {
        for (c, light) in p.tracks[0].clips.iter_mut().zip(levels) {
            if let Some(v) = light {
                c.exposure = ((median.max(8.) / v.max(8.)).log2() * 0.7).clamp(-0.55, 0.55)
            }
        }
    }
}
pub(crate) fn assemble(p: &mut Project, a: &Value, root: Option<&Path>) -> R<String> {
    if p.tracks.iter().any(|t| t.locked) {
        return Err("Unlock the current sequence before creating a story cut.".into());
    }
    let fps = p.fps;
    let prompt = a["prompt"].as_str().unwrap_or("").to_lowercase();
    let selected: Vec<_> = a["assetIds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let target = (fps * seconds(a)).round() as i64;
    let fast = prompt.contains("energy") || prompt.contains("fast") || prompt.contains("montage");
    let average = (fps * if fast { 1.65 } else { 3.25 }).round().max(1.) as i64;
    let mut moments = vec![];
    for source in p
        .assets
        .iter()
        .filter(|s| s.kind == "video" && (selected.is_empty() || selected.contains(&s.id.as_str())))
    {
        let length = (source.duration_sec * fps).floor() as i64;
        let indexed = shots(p, root, &source.id);
        let speech = transcript(p, root, &source.id);
        let words = speech["words"].as_array();
        let ticks = mortar_engine::frame_ticks(fps);
        let mut spans: Vec<_> = indexed
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| {
                Some((
                    v["start"].as_i64()? / ticks,
                    (v["end"].as_i64()? / ticks).min(length),
                    v["energy"].as_f64().unwrap_or_default(),
                    v["quality_score"].as_f64().unwrap_or(0.5),
                    v.to_string().to_lowercase(),
                ))
            })
            .collect();
        if spans.is_empty() {
            spans.push((0, length, 0., 0.5, source.name.to_lowercase()))
        }
        for (start, stop, energy, quality, tags) in spans {
            let mut begin = start.max(0);
            while begin < stop && moments.len() < 8192 {
                let end = if stop - begin < average * 3 / 2 {
                    stop
                } else {
                    begin + average
                };
                if end - begin < (fps * 0.25).ceil() as i64 {
                    break;
                }
                let mut count = 0;
                let mut topical = 0;
                for word in words.into_iter().flatten() {
                    let at = word["start"].as_f64().unwrap_or(-1.) * fps;
                    if at >= begin as f64 && at < end as f64 {
                        count += 1;
                        let s = word["word"].as_str().unwrap_or("").to_lowercase();
                        if s.len() > 3 && prompt.contains(&s) {
                            topical += 1
                        }
                    }
                }
                let terms = prompt
                    .split_whitespace()
                    .filter(|w| w.len() > 3 && tags.contains(*w))
                    .count();
                moments.push(Moment {
                    asset: source.id.clone(),
                    begin,
                    end,
                    energy,
                    words: count,
                    rank: quality + (terms + topical).min(4) as f64 * 0.8,
                    sound: source.has_audio,
                });
                begin = end;
            }
        }
    }
    if moments.is_empty() {
        return Err("Add video to the bin before assembling a story.".into());
    }
    let prior = super::super::song(p, &[])
        .and_then(|id| clips(p).find(|c| c.id == id))
        .filter(|c| {
            p.assets
                .iter()
                .any(|v| v.kind == "audio" && Some(&v.id) == c.asset_id.as_ref())
        });
    let music = a["musicAssetId"]
        .as_str()
        .or_else(|| prior.and_then(|c| c.asset_id.as_deref()))
        .or_else(|| {
            p.assets
                .iter()
                .find(|s| s.kind == "audio")
                .map(|s| s.id.as_str())
        });
    let music = if prompt.contains("no music") || music == Some("") {
        None
    } else {
        music.map(str::to_owned)
    };
    let mut beats = prior
        .filter(|v| v.asset_id == music)
        .map(|c| c.beats.clone())
        .unwrap_or_default();
    if let Some(id) = music.as_deref() {
        if let Some(meta) = sidecar(root, id, "analysis.v1.json") {
            if meta["sourceIn"].as_f64() == Some(0.) && meta["fps"].as_f64() == Some(fps) {
                beats = meta["beats"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_i64)
                    .collect();
            }
        }
    }
    if let Some(b) = a["beats"].as_array() {
        beats = b.iter().filter_map(Value::as_i64).collect()
    }
    if p.end() > 0 || !p.markers.is_empty() {
        let old = json!({"name":p.sequence_name.as_deref().unwrap_or("Sequence 1"),"tracks":p.tracks,"markers":p.markers,"transitions":p.transitions,"width":p.width,"height":p.height,"aspect":p.aspect,"master":p.master});
        p.sequences
            .get_or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or("Invalid sequence list")?
            .push(old);
    }
    p.sequence_name = Some("Story cut".into());
    p.tracks.clear();
    p.markers.clear();
    p.transitions.clear();
    p.master = Mix::default();
    let video = add(p, "visual")?;
    let lanes = [add(p, "audio")?, add(p, "audio")?];
    let mut at = 0;
    let mut last = String::new();
    let mut parts = vec![];
    let mut marker = usize::MAX;
    while at < target && !moments.is_empty() && parts.len() < 512 {
        let t = at as f64 / target as f64;
        let phase = if t < 0.12 {
            0
        } else if t < 0.57 {
            1
        } else if t < 0.86 {
            2
        } else {
            3
        };
        let score = |m: &Moment| {
            let speech = if m.words > 0 { 1. } else { 0. };
            let energy = m.energy.max(0.).ln_1p();
            m.rank + speech * [1.2, 2., -0.6, 0.8][phase] + energy * [1.2, 0.1, 1.6, -0.8][phase]
                - if m.asset == last { 1.5 } else { 0. }
        };
        let index = moments
            .iter()
            .enumerate()
            .max_by(|(_, x), (_, y)| score(x).total_cmp(&score(y)))
            .unwrap()
            .0;
        let item = moments.swap_remove(index);
        let span = (item.end - item.begin).min(target - at);
        let stop = beats
            .iter()
            .copied()
            .filter(|&b| b > at + span * 2 / 3 && b <= at + span && at + span < target)
            .max()
            .unwrap_or(at + span);
        let len = stop - at;
        if phase != marker {
            stage(
                p,
                &json!({"op":"set_marker","frame":at,"label":(["Hook","Build","Climax","Outro"][phase]),"color":"#c86d45"}),
            )?;
            marker = phase;
        }
        stage(
            p,
            &json!({"op":"insert_clip","trackId":video,"assetId":item.asset,"start":at,"duration":len,"sourceIn":item.begin as f64/fps}),
        )?;
        if item.sound && (item.words > 0 || music.is_none()) {
            let n = parts.len();
            let handle = (fps * 0.16).round() as i64;
            let lead = if n % 2 == 1 {
                at.min(handle).min(item.begin)
            } else {
                0
            };
            let source_end = (p
                .assets
                .iter()
                .find(|v| v.id == item.asset)
                .unwrap()
                .duration_sec
                * fps)
                .floor() as i64;
            let tail = if n % 2 == 0 {
                handle.min(target - stop).min(source_end - item.begin - len)
            } else {
                0
            };
            stage(
                p,
                &json!({"op":"insert_clip","trackId":lanes[n%2],"assetId":item.asset,"start":at-lead,"duration":len+lead+tail,"sourceIn":(item.begin-lead) as f64/fps}),
            )?;
            let audio = p.tracks[1 + n % 2].clips.last_mut().unwrap();
            audio.fade_in = lead.max(1).min(audio.duration / 2);
            audio.fade_out = tail.max(1).min(audio.duration / 2);
        }
        last = item.asset;
        parts.push(len);
        at = stop;
    }
    for t in &mut p.tracks[1..] {
        for c in &mut t.clips {
            c.duration = c.duration.min(at - c.start);
            c.fade_out = c.fade_out.min(c.duration / 2)
        }
    }
    let mut ducked = 0;
    if let Some(id) = music {
        let bed = p
            .assets
            .iter()
            .find(|s| s.id == id && s.has_audio)
            .ok_or("Choose an audio asset for music.")?;
        let len = at.min((bed.duration_sec * fps).floor() as i64);
        let lane = add(p, "audio")?;
        stage(
            p,
            &json!({"op":"insert_clip","trackId":lane,"assetId":id,"start":0,"duration":len}),
        )?;
        let c = &mut p.tracks.last_mut().unwrap().clips[0];
        c.gain_db = -9.;
        c.fade_out = (fps as i64).min(len / 3);
        c.beats = beats.into_iter().filter(|&b| b >= 0 && b < len).collect();
        c.beats.sort();
        c.beats.dedup();
        let id = c.id.clone();
        ducked = editorial::duck(p, &[id]).unwrap_or(0);
    }
    p.validate()?;
    let mut measured = false;
    if let Some(root) = root {
        #[cfg(feature = "system-media")]
        match_light(p, root);
        if p.tracks
            .iter()
            .any(|t| t.kind == "audio" && !t.clips.is_empty())
        {
            let mut bus = crate::audio::Bus::default();
            let mut meter = mortar_codecs::dsp::Normalize::new()?;
            let mut paths = std::collections::HashMap::new();
            for c in p
                .tracks
                .iter()
                .filter(|t| t.kind == "audio")
                .flat_map(|t| &t.clips)
            {
                if let Some(id) = c.asset_id.as_deref() {
                    if !paths.contains_key(id) {
                        paths.insert(id, macros::source(root, id)?);
                    }
                }
            }
            for f in 0..p.end() {
                meter.observe(&bus.mix(
                    |id| paths.get(id).cloned().ok_or("Missing source".into()),
                    p,
                    f,
                )?)?;
            }
            if let Ok(g) = meter.gain() {
                if g.is_finite() {
                    p.master.db = (20. * g.log10()).clamp(-80., 12.);
                    measured = true
                }
            }
        }
    }
    Ok(format!(
        "Story cut · {} shots · {:.1} s · {ducked} ducked regions{}",
        parts.len(),
        at as f64 / fps,
        if measured {
            " · measured for -16 LUFS"
        } else {
            ""
        }
    ))
}
