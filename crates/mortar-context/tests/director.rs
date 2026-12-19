use mortar_context::{brief, direct, inspect};
use mortar_engine::{model::Project, Session};
use serde_json::json;
fn sequence() -> Project {
    let shot = |id: &str, asset: &str, start: i64, len: i64| json!({"id":id,"name":id,"assetId":asset,"start":start,"duration":len,"sourceIn":1.,"speed":1.,"x":0.5,"y":0.5,"scale":1.,"opacity":1.,"fontSize":24.,"color":"#ffffff","gainDb":0.,"fadeIn":0,"fadeOut":0,"keys":[],"markers":[]});
    let mut song = shot("song", "a", 0, 120);
    song["beats"] = json!([0, 15, 30, 45, 60, 75, 90, 105]);
    song["gainDb"] = json!(6.);
    let asset = |id: &str, kind: &str| json!({"id":id,"name":id,"durationSec":20.,"kind":kind,"width":640,"height":480,"peaks":[0.95,0.7],"rms":[0.25,0.4],"hasAudio":true});
    let track = |kind: &str, clips: serde_json::Value| json!({"id":kind,"kind":kind,"locked":false,"solo":false,"muted":false,"clips":clips});
    serde_json::from_value(json!({"name":"Study","fps":30.,"version":3,"schemaVersion":4,"aspect":"16:9","assets":[asset("v1","video"),asset("v2","video"),asset("a","audio")],"markers":[],"transitions":[],"tracks":[track("visual",json!([shot("one","v1",0,60),shot("two","v2",60,60)])),track("audio",json!([song]))]})).unwrap()
}
#[test]
fn scopes_and_cuts() {
    let p = sequence();
    let l0 = brief(&p, "one", 0);
    assert_eq!(l0["bpmEstimate"], 120);
    assert!(l0.to_string().len() < 900);
    assert_eq!(inspect(&p, "one", 0, false)["duration"], 60);
    assert_eq!(
        inspect(&p, "song", 5, true)["rms"]
            .as_array()
            .unwrap()
            .len(),
        11
    );
    let now = std::time::Instant::now();
    let report = direct(p.clone(), &[], "hype", 1., 1, false).unwrap();
    println!(
        "Director time {:?}, brief {} bytes",
        now.elapsed(),
        l0.to_string().len()
    );
    let result: Project = serde_json::from_value(report["project"].clone()).unwrap();
    assert_eq!(p.tracks[0].clips.len(), 2);
    assert_eq!(result.tracks[0].clips.len(), 8);
    assert_eq!(result.tracks[0].clips[1].asset_id.as_deref(), Some("v2"));
    assert_eq!(result.transitions.len(), 6);
    assert!(result.tracks[0]
        .clips
        .iter()
        .all(|c| c.start % 15 == 0 && !c.motion.is_empty()));
    assert_eq!(
        direct(p.clone(), &[], "review", 1., 1, false).unwrap()["project"]["markers"][0]["frame"],
        0
    );
    assert!(
        direct(p, &[], "repair", 1., 1, false).unwrap()["project"]["tracks"][1]["clips"][0]
            ["gainDb"]
            .as_f64()
            .unwrap()
            < 0.
    );
}
#[test]
fn typed_transaction() {
    let mut s = Session::new(sequence()).unwrap();
    let old = s.project.clone();
    let params = json!({"id":"one","delta":-5});
    let new = s.execute("trim.roll", params.clone()).unwrap();
    assert_eq!(new.tracks[0].clips[1].start, 55);
    assert_eq!(
        s.execute("history.undo", json!({})).unwrap().tracks[0].clips[1].start,
        60
    );
    assert!(std::sync::Arc::ptr_eq(&old, &s.project));
    s.execute("history.redo", json!({})).unwrap();
    assert!(s
        .execute("trim.slip", json!({"id":"one","delta":-500}))
        .is_err());
    assert!(std::sync::Arc::ptr_eq(&new, &s.project));
    let mut s = Session::new(sequence()).unwrap();
    assert_eq!(
        s.execute("trim.ripple", params).unwrap().tracks[0].clips[1].start,
        55
    );
    assert_eq!(
        s.execute("trim.stretch", json!({"id":"two","delta":60}))
            .unwrap()
            .tracks[0]
            .clips[1]
            .speed,
        0.5
    );
}

#[test]
fn ramp_preserves_bounds() {
    let p = sequence();
    let result = direct(p, &["one".into()], "ramp", 1., 1, false).unwrap();
    let p: Project = serde_json::from_value(result["project"].clone()).unwrap();
    let v = &p.tracks[0].clips;
    assert_eq!(v.len(), 2);
    let c = &v[0];
    let clock = mortar_engine::curves::Clock::new(c);
    assert!(clock.source(5.) < 5.);
    assert!((clock.source(c.duration as f64) - c.duration as f64).abs() < 1e-7);
    assert!(c.curves["speed"][2].value > 2.);
}

