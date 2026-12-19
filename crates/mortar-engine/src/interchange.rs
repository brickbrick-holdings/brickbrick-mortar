//! Caption text and OpenTimelineIO interchange. Imports never dereference external URLs.
use super::model::*;
use serde_json::{json, Value};
type R<T> = Result<T, String>;

fn parse_time(text: &str, fps: f64) -> R<i64> {
    let text = text.trim().replace(',', ".");
    let mut parts = text.split(':').rev();
    let s = parts
        .next()
        .and_then(|v| v.parse::<f64>().ok())
        .ok_or("Invalid cue seconds")?;
    let m = parts
        .next()
        .and_then(|v| v.parse::<u32>().ok())
        .ok_or("Invalid cue minutes")?;
    let h = parts
        .next()
        .unwrap_or("0")
        .parse::<u32>()
        .map_err(|_| "Invalid cue hour")?;
    if !(0.0..60.).contains(&s) || m > 59 || h > 24 || parts.next().is_some() {
        return Err("Invalid cue timestamp".into());
    }
    Ok(((s + m as f64 * 60. + h as f64 * 3600.) * fps).round() as i64)
}
fn stamp(frame: i64, fps: f64, vtt: bool) -> String {
    let ms = (1000. * frame as f64 / fps).round() as i64;
    format!(
        "{:02}:{:02}:{:02}{}{:03}",
        ms / 3600000,
        ms / 60000 % 60,
        ms / 1000 % 60,
        if vtt { '.' } else { ',' },
        ms % 1000
    )
}
pub fn captions(p: &Project, vtt: bool) -> R<String> {
    p.validate()?;
    let mut clips = p
        .tracks
        .iter()
        .filter(|t| !t.muted)
        .flat_map(|t| &t.clips)
        .filter(|c| c.caption && !c.disabled && c.text.is_some())
        .collect::<Vec<_>>();
    clips.sort_by_key(|c| c.start);
    let mut out = if vtt {
        "WEBVTT\n\n".to_owned()
    } else {
        String::new()
    };
    for (i, c) in clips.iter().enumerate() {
        if !vtt {
            out += &format!("{}\n", i + 1);
        }
        out += &format!(
            "{} --> {}\n{}\n\n",
            stamp(c.start, p.fps, vtt),
            stamp(c.start + c.duration, p.fps, vtt),
            c.text.as_deref().unwrap_or("")
        );
    }
    Ok(out)
}
fn base(fps: f64) -> R<Project> {
    serde_json::from_value(json!({"version":3,"schemaVersion":4,"fps":fps,"width":1920,"height":1080,"name":"Imported edit","aspect":"16:9","assets":[],"tracks":[],"markers":[],"transitions":[]})).map_err(|e|e.to_string())
}
fn lane(i: usize, kind: &str) -> Track {
    Track {
        mix: Mix::default(),
        id: format!("track{i}"),
        kind: kind.to_string(),
        muted: false,
        solo: false,
        locked: false,
        clips: vec![],
    }
}
fn item(i: usize, start: i64, duration: i64, name: &str) -> R<Clip> {
    serde_json::from_value(json!({"id":format!("item{i}"),"start":start,"duration":duration,"name":name,"sourceIn":0,"speed":1,"x":0.5,"y":0.5,"scale":1,"opacity":1,"fontSize":54,"color":"#ffffff","gainDb":0,"fadeIn":0,"fadeOut":0,"markers":[],"keys":[]})).map_err(|e|e.to_string())
}
fn finish(mut p: Project) -> R<Project> {
    for k in ["visual", "audio"] {
        if !p.tracks.iter().any(|t| t.kind == k) {
            p.tracks.push(lane(p.tracks.len(), k))
        }
    }
    p.validate()?;
    Ok(p)
}
pub fn read_captions(src: &str, fps: f64) -> R<Project> {
    if !(1.0..=240.).contains(&fps) {
        return Err("Invalid frame rate".into());
    }
    let mut p = base(fps)?;
    for (i, block) in src
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .split("\n\n")
        .enumerate()
    {
        let mut lines = block.lines();
        let Some(row) = lines.find(|l| l.contains("-->")) else {
            continue;
        };
        let (from, to) = row.split_once("-->").unwrap();
        let start = parse_time(from, fps)?;
        let end = parse_time(to.split_whitespace().next().unwrap_or(""), fps)?;
        let text = lines.collect::<Vec<_>>().join("\n");
        if text.trim().is_empty() || end <= start {
            return Err(format!("Empty or inverted caption {}", i + 1));
        }
        let mut c = item(i, start, end - start, "Caption")?;
        c.caption = true;
        c.text = Some(text);
        c.y = 0.88;
        let n = p
            .tracks
            .iter()
            .position(|t| t.clips.last().is_none_or(|v| v.start + v.duration <= start))
            .unwrap_or(p.tracks.len());
        if n >= 63 {
            return Err("Too many overlapping captions".into());
        }
        if n == p.tracks.len() {
            p.tracks.push(lane(n, "visual"))
        }
        p.tracks[n].clips.push(c);
    }
    if p.tracks.is_empty() {
        return Err("No caption cues found".into());
    }
    finish(p)
}
fn time(frame: f64, fps: f64) -> Value {
    json!({"OTIO_SCHEMA":"RationalTime.1","rate":fps,"value":frame})
}
fn range(start: f64, len: i64, fps: f64) -> Value {
    json!({"OTIO_SCHEMA":"TimeRange.1","start_time":time(start,fps),"duration":time(len as f64,fps)})
}
pub fn otio(p: &Project) -> R<Value> {
    p.validate()?;
    let mut tracks = vec![];
    for t in &p.tracks {
        let mut children = vec![];
        let mut previous = 0;
        for c in &t.clips {
            if c.start > previous {
                children.push(
                    json!({"OTIO_SCHEMA":"Gap.1","source_range":range(0.,c.start-previous,p.fps)}),
                )
            }
            let reference = if let Some(id) = &c.asset_id {
                let asset = p
                    .assets
                    .iter()
                    .find(|v| v.id == *id)
                    .ok_or("Missing source")?;
                json!({"OTIO_SCHEMA":"ExternalReference.1","target_url":asset.name,"metadata":{"mortar_asset":asset}})
            } else {
                json!({"OTIO_SCHEMA":"MissingReference.1"})
            };
            children.push(json!({"OTIO_SCHEMA":"Clip.2","name":c.name,"source_range":range(c.source_in*p.fps,c.duration,p.fps),"enabled":!c.disabled,"media_references":{"DEFAULT_MEDIA":reference},"active_media_reference_key":"DEFAULT_MEDIA","metadata":{"mortar_clip":c}}));
            previous = c.start + c.duration;
        }
        tracks.push(json!({"OTIO_SCHEMA":"Track.1","name":t.id,"kind":if t.kind=="audio"{"Audio"}else{"Video"},"enabled":!t.muted,"children":children,"metadata":{"mortar_mix":t.mix}}));
    }
    let mut metadata = serde_json::to_value(p).map_err(|e| e.to_string())?;
    metadata["tracks"] = json!([]);
    Ok(
        json!({"OTIO_SCHEMA":"Timeline.1","name":p.name,"metadata":{"mortar":metadata},"global_start_time":time(0.,p.fps),"tracks":{"OTIO_SCHEMA":"Stack.1","children":tracks}}),
    )
}
fn seconds(v: &Value) -> R<f64> {
    let rate = v["rate"].as_f64().ok_or("Missing rate")?;
    let n = v["value"].as_f64().ok_or("Missing time")? / rate;
    if rate <= 0. || !(0.0..=86400.).contains(&n) {
        return Err("Unsupported time".into());
    }
    Ok(n)
}
pub fn read_otio(v: &Value, default_rate: f64) -> R<Project> {
    if v["OTIO_SCHEMA"] != "Timeline.1" {
        return Err("Expected an OTIO timeline".into());
    }
    let tracks = v["tracks"]["children"].as_array().ok_or("No OTIO tracks")?;
    let fps = v["global_start_time"]["rate"]
        .as_f64()
        .unwrap_or(default_rate);
    if !(1.0..=240.).contains(&fps) {
        return Err("Invalid timeline rate".into());
    }
    let local = !v["metadata"]["mortar"].is_null();
    let mut p = if local {
        serde_json::from_value(v["metadata"]["mortar"].clone()).map_err(|e| e.to_string())?
    } else {
        base(fps)?
    };
    p.tracks.clear();
    p.fps = fps;
    if let Some(name) = v["name"].as_str().filter(|v| !v.trim().is_empty()) {
        p.name = name.to_owned();
    }
    let mut serial = 0;
    for (i, t) in tracks.iter().enumerate() {
        let mut track = lane(
            i,
            if t["kind"] == "Audio" {
                "audio"
            } else {
                "visual"
            },
        );
        if local {
            track.id = t["name"].as_str().unwrap_or(&track.id).to_owned();
            track.mix = serde_json::from_value(t["metadata"]["mortar_mix"].clone())
                .map_err(|e| e.to_string())?;
        }
        track.muted = t["enabled"] == false;
        let mut start = 0i64;
        for node in t["children"].as_array().ok_or("Expected a track")? {
            let r = &node["source_range"];
            let len = (seconds(&r["duration"])? * fps).round() as i64;
            if node["OTIO_SCHEMA"] == "Gap.1" {
                start += len;
                continue;
            }
            if !matches!(node["OTIO_SCHEMA"].as_str(), Some("Clip.1" | "Clip.2")) {
                return Err("Flatten unsupported OTIO items before importing".into());
            }
            serial += 1;
            let name = node["name"].as_str().unwrap_or("Untitled");
            let mut c = if !node["metadata"]["mortar_clip"].is_null() {
                serde_json::from_value(node["metadata"]["mortar_clip"].clone())
                    .map_err(|e| e.to_string())?
            } else {
                let mut c = item(serial, start, len, name)?;
                let key = node["active_media_reference_key"]
                    .as_str()
                    .unwrap_or("DEFAULT_MEDIA");
                let reference = if node["media_reference"].is_object() {
                    &node["media_reference"]
                } else {
                    &node["media_references"][key]
                };
                let path = reference["target_url"].as_str().unwrap_or(name);
                let id = format!("media{serial}");
                p.assets.push(Asset {
                    id: id.clone(),
                    name: path.to_owned(),
                    kind: if track.kind == "audio" {
                        "audio"
                    } else {
                        "video"
                    }
                    .into(),
                    width: 0,
                    height: 0,
                    has_audio: track.kind == "audio",
                    duration_sec: seconds(&r["start_time"])? + len as f64 / fps,
                    peaks: vec![],
                    rms: vec![],
                });
                c.asset_id = Some(id);
                c
            };
            c.name = name.to_owned();
            c.start = start;
            c.duration = len;
            c.source_in = seconds(&r["start_time"])?;
            c.disabled = node["enabled"] == false;
            track.clips.push(c);
            start += len;
        }
        p.tracks.push(track)
    }
    finish(p)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn captions_and_otio() {
        let s="1\n00:00:00,500 --> 00:00:01,500\nA line\nSecond line\n\n2\n00:00:01,000 --> 00:00:02,000\nTwo\n\n";
        let p = read_captions(s, 30.).unwrap();
        let vtt = captions(&p, true).unwrap();
        assert!(vtt.starts_with("WEBVTT"));
        let result = read_otio(&otio(&read_captions(&vtt, 30.).unwrap()).unwrap(), 24.).unwrap();
        assert_eq!(captions(&result, false).unwrap(), s);
        assert_eq!(result.tracks.len(), 3);
        assert!(read_captions("00:01.000 --> 00:00.000\ninvalid", 30.).is_err());
    }
}
