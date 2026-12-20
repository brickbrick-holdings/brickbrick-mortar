//! Compact timeline observations and locally compiled compound edits.
use super::*;
use mortar_engine::curves::Key;
use std::collections::BTreeMap;
pub fn report(p: &Project) -> Value {
    let mut issues = lint(p, &grid(p, &[]));
    let mut captions = clips(p)
        .filter(|c| !c.disabled && c.caption)
        .collect::<Vec<_>>();
    captions.sort_by_key(|c| c.start);
    for v in captions.windows(2) {
        let (a, b) = (v[0], v[1]);
        if a.start + a.duration > b.start && (a.y - b.y).abs() < 0.10 && (a.x - b.x).abs() < 0.4 {
            issues.push((b.start, "Caption overlap".into(), b.id.clone()))
        }
    }
    json!({"count":issues.len(),"first":issues.into_iter().take(12).collect::<Vec<_>>()})
}
pub fn diff(before: &Project, after: &Project) -> Value {
    let collect = |p: &Project| {
        p.tracks
            .iter()
            .flat_map(|t| {
                t.clips.iter().map(move |c| {
                    (
                        c.id.clone(),
                        (t.id.clone(), serde_json::to_value(c).unwrap()),
                    )
                })
            })
            .collect::<BTreeMap<_, _>>()
    };
    let a = collect(before);
    let b = collect(after);
    let mut changes = Vec::new();
    let mut total = 0;
    let mut record = |row: Value| {
        total += 1;
        if changes.len() < 8
            && row.to_string().len()
                + changes
                    .iter()
                    .map(|v: &Value| v.to_string().len())
                    .sum::<usize>()
                <= 490
        {
            changes.push(row)
        }
    };
    for (id, (t, v)) in &b {
        match a.get(id) {
            None => record(json!(["+", id, t, v["start"], v["duration"]])),
            Some((old, x)) if t != old || v != x => {
                let mut keys = v
                    .as_object()
                    .unwrap()
                    .keys()
                    .chain(x.as_object().unwrap().keys())
                    .filter(|k| v[k.as_str()] != x[k.as_str()])
                    .collect::<Vec<_>>();
                keys.sort();
                keys.dedup();
                record(json!([
                    "~",
                    id,
                    t,
                    v["start"],
                    v["duration"],
                    keys.into_iter().take(6).collect::<Vec<_>>()
                ]))
            }
            _ => {}
        }
    }
    for id in a.keys().filter(|id| !b.contains_key(*id)) {
        record(json!(["-", id]))
    }
    let bus = |p: &Project| {
        serde_json::to_value((
            &p.master,
            p.tracks
                .iter()
                .map(|t| (&t.id, &t.mix, t.muted, t.solo, t.locked))
                .collect::<Vec<_>>(),
        ))
        .unwrap()
    };
    if (
        before.aspect.as_str(),
        before.width,
        before.height,
        before.sequence_name.as_ref(),
    ) != (
        after.aspect.as_str(),
        after.width,
        after.height,
        after.sequence_name.as_ref(),
    ) {
        record(json!([
            "sequence",
            after.sequence_name,
            after.aspect,
            after.width,
            after.height
        ]))
    }
    if bus(before) != bus(after) {
        record(json!(["tracks"]))
    }
    if serde_json::to_value(&before.transitions).ok()
        != serde_json::to_value(&after.transitions).ok()
    {
        record(json!(["joins"]))
    }
    if serde_json::to_value(&before.markers).ok() != serde_json::to_value(&after.markers).ok() {
        record(json!(["markers"]))
    }
    json!({"count":total,"changes":changes,"omitted":total-changes.len()})
}
pub fn outline(p: &Project, selected: &str, frame: i64) -> Value {
    let mut data = brief(p, selected, frame);
    let mut shots = Vec::new();
    for c in clips(p).filter(|c| c.start <= frame && c.start + c.duration > frame && !c.disabled) {
        let Some(id) = &c.asset_id else { continue };
        let at = ((c.source_in + (frame - c.start) as f64 * c.speed / p.fps)
            * mortar_engine::TPS as f64) as i64;
        if let Some(shot) = p
            .shot_index
            .as_ref()
            .and_then(|idx| idx[id].as_array())
            .and_then(|v| {
                v.iter().find(|v| {
                    v["start"].as_i64().is_some_and(|s| s <= at)
                        && v["end"].as_i64().is_some_and(|s| s > at)
                })
            })
        {
            let tag = |key: &str| {
                shot[key]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(22)
                    .collect::<String>()
            };
            shots.push(json!([
                tag("subject"),
                tag("action"),
                tag("framing"),
                tag("speaker"),
                shot["energy"].as_f64().map(|e| (e * 100.) as i64)
            ]));
            if shots.len() == 3 {
                break;
            }
        }
    }
    if !shots.is_empty() {
        data["shots"] = json!(shots)
    }
    if data["style"].to_string().len() > 180 {
        data["style"] = Value::Null
    }
    data
}
pub(crate) fn duck(p: &mut Project, ids: &[String]) -> Result<usize, String> {
    let id = song(p, ids).ok_or("Add a music clip first")?;
    let music = clips(p).find(|c| c.id == id).unwrap();
    let mut regions = vec![];
    let hop = (p.fps * 0.08).round().max(1.) as i64;
    for c in p
        .tracks
        .iter()
        .filter(|t| t.kind == "audio" && !t.muted)
        .flat_map(|t| &t.clips)
        .filter(|c| c.id != id && !c.disabled)
    {
        for i in (0..c.duration).step_by(hop as usize) {
            if energy(p, c, i, false).unwrap_or_default() < 0.012 {
                continue;
            }
            let k = c.start + i - music.start;
            if k >= 0 && k < music.duration {
                regions.push(k)
            }
        }
    }
    if regions.is_empty() {
        return Err(
            "No overlapping dialogue energy found. Place dialogue and music on separate tracks."
                .into(),
        );
    }
    regions.sort_unstable();
    let attack = (p.fps * 0.12).ceil() as i64;
    let release = (p.fps * 0.35).ceil() as i64;
    let mut spans: Vec<(i64, i64)> = vec![];
    for k in regions {
        if let Some(last) = spans.last_mut().filter(|v| k - v.1 <= attack + release) {
            last.1 = k + hop
        } else {
            spans.push((k, k + hop))
        }
    }
    let c = p
        .tracks
        .iter_mut()
        .filter(|t| !t.locked)
        .flat_map(|t| &mut t.clips)
        .find(|c| c.id == id)
        .ok_or("Unlock the music track first")?;
    if !c.keys.is_empty() {
        return Err(
            "Music already has automation. Preserve it or clear its keys before ducking.".into(),
        );
    }
    let mut points = BTreeMap::new();
    for &(a, b) in &spans {
        if a > 0 {
            points.insert((a - attack).max(0), 0.);
        }
        points.insert(a, -10.);
        points.insert(b.min(c.duration - 1), -10.);
        if b < c.duration - 1 {
            points.insert((b + release).min(c.duration - 1), 0.);
        }
    }
    c.keys = points
        .into_iter()
        .map(|(frame, db)| Point { frame, db })
        .collect();
    Ok(spans.len())
}
pub fn compound(
    p: Project,
    ids: &[String],
    prompt: &str,
    strength: f64,
    stride: usize,
) -> Result<Value, String> {
    let q = prompt.to_lowercase();
    let mut session = Session::new(p)?;
    let base = session.project.clone();
    let mut notes = vec![];
    let mut draft = base.clone();
    let tight = q.contains("pacing") || q.contains("tighten");
    let match_cut = q.contains("match") || q.contains("b-roll") || q.contains("b roll");
    if match_cut {
        let result = assemble((*draft).clone(), ids, prompt, strength, stride)?;
        notes.push(result["summary"].as_str().unwrap_or_default().to_owned());
        draft = std::sync::Arc::new(
            serde_json::from_value(result["project"].clone()).map_err(|e| e.to_string())?,
        );
    }
    let next = std::sync::Arc::make_mut(&mut draft);
    let fps = next.fps;
    let eligible =
        |c: &Clip| c.asset_id.is_some() && !c.disabled && (ids.is_empty() || ids.contains(&c.id));
    if tight {
        let seconds = q
            .split_once("first ")
            .and_then(|v| v.1.split_whitespace().next()?.parse::<u32>().ok())
            .unwrap_or(30)
            .clamp(1, 3600);
        let stop = (seconds as f64 * fps).round() as i64;
        let mut changes = 0;
        for t in next
            .tracks
            .iter_mut()
            .filter(|t| t.kind == "visual" && !t.locked && !t.muted)
        {
            for c in &mut t.clips {
                if !eligible(c)
                    || c.link.is_some()
                    || c.start >= stop
                    || c.duration < fps as i64
                    || c.curves.contains_key("speed")
                    || c.reverse
                {
                    continue;
                }
                let n = (stop - c.start).min(c.duration);
                if n < 6 {
                    continue;
                }
                // Redistribute source time with a matched acceleration and recovery.
                let s = c.speed;
                let bump = s * strength.clamp(0.1, 1.) * 0.24;
                if s + bump > 16. || s - bump < 0.05 {
                    continue;
                }
                let keys = [
                    (0, s),
                    (n / 4, s + bump),
                    (n / 2, s),
                    (n - n / 4, s - bump),
                    (n - 1, s),
                ]
                .map(|(frame, value)| Key {
                    frame,
                    value,
                    mode: "Linear".into(),
                    incoming: None,
                    outgoing: None,
                });
                c.curves.insert("speed".into(), keys.to_vec());
                changes += 1;
            }
        }
        notes.push(format!(
            "Pacing ramps on {changes} unlinked shots in the first {seconds}s"
        ));
    }
    if q.contains("zoom") || q.contains("punch") {
        let c = next
            .tracks
            .iter_mut()
            .filter(|t| t.kind == "visual" && !t.muted && !t.locked)
            .flat_map(|t| &mut t.clips)
            .filter(|c| eligible(c) && c.duration >= 3)
            .min_by_key(|c| c.start)
            .ok_or("Select an unlocked video hook")?;
        if c.curves.get("scale").is_some_and(|v| !v.is_empty()) {
            return Err("Hook already has scale keys. Select a different shot.".into());
        }
        let to = (c.scale * (1. + 0.12 * strength.clamp(0.1, 1.))).min(10.);
        c.curves.insert(
            "scale".into(),
            vec![
                Key::auto(0, c.scale),
                Key::auto(((fps * 0.8).round().max(1.) as i64).min(c.duration - 1), to),
            ],
        );
        notes.push(format!("Hook zoom to {:.0}%", to * 100.))
    }
    if q.contains("duck") {
        notes.push(format!(
            "Ducked music under {} active regions",
            duck(next, ids)?
        ))
    }
    if notes.is_empty() {
        return Err("Name a pacing, zoom, ducking or match-cut operation".into());
    }
    let beats = grid(next, ids);
    let mut passes = 1;
    for _ in 0..2 {
        let mut changed = false;
        for (_, label, id) in lint(next, &beats) {
            if label != "Peak above 0 dB" {
                continue;
            }
            if let Some(c) = next
                .tracks
                .iter_mut()
                .filter(|t| !t.locked)
                .flat_map(|t| &mut t.clips)
                .find(|c| c.id == id)
            {
                c.gain_db = (c.gain_db - 6.).max(-60.);
                changed = true;
            }
        }
        if !changed {
            break;
        }
        passes += 1
    }
    let result = session.execute("timeline.replace", json!({"project":next}))?;
    let changes = diff(&base, &result);
    if changes["count"] == 0 {
        return Err("No eligible clips changed. Check selection and locks.".into());
    }
    let review = report(&result);
    notes.push(format!(
        "{} review flags after {passes} passes",
        review["count"]
    ));
    Ok(
        json!({"project":result,"summary":notes.join(". "),"diff":changes,"passes":passes,"review":review}),
    )
}
