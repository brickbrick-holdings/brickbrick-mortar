//! Typed draft operations. Callers stage a batch and validate before publishing it.
use crate::{curves::Key, model::*, window};
use serde_json::{json, Value};
type R<T> = Result<T, String>;
pub fn text<'a>(a: &'a Value, k: &str) -> R<&'a str> {
    a[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Expected {k}"))
}
fn num(a: &Value, k: &str) -> R<i64> {
    a[k].as_i64()
        .filter(|v| v.unsigned_abs() <= 648000)
        .ok_or_else(|| format!("Expected {k} in frames (max 648000)"))
}
fn ids(a: &Value) -> R<Vec<String>> {
    let v: Vec<String> = parse(a["ids"].clone())?;
    if v.is_empty() || v.iter().collect::<std::collections::HashSet<_>>().len() != v.len() {
        return Err("Choose distinct clips".into());
    }
    Ok(v)
}
fn parse<T: serde::de::DeserializeOwned>(v: Value) -> R<T> {
    serde_json::from_value(v).map_err(|e| e.to_string())
}
fn copy(to: &mut Value, from: &Value, fields: &str) -> R<()> {
    let mut n = 0;
    for k in fields.split_whitespace() {
        if let Some(v) = from.get(k) {
            to[k] = v.clone();
            n += 1
        }
    }
    if n == 0 {
        return Err(format!("Expected one of {fields}"));
    }
    Ok(())
}
pub fn unique(p: &Project, stem: &str) -> String {
    let mut taken = std::collections::HashSet::new();
    for t in &p.tracks {
        taken.insert(t.id.as_str());
        for c in &t.clips {
            taken.insert(&c.id);
            if let Some(link) = &c.link {
                taken.insert(link);
            }
            taken.extend(c.markers.iter().map(|m| m.id.as_str()));
        }
    }
    taken.extend(p.assets.iter().map(|a| a.id.as_str()));
    taken.extend(p.transitions.iter().map(|t| t.id.as_str()));
    taken.extend(p.markers.iter().map(|m| m.id.as_str()));
    for n in 1.. {
        let s = format!("{stem}_{n}");
        if !taken.contains(s.as_str()) {
            return s;
        }
    }
    unreachable!()
}
fn track(p: &Project, id: &str) -> R<usize> {
    p.tracks
        .iter()
        .position(|t| t.id == id && !t.locked)
        .ok_or_else(|| format!("Unknown or locked track {id}"))
}
fn locate(p: &Project, id: &str) -> R<(usize, usize)> {
    p.tracks
        .iter()
        .enumerate()
        .filter(|(_, t)| !t.locked)
        .find_map(|(i, t)| t.clips.iter().position(|c| c.id == id).map(|j| (i, j)))
        .ok_or_else(|| format!("Unknown clip or locked track: {id}"))
}
fn make_clip(a: &Value, id: &str) -> R<Clip> {
    let mut clip = json!({"id":id,"name":"Insert","start":0,"duration":1,"sourceIn":0,"speed":1,"x":0.5,"y":0.5,"scale":1,"opacity":1,"fadeIn":0,"fadeOut":0,"fontSize":56,"color":"#ffffff","gainDb":0,"keys":[],"markers":[]});
    copy(
        &mut clip,
        a,
        "name start duration sourceIn assetId speed text adjustment caption",
    )?;
    parse(clip)
}
fn matte(c: &mut Clip) -> &mut Matte {
    c.matte.get_or_insert(Matte {
        shape: 0,
        invert: false,
        feather: 0.,
        blend: 0,
        x: 0.5,
        y: 0.5,
        width: 0.7,
        height: 0.7,
        left: 0.,
        right: 0.,
        top: 0.,
        bottom: 0.,
    })
}
fn mask(c: &mut Clip, a: &Value) -> R<()> {
    let mut m = json!(matte(c));
    if let Some(shape) = a["shape"].as_str() {
        c.pen = None;
        m["shape"] = json!(match shape {
            "none" => 0,
            "rectangle" | "rect" => 1,
            "ellipse" => 2,
            "rounded" => {
                let r = a["radius"].as_f64().unwrap_or(0.1);
                if !(0.0..=0.5).contains(&r) {
                    return Err("Use radius 0 to 0.5".into());
                }
                let h = r * 0.55228475;
                let b = 1. - r;
                c.pen = Some(PenPath {
                    points: vec![
                        [r, 0., h, 0.],
                        [b, 0., h, 0.],
                        [1., r, 0., h],
                        [1., b, 0., h],
                        [b, 1., -h, 0.],
                        [r, 1., -h, 0.],
                        [0., b, 0., -h],
                        [0., r, 0., -h],
                    ],
                    invert: a["invert"].as_bool().unwrap_or(false),
                    feather: a["feather"].as_f64().unwrap_or(0.) as f32,
                    expansion: 0.,
                });
                0
            }
            _ => return Err("Choose rectangle, ellipse, rounded or none".into()),
        });
    } else if let Some(pen) = a.get("pen") {
        c.pen = parse(pen.clone())?;
        m["shape"] = json!(0)
    } else if let Some(shape) = a.get("shape") {
        m["shape"] = shape.clone()
    } else if !["x", "y", "width", "height", "invert", "feather"]
        .iter()
        .any(|&k| a.get(k).is_some())
    {
        return Err("Supply a mask shape or controls".into());
    }
    for k in ["x", "y", "width", "height", "invert", "feather"] {
        if let Some(v) = a.get(k) {
            m[k] = v.clone()
        }
    }
    c.matte = Some(parse(m)?);
    Ok(())
}
fn effect(c: &mut Clip, a: &Value) -> R<()> {
    let list = a["effects"].as_array().ok_or("Expected effects array")?;
    if a["append"] != true {
        c.effects.clear()
    }
    for v in list {
        let k = if v.is_string() { v } else { &v["kind"] };
        if k == "gaussianBlur" {
            c.blur = v["radius"].as_f64().unwrap_or(6.);
            continue;
        }
        let kind = if let Some(name) = k.as_str() {
            [
                "",
                "chromaKey",
                "vignette",
                "filmGrain",
                "chromaticAberration",
                "dropShadow",
                "motionBlur",
                "radialBlur",
                "sharpen",
                "bloom",
                "halation",
                "",
                "mosaic",
            ]
            .iter()
            .position(|x| *x == name)
            .ok_or_else(|| format!("Unknown effect {name}"))?
        } else {
            k.as_u64().ok_or("Expected effect kind")? as usize
        };
        let mut fx = json!({"kind":kind,"enabled":true,"amount":0.4,"radius":6,"color":if kind==1{[0,1,0]}else{[0,0,0]},"smooth":0.14,"spill":0.5,"choke":0});
        for k in [
            "amount", "radius", "color", "smooth", "spill", "choke", "enabled",
        ] {
            if let Some(x) = v.get(k) {
                fx[k] = x.clone()
            }
        }
        c.effects.retain(|e| e.kind as usize != kind);
        c.effects.push(parse(fx)?);
    }
    Ok(())
}
fn set(c: &mut Clip, op: &str, a: &Value) -> R<()> {
    let mut v = json!(c);
    let fields = match op {
        "set_color" => {
            "temperature contrast exposure saturation wheels colorCurves look lookName intensity"
        }
        "set_fades" => "fadeIn fadeOut fadeBlack fadeCurve",
        "set_transform" => {
            if let Some(b) = a.get("blendMode") {
                let blend = if let Some(s) = b.as_str() {
                    [
                        "normal",
                        "multiply",
                        "screen",
                        "overlay",
                        "softlight",
                        "hardlight",
                        "add",
                        "darken",
                        "lighten",
                        "difference",
                        "exclusion",
                        "color",
                    ]
                    .iter()
                    .position(|x| *x == s.to_lowercase().replace(' ', ""))
                    .ok_or("Unknown blend mode")? as u8
                } else {
                    parse(b.clone())?
                };
                matte(c).blend = blend;
            }
            if let Some(r) = a.get("rotation") {
                let degrees = r
                    .as_f64()
                    .filter(|n| n.abs() <= 36000.)
                    .ok_or("Invalid rotation")?;
                c.curves
                    .insert("rotation".into(), vec![Key::auto(0, degrees)]);
            }
            v = json!(c);
            if a.get("rotation").or(a.get("blendMode")).is_some()
                && !["x", "y", "scale", "opacity", "motion"]
                    .iter()
                    .any(|&k| a.get(k).is_some())
            {
                return Ok(());
            }
            "x y scale opacity motion"
        }
        "set_text" if a.get("preset").is_some() => {
            if c.text.is_none() {
                return Err("Choose a text or caption clip".into());
            }
            let presets = [
                ("Editorial Serif", "newsreader", 72.0, "#fff6de", 0.79, 0.5),
                (
                    "Documentary Lower Third",
                    "dmsans",
                    52.0,
                    "#ffffff",
                    0.85,
                    0.28,
                ),
                ("Bold Pop", "anton", 96.0, "#ffe863", 0.72, 0.5),
                ("Minimal Clean", "inter", 54.0, "#ffffff", 0.81, 0.5),
                ("Cinema Subtitle", "crimsontext", 58.0, "#fffcf0", 0.88, 0.5),
                ("Kinetic Split", "bebasneue", 110.0, "#f2fc9e", 0.68, 0.43),
                (
                    "Monospace Tech",
                    "jetbrainsmono",
                    54.0,
                    "#bbffdc",
                    0.77,
                    0.5,
                ),
                (
                    "High-Contrast Box",
                    "archivoblack",
                    70.0,
                    "#ffffff",
                    0.8,
                    0.5,
                ),
            ];
            let style = text(a, "preset")?;
            let i = presets
                .iter()
                .position(|s| s.0.eq_ignore_ascii_case(style))
                .ok_or("Unknown kinetic caption style")?;
            let (_, font, size, color, y, x) = presets[i];
            let label = a["text"].as_str().or(c.text.as_deref()).unwrap_or("");
            c.text = Some(if i == 2 || i == 5 {
                label.to_uppercase()
            } else {
                label.to_string()
            });
            c.font_id = format!("builtin-{font}");
            c.font_size = size;
            c.color = color.into();
            c.y = y;
            c.x = x;
            c.caption = true;
            c.title_style = TitleStyle {
                shadow: 0.55,
                stroke: if i == 2 { 3. } else { 1. },
                outline: Some("#131313".into()),
                ..Default::default()
            };
            if i >= 6 {
                c.title_style.background = Some("#101113".into());
                c.title_style.alpha = 0.94;
                c.title_style.padding = 10.;
                c.title_style.radius = 4.;
            }
            if c.duration > 1 {
                let mut start = Key::auto(0, if i == 2 { 0.68 } else { 0.87 });
                start.mode = "Ease Out".into();
                let mut peak = Key::auto(
                    3.min(c.duration - 1),
                    if c.duration > 4 { 1.08 } else { 1. },
                );
                peak.mode = "Ease In".into();
                let mut keys = vec![start, peak];
                if c.duration > 4 {
                    let mut end = Key::auto(6.min(c.duration - 1), 1.);
                    end.mode = "Linear".into();
                    keys.push(end);
                }
                c.curves.insert("scale".into(), keys);
            }
            return Ok(());
        }
        "set_text" => "text fontSize fontId color titleStyle caption name",
        "set_audio" => {
            if let Some(g) = a.get("gainKeys") {
                v["keys"] = g.clone()
            }
            if let Some(i) = a.get("voiceIsolation") {
                v["isolation"] = i.clone()
            }
            if (a.get("gainKeys").or(a.get("voiceIsolation")).is_some())
                && !["keys", "gainDb", "fill", "pan", "isolation"]
                    .iter()
                    .any(|&k| a.get(k).is_some())
            {
                *c = parse(v)?;
                return Ok(());
            }
            "gainDb pan fill keys isolation"
        }
        "set_speed" => {
            if let Some(keys) = a.get("ramp") {
                v["curves"]["speed"] = keys.clone();
                if !["reverse", "speed", "maintainPitch", "interpolation"]
                    .iter()
                    .any(|&k| a.get(k).is_some())
                {
                    *c = parse(v)?;
                    return Ok(());
                }
            }
            "speed reverse maintainPitch interpolation"
        }
        "set_curve_keys" => {
            let axis = text(a, "channel")?.to_string();
            let mut keys = a["keys"].clone();
            for k in keys.as_array_mut().ok_or("Expected keys array")? {
                if !k.is_object() {
                    return Err("Expected key object".into());
                }
                if k.get("mode").is_none() {
                    k["mode"] = json!("Auto Bezier")
                }
            }
            c.curves.insert(axis, parse(keys)?);
            return Ok(());
        }
        "set_mask" => return mask(c, a),
        "set_crop" => {
            let mut m = json!(matte(c));
            copy(&mut m, a, "left top right bottom")?;
            c.matte = Some(parse(m)?);
            return Ok(());
        }
        "set_effects" => return effect(c, a),
        "set_modulator" => {
            let mut m = json!({"threshold":0.2,"amount":12,"attack":40,"decay":220});
            copy(
                &mut m,
                a,
                "source target audio threshold amount attack decay bass bassStart",
            )?;
            if m["source"] == "subBass" {
                m["source"] = json!("sub")
            }
            let m: Modulator = parse(m)?;
            c.modulators.retain(|v| v.target != m.target);
            if a["remove"] != true {
                c.modulators.push(m)
            }
            return Ok(());
        }
        _ => return Err(format!("Unsupported edit {op}")),
    };
    copy(&mut v, a, fields)?;
    *c = parse(v)?;
    Ok(())
}

