pub mod commands;
pub mod curves;
pub mod interchange;
pub mod mixer;
pub mod model;
use model::*;
use serde_json::{json, Value};
use std::sync::Arc;
pub const TPS: i64 = 254_016_000_000;
pub fn frame_ticks(fps: f64) -> i64 {
    for n in [24000, 30000, 60000, 120000] {
        if (fps - n as f64 / 1001.).abs() < 0.0002 {
            return TPS * 1001 / n;
        }
    }
    (TPS as f64 / fps).round() as i64
}
pub fn shift(frames: i64, fps: f64, speed: f64) -> i64 {
    (frames as i128 * frame_ticks(fps) as i128 * (speed * 1e9).round() as i128 / 1_000_000_000)
        as i64
}
pub fn seconds(ticks: i64) -> f64 {
    ticks as f64 / TPS as f64
}
pub fn offset(s: f64, delta: i64) -> f64 {
    seconds(
        ((s * TPS as f64).round() as i64)
            .saturating_add(delta)
            .max(0),
    )
}
pub fn registry() -> Value {
    let mut list = vec![
        json!({"name":"timeline.replace","description":"Validate and commit a complete project snapshot","inputSchema":{"type":"object","required":["project"],"properties":{"project":{"type":"object"}}}}),
    ];
    for name in ["history.undo", "history.redo"] {
        list.push(json!({"name":name,"inputSchema":{"type":"object","properties":{},"additionalProperties":false}}))
    }
    for name in [
        "trim.ripple",
        "trim.roll",
        "trim.slip",
        "trim.slide",
        "trim.stretch",
    ] {
        list.push(json!({"name":name,"description":"Signed frame delta. Edge defaults to out. Linked clips move together.","inputSchema":{"type":"object","required":["id","delta"],"properties":{"id":{"type":"string"},"edge":{"enum":["in","out"]},"delta":{"type":"integer","minimum":-648000,"maximum":648000}},"additionalProperties":false}}))
    }
    Value::Array(list)
}
#[derive(Clone)]
pub struct Session {
    pub project: Arc<Project>,
    past: Vec<Arc<Project>>,
    future: Vec<Arc<Project>>,
}
impl Session {
    pub fn new(p: Project) -> Result<Self, String> {
        p.validate()?;
        Ok(Self {
            project: Arc::new(p),
            past: vec![],
            future: vec![],
        })
    }
    pub fn enabled(&self, id: &str, args: &Value) -> bool {
        match id {
            "history.undo" => !self.past.is_empty(),
            "history.redo" => !self.future.is_empty(),
            "timeline.replace" => args["project"].is_object(),
            _ => {
                registry()
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|r| r["name"] == id)
                    && self
                        .project
                        .tracks
                        .iter()
                        .any(|t| !t.locked && t.clips.iter().any(|c| args["id"] == c.id))
            }
        }
    }
    pub fn execute(&mut self, id: &str, args: Value) -> Result<Arc<Project>, String> {
        if !self.enabled(id, &args) {
            return Err("Command unavailable. Check selection and track locks.".into());
        }
        match id {
            "history.undo" => {
                self.future.push(self.project.clone());
                self.project = self.past.pop().unwrap()
            }
            "history.redo" => {
                self.past.push(self.project.clone());
                self.project = self.future.pop().unwrap()
            }
            _ => {
                let mut next = self.project.clone();
                if id == "timeline.replace" {
                    next = Arc::new(
                        serde_json::from_value(args["project"].clone())
                            .map_err(|e| e.to_string())?,
                    )
                } else {
                    let a: Trim = serde_json::from_value(args).map_err(|e| e.to_string())?;
                    if a.delta.unsigned_abs() > 648000
                        || !matches!(a.edge.as_deref(), None | Some("in" | "out"))
                    {
                        return Err("Invalid trim parameters".into());
                    }
                    trim(Arc::make_mut(&mut next), id, &a)?
                }
                next.validate()?;
                self.future.clear();
                self.past.push(self.project.clone());
                if self.past.len() > 80 {
                    self.past.remove(0);
                }
                self.project = next
            }
        }
        Ok(self.project.clone())
    }
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Trim {
    id: String,
    delta: i64,
    edge: Option<String>,
}
pub fn window(c: &mut Clip, left: i64, right: i64, fps: f64) -> Result<(), String> {
    let n = c.duration + right - left;
    if n < 1 || c.start + left < 0 {
        return Err("Keep at least one frame inside the sequence".into());
    }
    if c.asset_id.is_some() || c.compound.is_some() {
        let delta = shift(if c.reverse { -right } else { left }, fps, c.speed);
        if c.source_in + seconds(delta) < -0.000001 {
            return Err("Reached start of media".into());
        }
        c.source_in = offset(c.source_in, delta)
    }
    c.start += left;
    c.duration = n;
    c.fade_in = c.fade_in.min(n);
    c.fade_out = c.fade_out.min(n);
    macro_rules! reposition {
        ($name:ident) => {
            c.$name.retain_mut(|k| {
                k.frame -= left;
                (0..n).contains(&k.frame)
            })
        };
    }
    reposition!(keys);
    reposition!(motion);
    reposition!(markers);
    for keys in c.curves.values_mut() {
        keys.retain_mut(|k| {
            k.frame -= left;
            (0..n).contains(&k.frame)
        })
    }
    c.beat_marks.retain_mut(|m| {
        m.frame -= left;
        (0..n).contains(&m.frame)
    });
    c.beats.retain_mut(|b| {
        *b -= left;
        (0..n).contains(b)
    });
    Ok(())
}
fn trim(p: &mut Project, id: &str, a: &Trim) -> Result<(), String> {
    let link = p
        .tracks
        .iter()
        .flat_map(|t| &t.clips)
        .find(|c| c.id == a.id)
        .ok_or("Missing clip")?
        .link
        .clone();
    let fps = p.fps;
    let d = a.delta;
    let head = a.edge.as_deref() == Some("in");
    for t in &mut p.tracks {
        t.clips.sort_by_key(|c| c.start);
        let v = &mut t.clips;
        let Some(i) = v
            .iter()
            .position(|c| c.id == a.id || link.is_some() && c.link == link)
        else {
            continue;
        };
        if t.locked {
            return Err("Unlock linked tracks first".into());
        }
        let (start, end) = (v[i].start, v[i].start + v[i].duration);
        if id == "trim.slide" || id == "trim.roll" && head {
            if i == 0 || v[i - 1].start + v[i - 1].duration != start {
                return Err("Need an adjacent clip on the left".into());
            }
            window(&mut v[i - 1], 0, d, fps)?;
        }
        if id == "trim.slide" || id == "trim.roll" && !head {
            if i + 1 >= v.len() || v[i + 1].start != end {
                return Err("Need an adjacent clip on the right".into());
            }
            window(&mut v[i + 1], d, 0, fps)?;
        }
        let c = &mut v[i];
        match id {
            "trim.slide" => c.start += d,
            "trim.slip" => {
                if c.asset_id.is_none() {
                    return Err("Select media to slip".into());
                }
                let dt = shift(if c.reverse { -d } else { d }, fps, c.speed);
                if c.source_in + seconds(dt) < 0. {
                    return Err("Reached source start".into());
                }
                c.source_in = offset(c.source_in, dt)
            }
            "trim.stretch" => {
                let n = c.duration + if head { -d } else { d };
                if n <= 0 {
                    return Err("Invalid new length".into());
                }
                let map = |f: i64| f * n / c.duration;
                c.speed *= c.duration as f64 / n as f64;
                for k in &mut c.motion {
                    k.frame = map(k.frame)
                }
                for k in &mut c.keys {
                    k.frame = map(k.frame)
                }
                for k in &mut c.markers {
                    k.frame = map(k.frame)
                }
                for k in &mut c.beats {
                    *k = map(*k).min(n - 1)
                }
                c.beats.dedup();
                for m in &mut c.beat_marks {
                    m.frame = map(m.frame).min(n - 1)
                }
                c.beat_marks.dedup_by_key(|m| m.frame);
                for keys in c.curves.values_mut() {
                    for k in keys.iter_mut() {
                        k.frame = map(k.frame).min(n - 1)
                    }
                    keys.dedup_by_key(|k| k.frame);
                }
                c.fade_in = map(c.fade_in);
                c.fade_out = map(c.fade_out);
                c.duration = n;
                if head {
                    c.start += d
                }
            }
            _ => {
                window(c, if head { d } else { 0 }, if head { 0 } else { d }, fps)?;
                if id == "trim.ripple" {
                    c.start = start;
                    for q in &mut v[i + 1..] {
                        q.start += if head { -d } else { d }
                    }
                }
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn precise() {
        for n in [24000, 30000, 60000] {
            assert_eq!(frame_ticks(n as f64 / 1001.) * n, TPS * 1001)
        }
        for rate in [24, 25, 30, 60, 44100, 48000] {
            assert_eq!(TPS % rate, 0)
        }
        assert_eq!(shift(30000, 29.97, 1.), TPS * 1001)
    }
}
