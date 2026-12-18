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
    clips(p)
        .find(|c| c.id == id)
        .unwrap()
        .beats
        .iter()
        .map(|b| b + clips(p).find(|c| c.id == id).unwrap().start)
        .collect()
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
    json!({"fps":p.fps,"aspect":p.aspect,"end":p.end(),"frame":frame,"selected":selected,"tracks":p.tracks.iter().map(|t|if t.kind=="audio"{"A"}else{"V"}).collect::<String>(),"bpmEstimate":bpm,"beats":closest,"peakRmsMilli":peaks,"cuts":cuts,"total":near.len(),"clips":near.into_iter().take(4).map(|c|json!([c.id,c.name.chars().take(18).collect::<String>(),c.start,c.duration])).collect::<Vec<_>>()})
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
                            * 10f64.powf(c.gain_db / 20.)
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
}
pub fn direct(
    p: Project,
    ids: &[String],
    recipe: &str,
    strength: f64,
    stride: usize,
    half: bool,
) -> Result<Value, String> {
    let mut session = Session::new(p)?;
    let mut beats = grid(&session.project, ids);
    if half {
        let extra = beats
            .windows(2)
            .map(|w| (w[0] + w[1]) / 2)
            .collect::<Vec<_>>();
        beats.extend(extra);
        beats.sort();
        beats.dedup()
    }
    let mut next = (*session.project).clone();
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
        if !matches!(recipe, "hype" | "anime" | "talk" | "cinema" | "sync") {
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
        for t in &mut next.tracks {
            if t.kind != "visual" || t.muted || t.locked || active && !explicit {
                continue;
            }
            let mut result = vec![];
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
                    let mut part = c.clone();
                    window(&mut part, w[0] - c.start, w[1] - end, next.fps)?;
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
                        part.link = None
                    }
                    if recipe != "sync" {
                        impact(
                            &mut part,
                            recipe,
                            strength.clamp(0., 2.),
                            if serial % 2 == 0 { 1. } else { -1. },
                        );
                        changed += 1
                    }
                    if let Some(left) = previous {
                        if matches!(recipe, "anime" | "hype" | "cinema") {
                            let kind = if recipe == "cinema" {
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
        if !active {
            return Err("Select unlocked video or image clips".into());
        }
        if count == 0 && changed == 0 {
            return Err("No beats inside the selected clips".into());
        }
        notes.push(format!(
            "{changed} motion passes. Source audio stays in place. Split visuals are unlinked."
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
            if label == "Peak above 0 dB" && passes < 4 {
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
        if !retry || passes >= 4 {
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