#[test]
fn staged_compound_does_not_mutate_original() {
    use mortar_context::editorial::*;
    let mut p = sequence();
    let mut voice = p.tracks[1].clone();
    voice.id = "dialogue".into();
    voice.clips[0].id = "speech".into();
    voice.clips[0].duration = 60;
    voice.clips[0].beats.clear();
    voice.clips[0].gain_db = 0.;
    p.tracks.push(voice);
    let r = compound(
        p.clone(),
        &[],
        "tighten pacing in the first 30 seconds, zoom on the hook and duck music under the voice",
        0.7,
        1,
    )
    .unwrap();
    assert!(p.tracks[0].clips[0].curves.is_empty());
    let result: Project = serde_json::from_value(r["project"].clone()).unwrap();
    assert!(result.tracks[0].clips[0].curves.contains_key("scale"));
    assert!(result.tracks[1].clips[0].keys.iter().any(|k| k.db < 0.));
    assert!(r["passes"].as_i64().unwrap() <= 3);
    assert!(diff(&p, &result).to_string().len() <= 620);
}
#[test]
fn compact_five_turns() {
    let mut p = sequence();
    let mut clip = p.tracks[0].clips[0].clone();
    for i in 2..40 {
        clip.start = i * 60;
        clip.id = format!("shot{i}");
        p.tracks[0].clips.push(clip.clone())
    }
    let outline = mortar_context::editorial::outline(&p, "one", 0);
    assert!(outline.to_string().len() <= 1600);
    for i in 0..5 {
        let mut next = p.clone();
        next.tracks[0].clips[i].scale = 1.4;
        let delta = mortar_context::editorial::diff(&p, &next);
        assert_eq!(delta["count"], 1);
        assert!(delta.to_string().len() <= 600);
        p = next;
    }
}

#[test]
fn split_edits_shift_audio_only_and_respect_handles() {
    use mortar_context::macros::run;
    let mut p = sequence();
    let mut cuts = p.tracks[0].clips.clone();
    for c in &mut cuts {
        c.id.push_str("_audio")
    }
    p.tracks[1].clips = cuts;
    for (direction, at) in [("J", 54), ("L", 66)] {
        let v = run(
            p.clone(),
            "macro.jl_cut",
            &json!({"direction":direction,"frames":6}),
            None,
        )
        .unwrap();
        let doc: Project = serde_json::from_value(v["project"].clone()).unwrap();
        assert_eq!(doc.tracks[0].clips[1].start, 60);
        assert_eq!(doc.tracks[1].clips[1].start, at);
        assert_eq!(doc.transitions[0].kind, "power");
        assert_eq!(doc.end(), 120);
    }
    p.tracks[1].clips[1].source_in = 0.;
    assert!(run(p, "macro.jl_cut", &json!({"direction":"J"}), None).is_err());
}
#[test]
fn pacing_and_measured_beats() {
    use mortar_context::macros::run;
    let mut p = sequence();
    assert!(run(p.clone(), "macro.pacing", &json!({}), None).is_ok());
    let end = mortar_engine::frame_ticks(p.fps) * 120;
    p.shot_index = Some(
        json!({"v1":[{"start":0,"end":end,"energy":0.5}],"v2":[{"start":0,"end":end,"energy":0.7}]}),
    );
    let v = run(p, "macro.beat_montage", &json!({}), None).unwrap();
    let doc: Project = serde_json::from_value(v["project"].clone()).unwrap();
    assert!(doc
        .tracks
        .iter()
        .any(|t| t.id.starts_with("assembly_") && t.clips[0].duration == 15));
}
#[test]
fn transcript_overlay_is_source_relative() {
    let p = sequence();
    let root = std::env::temp_dir().join(format!("mortar-utterance-{}", std::process::id()));
    let dir = root.join("assets/a");
    std::fs::create_dir_all(&dir).unwrap();
    let data = dir.join("transcript.json");
    std::fs::write(
        &data,
        br#"{"utterances":[{"start":2.0,"end":3.5,"text":"The city lights"}]}"#,
    )
    .unwrap();
    let result = mortar_context::macros::run(
        p,
        "macro.broll_on_transcript",
        &json!({"ids":["one"],"phrase":"CITY"}),
        Some(&root),
    );
    std::fs::remove_file(data).unwrap();
    for d in [&dir, &root.join("assets"), &root] {
        let _ = std::fs::remove_dir(d);
    }
    let v = result.unwrap();
    let clip = &v["project"]["tracks"][1]["clips"][0];
    assert_eq!(clip["start"], 30);
    assert_eq!(clip["duration"], 45);
}
#[cfg(windows)]
#[test]
fn mix_measures_the_ducked_bus() {
    let mut p = sequence();
    let mut voice = p.tracks[1].clone();
    voice.id = "dialogue".into();
    let c = &mut voice.clips[0];
    c.id = "speech".into();
    c.duration = 60;
    c.beats.clear();
    c.gain_db = 0.;
    p.tracks.push(voice);
    let root = std::env::temp_dir().join(format!("mortar-level-{}", std::process::id()));
    let dir = root.join("assets/a");
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("source.wav");
    let mut wav = b"RIFF".to_vec();
    let size = 48000u32 * 6 * 4;
    wav.extend((size + 36).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    for x in [16u32, 131073, 48000, 192000, 1048580] {
        wav.extend(x.to_le_bytes())
    }
    wav.extend(b"data");
    wav.extend(size.to_le_bytes());
    for i in 0..size / 4 {
        let sample = (6500. * (i as f32 * 0.0576).sin()) as i16;
        for _ in 0..2 {
            wav.extend(sample.to_le_bytes())
        }
    }
    std::fs::write(&file, wav).unwrap();
    let result = mortar_context::macros::run(
        p,
        "macro.mix_and_level",
        &json!({"ids":["song"]}),
        Some(&root),
    );
    std::fs::remove_file(file).unwrap();
    for d in [&dir, &root.join("assets"), &root] {
        let _ = std::fs::remove_dir(d);
    }
    let doc: Project = serde_json::from_value(result.unwrap()["project"].clone()).unwrap();
    assert!(doc.master.db.abs() > 0.01);
    assert!(doc.tracks[1].clips[0].keys.iter().any(|k| k.db < 0.));
}
