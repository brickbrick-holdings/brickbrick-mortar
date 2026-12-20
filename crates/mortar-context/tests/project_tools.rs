use mortar_context::agent_tools::{apply, query};
use mortar_engine::{model::Project, Session};
use serde_json::{json, Value};
fn base() -> Project {
    let clips=(0..4).map(|i|json!({"id":format!("v{i}"),"name":"take","assetId":"cam","start":i*90,"duration":90,"sourceIn":0,"x":0.5,"y":0.5,"scale":1,"opacity":1,"speed":1,"fontSize":55,"color":"#ffffff","gainDb":0,"keys":[],"markers":[],"fadeIn":0,"fadeOut":0})).collect::<Vec<_>>();
    let mut music = clips[0].clone();
    music["id"] = json!("song");
    music["duration"] = json!(360);
    music["beats"] = json!([8, 30, 120, 320]);
    music["beatMarks"] = json!([{"frame":8,"kind":"kick","strength":1},{"frame":30,"kind":"snare","strength":1},{"frame":120,"kind":"kick","strength":1},{"frame":320,"kind":"snare","strength":1}]);
    let mut p:Project=serde_json::from_value(json!({"version":3,"schemaVersion":4,"name":"Test","fps":30,"aspect":"16:9","markers":[],"transitions":[],
 "assets":[{"id":"cam","name":"A","kind":"video","durationSec":60,"width":1920,"height":1080,"hasAudio":true,"peaks":[],"rms":[]},{"id":"bin","name":"ocean","kind":"video","durationSec":10,"width":1920,"height":1080,"hasAudio":true,"peaks":[],"rms":[]}],
 "tracks":[{"id":"V1","kind":"visual","muted":false,"solo":false,"locked":false,"clips":clips},{"id":"A1","kind":"audio","muted":false,"solo":false,"locked":false,"clips":[music]}]})).unwrap();
    p.transcripts = Some(
        json!({"cam":[{"word":"the","start":2,"end":2.2},{"word":"ocean","start":2.3,"end":2.7}]}),
    );
    p.validate().unwrap();
    p
}
fn draft(ops: Value) -> Project {
    let mut s = Session::new(base()).unwrap();
    let before = serde_json::to_value(&s.project.tracks).unwrap();
    apply(&mut s, ops.as_array().unwrap(), None).unwrap();
    let after = (*s.project).clone();
    after.validate().unwrap();
    s.execute("history.undo", json!({})).unwrap();
    assert_eq!(before, serde_json::to_value(&s.project.tracks).unwrap());
    after
}
#[test]
fn pip_mask_shadow() {
    let p = draft(
        json!([{"op":"add_track","trackId":"V2","kind":"visual"},{"op":"duplicate_clip","id":"v0","newId":"pip","trackId":"V2","start":0},{"op":"set_transform","id":"pip","scale":0.4,"x":0.7},{"op":"set_mask","id":"pip","shape":"rounded","radius":0.12},{"op":"set_effects","id":"pip","effects":[{"kind":"dropShadow","amount":0.65}]}]),
    );
    let c = &p.tracks.last().unwrap().clips[0];
    assert!(c.pen.is_some());
    assert_eq!(c.effects[0].kind, 5);
    assert_eq!(c.scale, 0.4)
}
#[test]
fn last_four_end_on_snare() {
    let s = base();
    let beats = query(&s, "query_beats", &json!({"kind":"snare"}), None).unwrap();
    let stop = beats.as_array().unwrap().last().unwrap()["frame"]
        .as_i64()
        .unwrap();
    let p = draft(json!([{"op":"fit_clips","ids":["v0","v1","v2","v3"],"end":stop}]));
    assert!(p.tracks[0]
        .clips
        .iter()
        .enumerate()
        .all(|(i, c)| c.duration == 80 && c.start == i as i64 * 80))
}
#[test]
fn mark_kicks_and_snares() {
    let p = draft(
        json!([{"op":"batch_mark_beats","kind":"kick","color":"#ff0000"},{"op":"batch_mark_beats","kind":"snare","color":"#8800ff"}]),
    );
    assert_eq!(p.markers.len(), 4);
    assert!(p
        .markers
        .iter()
        .any(|m| m.frame == 320 && m.color == "#8800ff"))
}
#[test]
fn slow_motion_black() {
    let p = draft(
        json!([{"op":"set_speed","id":"v1","speed":0.4,"interpolation":"flow"},{"op":"set_fades","id":"v1","fadeOut":20,"fadeBlack":true}]),
    );
    let c = &p.tracks[0].clips[1];
    assert_eq!(c.speed, 0.4);
    assert!(c.fade_black && c.interpolation.as_deref() == Some("flow"))
}
#[test]
fn warm_after_ten_seconds() {
    let p = draft(
        json!([{"op":"split_clip","id":"v3","frame":300,"newId":"tail"},{"op":"set_color","id":"tail","temperature":0.42,"contrast":1.2},{"op":"set_effects","id":"tail","effects":[{"kind":"filmGrain"},{"kind":"halation"}]}]),
    );
    assert!(p.tracks[0]
        .clips
        .iter()
        .any(|c| c.start == 300 && c.effects.len() == 2 && c.temperature > 0.4));
    assert!(p.tracks[0]
        .clips
        .iter()
        .filter(|c| c.start < 300)
        .all(|c| c.effects.is_empty()))
}
#[test]
fn overlay_bin_phrase() {
    let p = draft(
        json!([{"op":"macro_broll_on_transcript","phrase":"the ocean","assetId":"bin","duration":45}]),
    );
    assert!(p
        .tracks
        .iter()
        .flat_map(|t| &t.clips)
        .any(|c| c.asset_id.as_deref() == Some("bin") && c.start == 60))
}
#[test]
fn kick_scale_bloom() {
    let p = draft(
        json!([{"op":"set_modulator","id":"v1","audio":"song","source":"kick","target":"scale"},{"op":"set_modulator","id":"v1","audio":"song","source":"kick","target":"bloom"}]),
    );
    let c = &p.tracks[0].clips[1];
    assert_eq!(c.modulators.len(), 2);
    assert!(c.curves["scale"]
        .iter()
        .any(|k| k.frame == 30 && k.value > 1.));
    assert!(c.curves["fx9"]
        .iter()
        .any(|k| k.frame == 30 && k.value > 0.))
}
#[test]
fn refine_pip_after_invalid_bounds() {
    let mut s = Session::new(base()).unwrap();
    apply(
        &mut s,
        &[json!({"op":"set_transform","id":"v0","scale":0.5})],
        None,
    )
    .unwrap();
    assert!(apply(
        &mut s,
        &[
            json!({"op":"set_transform","id":"v0","x":0.8}),
            json!({"op":"set_transform","id":"v0","scale":14})
        ],
        None
    )
    .is_err());
    assert_eq!(s.project.tracks[0].clips[0].x, 0.5);
    apply(
        &mut s,
        &[json!({"op":"set_transform","id":"v0","scale":0.35,"x":0.8})],
        None,
    )
    .unwrap();
    assert_eq!(s.project.tracks[0].clips[0].scale, 0.35);
}

