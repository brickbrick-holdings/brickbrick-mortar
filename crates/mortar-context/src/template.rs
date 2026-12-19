//! Media-free timing plans. Rates are inferred motion changes, not camera metadata.
use mortar_engine::{frame_ticks, model::BeatMark};
use serde_json::{json, Value};
pub fn plan(fps: f64, rows: &[Value], beats: &[BeatMark]) -> Result<Value, String> {
    if !(1.0..=240.).contains(&fps) || rows.is_empty() || rows.len() > 4096 {
        return Err("Choose a video with 1 to 4096 shots".into());
    }
    let ticks = frame_ticks(fps);
    let mut slots = vec![];
    let mut previous = 0;
    for (i, r) in rows.iter().enumerate() {
        let start = r["start"].as_i64().ok_or("Missing shot start")? / ticks;
        let end = r["end"].as_i64().ok_or("Missing shot end")? / ticks;
        if start != previous || end <= start || end > (fps * 86400.) as i64 {
            return Err("Non-contiguous shot timing".into());
        }
        previous = end;
        let motion = [&r["motion_direction"], &r["outgoing"], &r["incoming"]]
            .into_iter()
            .filter_map(|x| x.as_str())
            .find(|v| matches!(*v, "left" | "right" | "zoom-in" | "zoom-out"))
            .unwrap_or("static");
        let energy = r["energy"].as_f64().unwrap_or(0.).clamp(0., 1.);
        let ramp = r["ramp"].as_f64().unwrap_or(0.).clamp(-0.7, 0.7);
        let label = if energy >= 0.32 {
            "High motion"
        } else if energy >= 0.08 {
            "Moving"
        } else {
            "Still"
        };
        let kind = match r["transition"].as_str() {
            Some(s @ ("fade" | "whip" | "flash")) => s,
            _ => "",
        };
        let at = beats.partition_point(|m| m.frame < start);
        let marks = beats[at..]
            .iter()
            .take_while(|m| m.frame < end)
            .map(|m| BeatMark {
                frame: m.frame - start,
                ..m.clone()
            })
            .collect::<Vec<_>>();
        slots.push(json!({"start":start,"duration":end-start,"placeholder":{"index":i+1,"label":label,"energy":energy,"motion":motion,"framing":r["framing"].as_str().unwrap_or("original")},"transition":kind,"ramp":ramp,"marks":marks}));
    }
    Ok(json!({"version":1,"fps":fps,"slots":slots}))
}
#[cfg(test)]
mod tests {
    use super::*;
    use mortar_engine::model::Drum;
    #[test]
    fn cut_positions_and_beats_survive() {
        let step = frame_ticks(29.97);
        let rows = [
            json!({"start":0,"end":step*24,"outgoing":"left","energy":0.5,"transition":"whip","ramp":0.32}),
            json!({"start":step*24,"end":step*40}),
        ];
        let p = plan(
            29.97,
            &rows,
            &[BeatMark {
                frame: 26,
                strength: 1.,
                kind: Drum::Kick,
            }],
        )
        .unwrap();
        assert_eq!(p["slots"][1]["marks"][0]["frame"], 2);
        assert_eq!(p["slots"][0]["transition"], "whip");
        assert!(plan(29.97, &rows[1..], &[]).is_err());
    }
}
