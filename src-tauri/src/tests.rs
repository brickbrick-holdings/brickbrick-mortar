use crate::{
    assistant::Settings,
    media::{self, Studio},
    model::Project,
};
use serde_json::json;
use tokio::sync::Mutex;
fn studio(root: &std::path::Path) -> Studio {
    Studio {
        root: root.to_owned(),
        install: Mutex::new(()),
        save: Mutex::new(()),
        render: Mutex::new(()),
    }
}
#[test]
fn private_settings_roundtrip_preserves_unmodified_keys() {
    let dir = tempfile::tempdir().unwrap();
    let st = studio(dir.path());
    let mut settings = Settings::load(dir.path()).unwrap();
    settings
        .keys
        .insert("local".into(), "test-secret-only".into());
    for p in ["gemini", "openai", "deepseek"] {
        settings.keys.insert(p.into(), format!(" fixture-{p} "));
    }
    settings.provider = "gemini".into();
    settings.model = "gemini-2.5-flash".into();
    settings.save(&st).unwrap();
    let bytes = std::fs::read(dir.path().join("providers.bin")).unwrap();
    assert!(!bytes.windows(16).any(|w| w == b"test-secret-only"));
    let loaded = Settings::load(dir.path()).unwrap();
    assert_eq!(loaded.keys["local"], "test-secret-only");
    for p in ["gemini", "openai", "deepseek"] {
        assert_eq!(loaded.keys[p], format!("fixture-{p}"));
    }
    assert_eq!(loaded.model, "gemini-2.5-flash");
    assert!(loaded.public().get("keys").is_none());
}
#[test]
fn renderer_rejects_invalid_clip_limits_and_titles_on_audio_tracks() {
    let c = json!({"id":"c","name":"Title","start":0,"duration":30,"assetId":null,"text":"hello","sourceIn":0,"speed":1,"x":0.5,"y":0.5,"scale":1,"opacity":1,"fontSize":70,"color":"#ffffff","gainDb":0,"fadeIn":0,"fadeOut":0,"keys":[],"markers":[],"link":null});
    let mut p:Project=serde_json::from_value(json!({"version":2,"name":"Test","fps":30,"aspect":"16:9","assets":[],"markers":[],"transitions":[],"tracks":[{"id":"v1","kind":"visual","locked":false,"muted":false,"solo":false,"clips":[c]},{"id":"a1","kind":"audio","locked":false,"muted":false,"solo":false,"clips":[]}]})).unwrap();
    assert!(p.validate().is_ok());
    p.tracks[0].kind = "audio".into();
    assert!(p.validate().is_err());
    p.tracks[0].kind = "visual".into();
    p.tracks[0].clips[0].duration = i64::MAX;
    assert!(p.validate().is_err());
}
#[tokio::test]
async fn native_waveform_resolves_silence_and_sine_bins() {
    let dir = tempfile::tempdir().unwrap();
    let st = studio(dir.path());
    let local = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../.tools/ffmpeg.exe");
    let ff = if local.exists() {
        local
    } else {
        st.tools().await.unwrap().0
    };
    let wav = dir.path().join("tone.wav");
    media::output(
        &ff,
        &media::args(&[
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-af",
            "volume=0:enable='lt(t,0.4)'",
            wav.to_str().unwrap(),
        ]),
    )
    .await
    .unwrap();
    let (peak, rms) = media::waveform(&ff, &wav, 1.).await.unwrap();
    assert_eq!(peak.len(), 100);
    assert!(peak[5] < 0.00001 && peak[75] > 0.11 && rms[75] > 0.08 && rms[75] < peak[75]);
}

#[tokio::test]
async fn portable_project_preserves_nested_font_and_cube_resources() {
    let first = tempfile::tempdir().unwrap();
    let st = studio(first.path());
    let font = crate::fonts::import(
        first.path(),
        include_bytes!("../fonts/anton/font.ttf").to_vec(),
    )
    .unwrap();
    let cube = b"LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
    let look = crate::looks::install(first.path(), cube).unwrap();
    assert!(crate::looks::parse("LUT_3D_SIZE 5\n0 0 0").is_err());
    let c = json!({"id":"text","name":"Title","start":0,"duration":30,"assetId":null,"text":"Test","sourceIn":0,"speed":1,"x":0.5,"y":0.5,"scale":1,"opacity":1,"fontId":font,"fontSize":70,"color":"#ffffff","gainDb":0,"fadeIn":0,"fadeOut":0,"keys":[],"markers":[],"link":null,"look":look});
    let p:Project=serde_json::from_value(json!({"version":2,"name":"Test","fps":30,"aspect":"16:9","assets":[],"markers":[],"transitions":[],"tracks":[{"id":"v1","kind":"visual","locked":false,"muted":false,"solo":false,"clips":[c]},{"id":"a1","kind":"audio","locked":false,"muted":false,"solo":false,"clips":[]}]})).unwrap();
    let archive = first.path().join("example.mortar.zip");
    crate::projects::pack(&st, &p, &archive).unwrap();
    let dest = tempfile::tempdir().unwrap();
    let p = crate::projects::unpack(&studio(dest.path()), &archive)
        .await
        .unwrap();
    let c = &p.tracks[0].clips[0];
    let file = crate::fonts::resolve(dest.path(), &c.font_id).unwrap();
    assert_eq!(
        std::fs::read(file).unwrap(),
        include_bytes!("../fonts/anton/font.ttf")
    );
    assert!(crate::looks::load(dest.path(), &c.look).is_ok());
}
