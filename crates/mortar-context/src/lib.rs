pub mod agent_tools;
pub mod audio;
pub mod bass;
pub mod editorial;
pub mod macros;
pub mod shots;
pub mod template;
use mortar_engine::{model::*, window, Session};
use serde_json::{json, Value};
pub fn song(p: &Project, ids: &[String]) -> Option<String> {
    p.tracks
        .iter()
        .filter(|t| t.kind == "audio" && !t.muted)
        .flat_map(|t| &t.clips)
        .filter(|c| !c.disabled && c.asset_id.is_some())
        .max_by_key(|c| (ids.contains(&c.id), c.link.is_none(), c.duration))
        .map(|c| c.id.clone())
}
pub fn energy(p: &Project, c: &Clip, frame: i64, peak: bool) -> Option<f32> {
    let a = p
        .assets
        .iter()
        .find(|a| Some(&a.id) == c.asset_id.as_ref())?;
    let v = if peak { &a.peaks } else { &a.rms };
    if v.is_empty() || a.duration_sec <= 0. {
        return None;
    }
    let pos = if c.reverse {
        c.duration - 1 - frame
    } else {
        frame
    };
    let i =
        ((c.source_in + pos as f64 * c.speed / p.fps) * v.len() as f64 / a.duration_sec) as usize;
    Some(v[i.min(v.len() - 1)].abs())
}
fn clips(p: &Project) -> impl Iterator<Item = &Clip> {
    p.tracks.iter().flat_map(|t| &t.clips)
}
fn grid(p: &Project, ids: &[String]) -> Vec<i64> {
    let Some(id) = song(p, ids) else {
        return vec![];
    };
    let c = clips(p).find(|c| c.id == id).unwrap();
    c.beats.iter().map(|b| b + c.start).collect()
}
pub fn brief(p: &Project, selected: &str, frame: i64) -> Value {
    let mut near = clips(p).collect::<Vec<_>>();
    near.sort_by_key(|c| {
        (
            c.id != selected,
            (c.start - frame).max(frame - c.start - c.duration).max(0),
        )
    });
    let beats = grid(p, &[selected.into()]);
    let mut spans = beats.windows(2).map(|w| w[1] - w[0]).collect::<Vec<_>>();
    spans.sort();
    let bpm = spans
        .get(spans.len() / 2)
        .map(|d| (60. * p.fps / *d as f64).round() as i64);
    let music = song(p, &[selected.into()]).and_then(|id| clips(p).find(|c| c.id == id));
    let mut peaks = beats
        .iter()
        .filter_map(|b| {
            let c = music?;
            Some((*b, (energy(p, c, *b - c.start, false)? * 1000.) as i64))
        })
        .collect::<Vec<_>>();
    peaks.sort_by_key(|k| -k.1);
    peaks.truncate(3);
    let mut cuts = p
        .tracks
        .iter()
        .filter(|t| t.kind == "visual")
        .flat_map(|t| &t.clips)
        .filter(|c| c.asset_id.is_some())
        .map(|c| c.start)
        .collect::<Vec<_>>();
    cuts.sort_by_key(|f| (*f - frame).abs());
    cuts.truncate(8);
    let mut closest = beats;
    closest.sort_by_key(|b| (*b - frame).abs());
    closest.truncate(10);
    closest.sort();
    json!({"style":p.edit_dna,"fps":p.fps,"aspect":p.aspect,"end":p.end(),"frame":frame,"selected":selected,"tracks":p.tracks.iter().map(|t|if t.kind=="audio"{"A"}else{"V"}).collect::<String>(),"bpmEstimate":bpm,"beats":closest,"peakRmsMilli":peaks,"cuts":cuts,"total":near.len(),"clips":near.into_iter().take(4).map(|c|json!([c.id,c.name.chars().take(18).collect::<String>(),c.start,c.duration])).collect::<Vec<_>>()})
}
pub fn inspect(p: &Project, id: &str, frame: i64, audio: bool) -> Value {
    let Some(c) = clips(p).find(|c| c.id == id) else {
        return json!({"error":"unknown clip"});
    };
    let f = (frame - c.start).clamp(0, c.duration - 1);
    if audio {
        return json!({"frame":frame,"rms":(-5..=5).map(|i|energy(p,c,(f+i*(p.fps/10.).round()as i64).clamp(0,c.duration-1),false)).collect::<Vec<_>>()});
    }
    json!({"id":id,"start":c.start,"duration":c.duration,"source":c.source_in,"speed":c.speed,"gainDb":c.gain_db,"text":c.text.as_deref().unwrap_or_default().chars().take(300).collect::<String>(),"motion":c.motion.iter().filter(|k|(k.frame-f).abs()<=(p.fps*2.)as i64).take(8).collect::<Vec<_>>(),"gain":c.keys.iter().filter(|k|(k.frame-f).abs()<=(p.fps*2.)as i64).take(8).collect::<Vec<_>>(),"position":[c.x,c.y,c.scale],"fades":[c.fade_in,c.fade_out]})
}
fn lint(p: &Project, beats: &[i64]) -> Vec<(i64, String, String)> {
    let mut issues = vec![];
    let mut spans = vec![];
    for t in p.tracks.iter().filter(|t| !t.muted) {
        for c in t.clips.iter().filter(|c| !c.disabled) {
            if t.kind == "visual" && !c.adjustment && c.text.is_none() {
                if c.duration < 3 {
                    issues.push((c.start, "Flash frame".into(), c.id.clone()))
                }
                spans.push((c.start, c.start + c.duration));
                if c.start > 0
                    && !beats.is_empty()
                    && c.start >= beats[0]
                    && c.start <= *beats.last().unwrap()
                    && beats.iter().all(|b| (*b - c.start).abs() > 2)
                {
                    issues.push((c.start, "Off beat".to_owned(), c.id.clone()))
                }
                if c.duration > (p.fps * 8.) as i64 && c.motion.is_empty() {
                    issues.push((
                        c.start + c.duration / 2,
                        "Long static shot".into(),
                        c.id.clone(),
                    ))
                }
            } else if t.kind == "audio" {
                let mut quiet = None;
                let step = (p.fps / 10.).ceil() as usize;
                let mut loud = false;
                for f in (0..c.duration).step_by(step) {
                    if !loud
                        && energy(p, c, f, true).unwrap_or_default() as f64
                            * 10f64.powf((c.gain_db + f64::from(t.mix.db + p.master.db)) / 20.)
                            > 1.001
                    {
                        issues.push((c.start + f, "Peak above 0 dB".into(), c.id.clone()));
                        loud = true
                    }
                    if energy(p, c, f, false).is_some_and(|e| e < 0.002) {
                        quiet.get_or_insert(f);
                    } else if let Some(a) = quiet.take() {
                        if (f - a) as f64 > p.fps * 1.5 {
                            issues.push((c.start + a, "Dead air".into(), c.id.clone()))
                        }
                    }
                }
                if let Some(a) = quiet {
                    if (c.duration - a) as f64 > p.fps * 1.5 {
                        issues.push((c.start + a, "Dead air".into(), c.id.clone()))
                    }
                }
            }
        }
    }
    spans.sort();
    let mut end = 0;
    for (a, b) in spans {
        if a > end {
            issues.push((end, format!("Black gap: {} frames", a - end), String::new()))
        }
        end = end.max(b)
    }
    issues.sort();
    issues.truncate(40);
    issues
}
fn impact(c: &mut Clip, recipe: &str, strength: f64, dir: f64) {
    let decay = c.duration.min(12) - 1;
    for f in [0, 1, 2, 4, 7, decay, c.duration - 1] {
        if f < 0 || f >= c.duration || c.motion.iter().any(|k| k.frame == f) {
            continue;
        }
        let u = f as f64 / decay.max(1) as f64;
        let power = if recipe == "cinema" || recipe == "talk" {
            f as f64 / c.duration as f64 * 0.05
        } else if u >= 1. {
            0.
        } else {
            0.16 * (-3.5 * u).exp()
        } * strength;
        let shake = if recipe == "anime" {
            if f % 2 == 0 {
                1.
            } else {
                -1.
            }
        } else {
            0.
        };
        c.motion.push(TransformKey {
            frame: f,
            x: c.x + power * dir * shake * 0.29,
            y: c.y + power * shake * 0.12,
            scale: (c.scale * (1. + power)).min(8.),
            rotation: power * shake * 9.,
        });
    }
    c.motion.sort_by_key(|k| k.frame);
    for axis in ["x", "y", "scale", "rotation"] {
        c.curves.insert(
            axis.into(),
            c.motion
                .iter()
                .map(|k| {
                    mortar_engine::curves::Key::auto(
                        k.frame,
                        match axis {
                            "x" => k.x,
                            "y" => k.y,
                            "scale" => k.scale,
                            _ => k.rotation,
                        },
                    )
                })
                .collect(),
        );
    }
}
// Evaluate a continuous speed envelope while keeping a single editable clip.
// The integral is normalized so the source out point and sequence length never move.
fn ramp(p: &mut Project, ids: &[String], beats: &[i64], strength: f64) -> Result<String, String> {
    let (t, i) = p
        .tracks
        .iter_mut()
        .filter(|t| t.kind == "visual" && !t.muted && !t.locked)
        .find_map(|t| {
            let i = t
                .clips
                .iter()
                .position(|c| ids.contains(&c.id) && c.asset_id.is_some() && !c.disabled)?;
            Some((t, i))
        })
        .ok_or("Select one video shot for a speed ramp")?;
    let c = t.clips[i].clone();
    if c.duration < 24
        || c.speed != 1.
        || c.reverse
        || c.fade_in + c.fade_out != 0
        || p.transitions
            .iter()
            .any(|r| r.left == c.id || r.right == c.id)
        || !p
            .assets
            .iter()
            .any(|a| Some(&a.id) == c.asset_id.as_ref() && a.kind == "video")
    {
        return Err(
            "Use a forward 1x video shot of 24 frames or longer without fades or transitions"
                .into(),
        );
    }
    let pivot = beats
        .iter()
        .map(|f| f - c.start)
        .filter(|f| *f >= 24 && *f < c.duration)
        .min_by_key(|f| (*f - c.duration * 3 / 4).abs())
        .unwrap_or(c.duration * 4 / 5);
    use mortar_engine::curves::Key;
    let pivot = pivot.min(c.duration - 2);
    let keys = vec![
        Key::auto(0, (1. - strength * 0.75).max(0.1)),
        Key::auto(pivot * 2 / 3, (1. - strength * 0.6).max(0.1)),
        Key::auto(pivot, 1. + strength * 2.),
        Key::auto(c.duration - 1, 1.),
    ];
    t.clips[i].curves.insert("speed".into(), keys);
    Ok(format!(
        "Continuous speed ramp peaks at {:.2}s. The source in and out points stay fixed.",
        (c.start + pivot) as f64 / p.fps
    ))
}
pub fn direct(
    p: Project,
    ids: &[String],
    recipe: &str,
    strength: f64,
    stride: usize,
    half: bool,
) -> Result<Value, String> {
    direct_filtered(p, ids, recipe, strength, stride, half, None)
}
pub fn requested_drum(text: &str) -> Option<Drum> {
    let lower = text.to_ascii_lowercase();
    lower
        .split(|c: char| !c.is_alphabetic())
        .find_map(|s| match s {
            "kicks" | "kick" => Some(Drum::Kick),
            "snares" | "snare" | "claps" | "clap" => Some(Drum::Snare),
            "hats" | "hat" | "cymbal" | "cymbals" | "hihat" | "hihats" => Some(Drum::Hat),
            "downbeat" | "downbeats" | "accents" => Some(Drum::Accent),
            _ => None,
        })
}
pub fn direct_filtered(
    p: Project,
    ids: &[String],
    recipe: &str,
    strength: f64,
    stride: usize,
    half: bool,
    drum: Option<Drum>,
) -> Result<Value, String> {
    let mut session = Session::new(p)?;
    let mut beats = grid(&session.project, ids);
    if let Some(kind) = drum {
        let song = song(&session.project, ids).ok_or("Choose a music track")?;
        let c = clips(&session.project)
            .find(|c| c.id == song)
            .ok_or("Music clip missing")?;
        beats = c
            .beat_marks
            .iter()
            .filter(|m| m.kind == kind)
            .map(|m| m.frame + c.start)
            .collect();
        if beats.is_empty() {
            return Err(format!("No {kind:?} hits detected in the music clip"));
        }
    }
    if half && drum.is_none() {
        let extra = beats
            .windows(2)
            .map(|w| (w[0] + w[1]) / 2)
            .collect::<Vec<_>>();
        beats.extend(extra);
        beats.sort();
        beats.dedup()
    }
    let mut next = (*session.project).clone();
    if recipe == "ramp" {
        let summary = ramp(&mut next, ids, &beats, strength)?;
        let result = session.execute("timeline.replace", json!({"project":next}))?;
        return Ok(json!({"project":result,"summary":summary,"passes":1}));
    }
    let before = lint(&next, &beats);
    let mut count = 0;
    let mut fixes = 0;
    let mut notes = vec![];
    let review = matches!(recipe, "review" | "repair");
    if review {
        for (frame, label, id) in &before {
            if recipe == "repair" && label == "Peak above 0 dB" {
                let cap = clips(&next)
                    .find(|c| &c.id == id)
                    .and_then(|c| {
                        next.assets
                            .iter()
                            .find(|a| Some(&a.id) == c.asset_id.as_ref())
                    })
                    .map(|a| a.peaks.iter().copied().fold(0f32, f32::max))
                    .unwrap_or_default();
                if let Some(c) = next
                    .tracks
                    .iter_mut()
                    .filter(|t| !t.locked)
                    .flat_map(|t| &mut t.clips)
                    .find(|c| &c.id == id)
                {
                    c.gain_db =
                        (-1. - 20. * (cap as f64).max(0.00001).log10()).clamp(-60., c.gain_db);
                    fixes += 1;
                    continue;
                }
            }
            let note = format!("{:.2}s: {label}", *frame as f64 / next.fps);
            if notes.len() < 5 {
                notes.push(note.clone())
            }
            if !next
                .markers
                .iter()
                .any(|m| m.frame == *frame && m.label == note)
            {
                next.markers.push(Marker {
                    id: format!("review_{}_{}", frame, next.markers.len()),
                    frame: *frame,
                    label: note,
                    color: if label == "Off beat" {
                        "#eead38"
                    } else {
                        "#de5035"
                    }
                    .into(),
                });
                count += 1
            }
        }
    } else {
        if !matches!(
            recipe,
            "hype" | "anime" | "talk" | "cinema" | "sync" | "flash"
        ) {
            return Err("Unknown recipe".into());
        }
        if beats.is_empty() && matches!(recipe, "hype" | "anime" | "sync") {
            return Err("Add a music track with audible beats, or select a different song.".into());
        }
        let explicit = next
            .tracks
            .iter()
            .filter(|t| t.kind == "visual")
            .flat_map(|t| &t.clips)
            .any(|c| ids.contains(&c.id));
        let mut serial = 0;
        let mut changed = 0;
        let mut active = false;
        let mut picks = 0;
        let mut unlinked = std::collections::HashSet::new();
        let mut stamped = vec![];
        for t in &mut next.tracks {
            if t.kind != "visual" || t.muted || t.locked || active && !explicit {
                continue;
            }
            let mut result = vec![];
            let pool = t
                .clips
                .iter()
                .filter(|c| {
                    !c.disabled
                        && c.asset_id.is_some()
                        && (!explicit || ids.contains(&c.id))
                        && c.markers.is_empty()
                        && c.motion.is_empty()
                })
                .collect::<Vec<_>>();
            for c in &t.clips {
                if c.disabled || c.asset_id.is_none() || explicit && !ids.contains(&c.id) {
                    result.push(c.clone());
                    continue;
                }
                if next
                    .transitions
                    .iter()
                    .any(|tr| tr.left == c.id || tr.right == c.id)
                {
                    return Err(
                        "Remove transitions from the selected shots before recutting".into(),
                    );
                }
                active = true;
                let mut edges = vec![c.start];
                let end = c.start + c.duration;
                let spacing = match recipe {
                    "cinema" => next.fps * 3.,
                    "talk" => next.fps * 2.,
                    _ => 3.,
                };
                for &beat in beats.iter().step_by(stride.clamp(1, 16)) {
                    if (beat - *edges.last().unwrap()) as f64 >= spacing
                        && (end - beat) as f64 >= spacing
                        && count + edges.len() <= 160
                    {
                        edges.push(beat)
                    }
                }
                edges.push(end);
                let mut previous = None;
                for (i, w) in edges.windows(2).enumerate() {
                    let size = w[1] - w[0];
                    let swap = matches!(recipe, "hype" | "anime")
                        && pool.len() > 1
                        && i % 2 == 1
                        && c.markers.is_empty()
                        && c.motion.is_empty();
                    let source = if swap {
                        pool.iter()
                            .cycle()
                            .skip(serial % pool.len())
                            .take(pool.len())
                            .find(|s| s.asset_id != c.asset_id && s.duration >= size)
                            .copied()
                            .unwrap_or(c)
                    } else {
                        c
                    };
                    let mut part = source.clone();
                    let offset = if source.id == c.id {
                        w[0] - c.start
                    } else {
                        picks += 1;
                        (source.duration - size) / 2
                    };
                    window(&mut part, offset, offset + size - source.duration, next.fps)?;
                    part.start = w[0];
                    if i > 0 && stamped.len() < 10 {
                        stamped.push(format!("{:.2}s", w[0] as f64 / next.fps))
                    }

                    if i > 0 {
                        serial += 1;
                        part.id = format!("cut_{}_{}", w[0], serial);
                        part.fade_in = 0;
                        count += 1;
                    }
                    if w[1] != end {
                        part.fade_out = 0
                    }
                    if edges.len() > 2 {
                        if let Some(link) = &c.link {
                            unlinked.insert(link.clone());
                        }
                        part.link = None
                    }
                    if !matches!(recipe, "sync" | "flash") {
                        impact(
                            &mut part,
                            recipe,
                            strength.clamp(0., 2.),
                            if serial % 2 == 0 { 1. } else { -1. },
                        );
                        changed += 1
                    }
                    if let Some(left) = previous {
                        if matches!(recipe, "anime" | "hype" | "cinema" | "flash") {
                            let kind = if recipe == "flash" {
                                "flash"
                            } else if recipe == "cinema" {
                                "fade"
                            } else if serial % 2 == 0 {
                                "whip"
                            } else {
                                "flash"
                            };
                            next.transitions.push(Transition {
                                id: format!("impact_{}_{}", w[0], serial),
                                left,
                                right: part.id.clone(),
                                kind: kind.into(),
                                duration: 3.min(2 * next.fps as i64),
                            })
                        }
                    }
                    previous = Some(part.id.clone());
                    result.push(part);
                }
            }
            t.clips = result;
        }
        for t in &mut next.tracks {
            for c in &mut t.clips {
                if c.link.as_ref().is_some_and(|l| unlinked.contains(l)) {
                    if t.locked {
                        return Err("Unlock linked sound before cutting".into());
                    }
                    c.link = None
                }
            }
        }
        if !active {
            return Err("Select unlocked video or image clips".into());
        }
        if count == 0 && changed == 0 {
            return Err("No beats inside the selected clips".into());
        }
        if !stamped.is_empty() {
            notes.push(format!("Cuts at {}.", stamped.join(", ")))
        }
        notes.push(format!(
            "{picks} alternate angles, {changed} motion passes. Source audio stays in place. Split visuals are unlinked."
        ));
    }
    let mut passes = 0;
    loop {
        passes += 1;
        next.validate()?;
        let issues = lint(&next, &beats);
        let mut retry = false;
        for (frame, label, id) in &issues {
            if before.contains(&(*frame, label.clone(), id.clone())) {
                continue;
            }
            if label == "Off beat" || label.starts_with("Black gap") {
                return Err(format!("Unsafe cut at frame {frame}: {label}"));
            }
            if label == "Peak above 0 dB" && passes < 3 {
                if let Some(c) = next
                    .tracks
                    .iter_mut()
                    .filter(|t| !t.locked)
                    .flat_map(|t| &mut t.clips)
                    .find(|c| &c.id == id)
                {
                    c.gain_db = (c.gain_db - 3.).max(-60.);
                    retry = true
                }
            }
        }
        if !retry || passes >= 3 {
            break;
        }
    }
    let result = session.execute("timeline.replace", json!({"project":next}))?;
    let summary = if review {
        format!(
            "{count} review markers, {fixes} peak fixes. {}",
            notes.join(" · ")
        )
    } else {
        format!(
            "{count} cuts on {} measured grid points. {}",
            beats.len(),
            notes.join(" ")
        )
    };
    Ok(json!({"summary":summary,"project":result,"passes":passes,"brief":brief(&result,"",0)}))
}