fn sequence(p: &mut Project, a: &Value) -> R<()> {
    let i = a["index"].as_u64().ok_or("Expected sequence index")? as usize;
    let active = json!({"name":p.sequence_name.as_deref().unwrap_or("Sequence 1"),"tracks":p.tracks,"markers":p.markers,"transitions":p.transitions,"width":p.width,"height":p.height,"aspect":p.aspect,"master":p.master});
    let item = p
        .sequences
        .as_mut()
        .and_then(Value::as_array_mut)
        .and_then(|l| l.get_mut(i))
        .ok_or("Sequence missing")?;
    let next = std::mem::replace(item, active);
    let mut v = json!(p);
    copy(
        &mut v,
        &next,
        "tracks markers transitions width height aspect master",
    )?;
    v["sequenceName"] = next["name"].clone();
    *p = parse(v)?;
    Ok(())
}
fn group(p: &mut Project, a: &Value, id: &str) -> R<()> {
    let selected = ids(a)?;
    let indices = selected
        .iter()
        .map(|s| locate(p, s))
        .collect::<R<Vec<_>>>()?;
    let dst = if let Some(t) = a["trackId"].as_str() {
        track(p, t)?
    } else {
        indices
            .iter()
            .find_map(|&(i, _)| (p.tracks[i].kind == "visual").then_some(i))
            .ok_or("Specify a visual track")?
    };
    let clips = indices
        .into_iter()
        .map(|(i, j)| &p.tracks[i].clips[j])
        .collect::<Vec<_>>();
    let start = clips.iter().map(|c| c.start).min().unwrap();
    let end = clips.iter().map(|c| c.start + c.duration).max().unwrap();
    let mut tracks = vec![];
    for t in &mut p.tracks {
        let mut nested = Track {
            clips: vec![],
            mix: t.mix.clone(),
            id: t.id.clone(),
            kind: t.kind.clone(),
            locked: false,
            solo: t.solo,
            muted: t.muted,
        };
        t.clips.retain(|c| {
            if selected.contains(&c.id) {
                let mut c = c.clone();
                c.start -= start;
                nested.clips.push(c);
                false
            } else {
                true
            }
        });
        if !nested.clips.is_empty() {
            tracks.push(nested)
        }
    }
    let mut transitions = vec![];
    p.transitions.retain(|t| {
        let l = selected.contains(&t.left);
        let r = selected.contains(&t.right);
        if l && r {
            transitions.push(t.clone())
        }
        !l && !r
    });
    let mut clip = make_clip(
        &json!({"start":start,"duration":end-start,"name":a["name"].as_str().unwrap_or("Compound")}),
        id,
    )?;
    clip.compound = Some(Box::new(Compound {
        tracks,
        transitions,
        markers: vec![],
    }));
    p.tracks[dst].clips.push(clip);
    Ok(())
}
pub fn stage(p: &mut Project, a: &Value) -> R<()> {
    let op = text(a, "op")?;
    let id = a["id"].as_str().unwrap_or("");
    let new_id = |stem: &str| {
        a["newId"]
            .as_str()
            .map(String::from)
            .unwrap_or_else(|| unique(p, stem))
    };
    match op {
        "switch_sequence" => sequence(p, a)?,
        "set_aspect" => {
            p.aspect = text(a, "aspect")?.into();
            if p.aspect == "custom" {
                p.width = parse(a["width"].clone())?;
                p.height = parse(a["height"].clone())?
            }
        }
        "add_track" => {
            let kind = text(a, "kind")?;
            let name = a["trackId"]
                .as_str()
                .or(a["id"].as_str())
                .map(String::from)
                .unwrap_or_else(|| new_id("track"));
            p.tracks.push(Track {
                mix: Mix::default(),
                kind: kind.into(),
                id: name,
                muted: false,
                locked: false,
                solo: false,
                clips: vec![],
            })
        }
        "update_track" => {
            let key = a["trackId"].as_str().unwrap_or(id);
            let t = p
                .tracks
                .iter_mut()
                .find(|t| t.id == key)
                .ok_or("Track not found")?;
            if t.locked && a["locked"] != false && a["lock"] != false {
                return Err("Unlock this track first".into());
            }
            let mut count = 0;
            macro_rules! update {
                ($field:expr,$key:literal) => {
                    if let Some(n) = a.get($key) {
                        $field = parse(n.clone())?;
                        count += 1
                    }
                };
            }
            update!(t.muted, "mute");
            update!(t.muted, "muted");
            update!(t.locked, "locked");
            update!(t.locked, "lock");
            update!(t.solo, "solo");
            update!(t.mix.db, "gainDb");
            update!(t.mix.pan, "pan");
            update!(t.mix.isolation, "voiceIsolation");
            update!(t.mix.eq, "eq");
            update!(t.mix.compressor, "compressor");
            if count == 0 {
                return Err("Specify track controls".into());
            }
        }
        "create_compound" => {
            let name = new_id("nest");
            group(p, a, &name)?
        }
        "insert_clip" => {
            let dst = track(p, text(a, "trackId")?)?;
            let key = if id.is_empty() {
                new_id("clip")
            } else {
                id.into()
            };
            let mut v = a.clone();
            if let Some(asset) = p.assets.iter().find(|asset| v["assetId"] == asset.id) {
                if v["name"].is_null() {
                    v["name"] = json!(asset.name)
                }
                if v["duration"].is_null() {
                    v["duration"] = json!(if asset.kind == "image" {
                        (3. * p.fps) as i64
                    } else {
                        ((asset.duration_sec - v["sourceIn"].as_f64().unwrap_or(0.)) * p.fps)
                            .floor() as i64
                    })
                }
            }
            let c = make_clip(&v, &key)?;
            p.tracks[dst].clips.push(c)
        }
        "set_marker" => {
            let key = new_id("marker");
            let mut marker = Marker {
                id: key,
                label: a["label"].as_str().unwrap_or("Marker").into(),
                frame: num(a, "frame")?,
                color: text(a, "color")?.into(),
            };
            if id.is_empty() {
                p.markers.push(marker)
            } else {
                let (i, j) = locate(p, id)?;
                let c = &mut p.tracks[i].clips[j];
                if a["absolute"] == true {
                    marker.frame -= c.start
                }
                c.markers.push(marker)
            }
        }
        "set_transition" | "remove_transition" => {
            let left = a["left"].as_str().unwrap_or(id);
            let (i, _) = locate(p, left)?;
            let key = new_id("transition");
            let count = p.transitions.len();
            p.transitions.retain(|t| t.left != left);
            if op == "set_transition" {
                let right = text(a, "right")?;
                if locate(p, right)?.0 != i {
                    return Err("Transitions must be on one track".into());
                }
                p.transitions.push(Transition {
                    id: key,
                    left: left.into(),
                    right: right.into(),
                    duration: num(a, "duration")?,
                    kind: text(a, "kind")?.into(),
                })
            } else if count == p.transitions.len() {
                return Err("No transition at this seam".into());
            }
        }
        "link_clips" | "unlink_clips" => {
            let link = if op == "link_clips" {
                Some(new_id("linked"))
            } else {
                None
            };
            let items = ids(a)?;
            if link.is_some() && items.len() < 2 {
                return Err("Link at least two clips".into());
            }
            for key in items {
                let (i, j) = locate(p, &key)?;
                p.tracks[i].clips[j].link = link.clone()
            }
        }
        "fit_clips" => {
            let items = ids(a)?;
            let (t, j) = locate(p, &items[0])?;
            let start = if a.get("start").is_some() {
                num(a, "start")?
            } else {
                p.tracks[t].clips[j].start
            };
            let len = num(a, "end")? - start;
            if len <= 0 || len % items.len() as i64 != 0 {
                return Err("Range must divide into equal whole frames".into());
            }
            let d = len / items.len() as i64;
            for (k, id) in items.iter().enumerate() {
                let (i, j) = locate(p, id)?;
                if i != t {
                    return Err("Fit clips on one track".into());
                }
                let c = &mut p.tracks[i].clips[j];
                let delta = d - c.duration;
                window(c, 0, delta, p.fps)?;
                c.start = start + d * k as i64
            }
        }
        "trim_clip" if a["mode"].as_str().is_some_and(|m| m != "normal") => {
            let mut session = crate::Session::new(p.clone())?;
            let mode = text(a, "mode")?;
            let mut body = json!({"id":id,"delta":num(a,"delta")?});
            if let Some(edge) = a.get("edge") {
                body["edge"] = edge.clone()
            }
            *p = (*session.execute(&format!("trim.{mode}"), body)?).clone()
        }
        _ => {
            let (i, j) = locate(p, id)?;
            let dst = if let Some(t) = a["trackId"].as_str() {
                track(p, t)?
            } else {
                i
            };
            let key = new_id("clip");
            match op {
                "trim_clip" => {
                    let c = &mut p.tracks[i].clips[j];
                    let d = num(a, "delta")?;
                    let (l, r) = if a["edge"] == "in" { (d, 0) } else { (0, d) };
                    window(c, l, r, p.fps)?
                }
                "split_clip" => {
                    let c = &mut p.tracks[i].clips[j];
                    let span = num(a, "frame")? - c.start;
                    if span <= 0 || span >= c.duration {
                        return Err("Split inside clip bounds".into());
                    }
                    let mut next = c.clone();
                    next.id = key.clone();
                    next.link = None;
                    let right = span - c.duration;
                    window(c, 0, right, p.fps)?;
                    window(&mut next, span, 0, p.fps)?;
                    for t in &mut p.transitions {
                        if t.left == id {
                            t.left = key.clone()
                        }
                    }
                    p.tracks[i].clips.push(next)
                }
                "delete_clip" => {
                    p.tracks[i].clips.remove(j);
                    p.transitions.retain(|t| t.left != id && t.right != id)
                }
                "duplicate_clip" | "move_clip" => {
                    let mut c = if op == "move_clip" {
                        p.tracks[i].clips.remove(j)
                    } else {
                        let mut c = p.tracks[i].clips[j].clone();
                        c.id = key;
                        c.link = None;
                        for (k, m) in c.markers.iter_mut().enumerate() {
                            m.id = format!("{}_m{k}", c.id)
                        }
                        c
                    };
                    if a.get("start").is_some() {
                        c.start = num(a, "start")?
                    } else if i == dst && op == "duplicate_clip" {
                        c.start += c.duration
                    }
                    p.tracks[dst].clips.push(c)
                }
                _ => {
                    if op == "set_modulator"
                        && a["remove"] != true
                        && !p.tracks.iter().any(|t| {
                            t.kind == "audio" && t.clips.iter().any(|c| a["audio"] == c.id)
                        })
                    {
                        return Err("Choose an audio clip id".into());
                    }
                    set(&mut p.tracks[i].clips[j], op, a)?
                }
            }
        }
    }
    Ok(())
}