#[test]
fn locks_unsupported_actions_and_kinetic_text() {
    let mut s = Session::new(base()).unwrap();
    apply(
        &mut s,
        &[json!({"op":"update_track","trackId":"V1","lock":true})],
        None,
    )
    .unwrap();
    assert!(apply(&mut s, &[json!({"op":"delete_clip","id":"v0"})], None).is_err());
    assert!(apply(&mut s, &[json!({"op":"unknown","id":"song"})], None).is_err());
    apply(
        &mut s,
        &[
            json!({"op":"add_track","kind":"visual","id":"CC"}),
            json!({"op":"insert_clip","trackId":"CC","id":"word","duration":7,"text":"story"}),
            json!({"op":"set_text","id":"word","preset":"Bold Pop"}),
        ],
        None,
    )
    .unwrap();
    let word = &s.project.tracks.last().unwrap().clips[0];
    assert_eq!(word.text.as_deref(), Some("STORY"));
    assert_eq!(word.curves["scale"].len(), 3);
}

#[cfg(not(feature = "system-media"))]
#[test]
fn portable_draft_rejects_unavailable_decoders_atomically() {
    for op in [
        json!({"op":"auto_reframe","id":"v0"}),
        json!({"op":"set_audio","id":"song","normalizeLufs":-16}),
        json!({"op":"set_modulator","id":"v0","audio":"song","source":"subBass"}),
    ] {
        let mut s = Session::new(base()).unwrap();
        let before = json!(s.project.tracks);
        let result = apply(
            &mut s,
            &[json!({"op":"set_transform","id":"v0","scale":0.5}), op],
            None,
        );
        assert!(result.is_err());
        assert_eq!(json!(s.project.tracks), before);
    }
}

#[test]
fn story_from_bin_is_undoable_and_bounded() {
    let p = draft(
        json!([{"op":"macro_story_cut","assetIds":["cam","bin"],"targetSeconds":18,"prompt":"High energy ocean montage","musicAssetId":""}]),
    );
    assert_eq!(p.end(), 540);
    assert_eq!(
        p.markers
            .iter()
            .map(|m| m.label.as_str())
            .collect::<Vec<_>>(),
        vec!["Hook", "Build", "Climax", "Outro"]
    );
    assert!(p.tracks[0]
        .clips
        .windows(2)
        .all(|w| w[0].start + w[0].duration == w[1].start));
    assert!(
        p.sequences.unwrap()[0]["tracks"][0]["clips"]
            .as_array()
            .unwrap()
            .len()
            == 4
    );
}

#[test]
fn project_grade_applies_once_per_shot_and_preserves_audio_and_locks() {
    let mut s = base();
    let mut locked = s.tracks[0].clone();
    locked.locked = true;
    locked.id = "fixed".into();
    for c in &mut locked.clips {
        c.id = format!("fixed_{}", c.id);
    }
    s.tracks.push(locked);
    let before = serde_json::to_value(&s.tracks).unwrap();
    let mut session = Session::new(s).unwrap();
    apply(
        &mut session,
        &[json!({"op":"macro_grade_project","prompt":"warm cinematic"})],
        None,
    )
    .unwrap();
    let after = serde_json::to_value(&session.project.tracks).unwrap();
    assert_eq!(before[1], after[1]);
    assert_eq!(before[2], after[2]);
    assert!(session.project.tracks[0]
        .clips
        .iter()
        .all(|c| c.temperature > 0. && c.contrast > 1.));
    session.execute("history.undo", json!({})).unwrap();
    assert_eq!(
        before,
        serde_json::to_value(&session.project.tracks).unwrap()
    );
}