pub fn assemble(
    mut p: Project,
    ids: &[String],
    prompt: &str,
    strength: f64,
    stride: usize,
) -> Result<Value, String> {
    use mortar_engine::{curves::Key, frame_ticks};
    let q = prompt.to_lowercase();
    let grid = grid(&p, ids);
    let beat = q.contains("beat") || q.contains("chorus") || q.contains("drop");
    if beat && grid.len() < 2 {
        return Err("Add a track with at least two detected beats".into());
    }
    let index = p.shot_index.as_ref().ok_or("Index the video first")?;
    let mut items = vec![];
    let close = q.contains("close-up") || q.contains("close up");
    let fast = q.contains("movement") || q.contains("high motion") || q.contains("fast");
    let mut templates = std::collections::BTreeMap::new();
    let have_selection = clips(&p).any(|c| {
        ids.contains(&c.id)
            && c.asset_id
                .as_ref()
                .is_some_and(|id| index.get(id).is_some())
    });
    for t in p.tracks.iter().filter(|t| t.kind == "visual" && !t.muted) {
        for c in &t.clips {
            if c.disabled || have_selection && !ids.contains(&c.id) {
                continue;
            }
            let Some(id) = &c.asset_id else { continue };
            let Some(shots) = index[id].as_array() else {
                continue;
            };
            for v in shots {
                let energetic = v["energy"].as_f64().unwrap_or(0.) > 0.10;
                let tight = v["framing"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .contains("close");
                if (close || fast) && !(close && tight || fast && energetic) {
                    continue;
                }
                let start =
                    mortar_engine::seconds(v["start"].as_i64().ok_or("Invalid shot start")?)
                        .max(c.source_in);
                let end = mortar_engine::seconds(v["end"].as_i64().ok_or("Invalid shot end")?)
                    .min(c.source_in + c.duration as f64 * c.speed / p.fps);
                let n = ((end - start) * p.fps + 0.00001).floor() as i64;
                if n < 2 {
                    continue;
                }
                let mut item = v.clone();
                item["available"] = json!(n);
                item["source"] = json!(start);
                item["clip"] = json!(c.id);
                items.push(item);
                templates.insert(c.id.clone(), c.clone());
            }
        }
    }
    if items.is_empty() {
        return Err("Place matching footage on an enabled video track first".into());
    }
    shots::order(&mut items);
    let mut cursor = 0;
    if q.contains("chorus") {
        if let Some(m) = p
            .markers
            .iter()
            .find(|m| m.label.to_lowercase().contains("chorus"))
        {
            cursor = grid
                .iter()
                .copied()
                .min_by_key(|g| (g - m.frame).abs())
                .unwrap_or(0);
        } else if let Some(music) = song(&p, ids).and_then(|id| clips(&p).find(|c| c.id == id)) {
            let span = grid.len().min(8);
            cursor = grid
                .windows(span)
                .max_by_key(|w| {
                    w.iter()
                        .map(|f| {
                            (energy(&p, music, *f - music.start, false).unwrap_or(0.) * 1000.)
                                as i64
                        })
                        .sum::<i64>()
                })
                .map_or(0, |w| w[0]);
        }
    }
    let mut layer = Track {
        mix: Default::default(),
        id: format!("assembly_{}", p.tracks.len()),
        kind: "visual".into(),
        muted: false,
        solo: false,
        locked: false,
        clips: vec![],
    };
    let start = cursor;
    let mut joins = vec![];
    for item in items {
        let source = item["source"].as_f64().unwrap();
        let available = item["available"].as_i64().unwrap();
        let len = if beat {
            let Some(next) = grid
                .iter()
                .copied()
                .filter(|b| *b > cursor)
                .nth(stride.clamp(1, 8) - 1)
            else {
                break;
            };
            if next - cursor > available || next - cursor < 3 {
                continue;
            }
            next - cursor
        } else {
            available
        };
        let mut c = templates[item["clip"].as_str().unwrap()].clone();
        c.id = format!("take_{}_{}", p.tracks.len(), layer.clips.len());
        c.start = cursor;
        c.duration = len;
        c.speed = 1.;
        c.source_in = source;
        c.link = None;
        c.reverse = false;
        c.keys.clear();
        c.motion.clear();
        c.beats.clear();
        c.beat_marks.clear();
        c.markers.clear();
        c.curves.clear();
        c.fade_in = 0;
        c.fade_out = 0;
        if q.contains("ramp") && len > 4 {
            let k = strength.clamp(0., 1.);
            c.curves.insert(
                "speed".into(),
                vec![
                    Key::auto(0, 1. - k * 0.4),
                    Key::auto(len / 2, 1. - k * 0.3),
                    Key::auto(len - 1, 1. + k * 1.5),
                ],
            );
        }
        if q.contains("moody") {
            c.look = "cool".into();
            c.intensity = 0.65;
            c.exposure = -0.35;
            c.contrast = 1.12
        }
        if let Some(prev) = layer.clips.last() {
            let duration = (len.min(prev.duration) / 3).min(8);
            if duration >= 2 {
                joins.push(Transition {
                    id: format!("join_{}", c.id),
                    left: prev.id.clone(),
                    right: c.id.clone(),
                    duration,
                    kind: if item["incoming"] == "static" {
                        "fade"
                    } else {
                        "whip"
                    }
                    .into(),
                })
            }
        }
        cursor += len;
        layer.clips.push(c);
    }
    let n = layer.clips.len();
    if n == 0 {
        return Err("No selected shot fits the beat interval. Try a shorter interval.".into());
    }
    if layer
        .clips
        .windows(2)
        .any(|v| v[0].start + v[0].duration != v[1].start || beat && !grid.contains(&v[1].start))
    {
        return Err("Assembly failed continuity check".into());
    }
    p.transitions.extend(joins);
    p.tracks.push(layer);
    let issues = lint(&p, &grid);
    for (_, why, id) in &issues {
        if why == "Peak above 0 dB" {
            for t in &mut p.tracks {
                if !t.locked && t.kind == "audio" {
                    for c in &mut t.clips {
                        if &c.id == id {
                            c.gain_db = c.gain_db.min(-1.)
                        }
                    }
                }
            }
        }
    }
    p.validate()?;
    let report = lint(&p, &grid);
    let note = if q.contains("chorus")
        && !p
            .markers
            .iter()
            .any(|m| m.label.to_lowercase().contains("chorus"))
    {
        " Used the strongest measured beat window as a chorus estimate."
    } else {
        ""
    };
    Ok(
        json!({"project":p,"summary":format!("{} shots on a new video track from {:.2}s, no internal gaps. {} sequence review flags.{}",n,start as f64*frame_ticks(p.fps)as f64/mortar_engine::TPS as f64,report.len(),note),"passes":2,"issues":report}),
    )
}

pub mod tracker;
