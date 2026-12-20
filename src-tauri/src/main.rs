#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod assistant;
#[tauri::command]
fn legacy_media(st: State<Studio>, enabled: Option<bool>) -> R<bool> {
    let p = st.root.join("legacy.enabled");
    if let Some(on) = enabled {
        if on {
            atomic(&p, b"1")?
        } else if p.is_file() {
            std::fs::remove_file(p).map_err(msg)?
        }
    }
    Ok(st.legacy())
}

#[tauri::command]
fn engine_commands() -> Value {
    mortar_engine::registry()
}
#[tauri::command]
fn execute_edit(project: Project, id: String, args: Value) -> R<Value> {
    let mut session = mortar_engine::Session::new(project)?;
    Ok(json!(session.execute(&id, args)?))
}
#[derive(Default)]
struct Editor(std::sync::Mutex<Option<mortar_engine::Session>>);
#[tauri::command]
async fn timeline_command(state: State<'_, Editor>, id: String, args: Value) -> R<()> {
    let mut guard = state.0.lock().map_err(msg)?;
    if id == "timeline.open" {
        let project = serde_json::from_value(args["project"].clone()).map_err(msg)?;
        *guard = Some(mortar_engine::Session::new(project)?);
    } else {
        let session = guard.as_mut().ok_or("Open a project first")?;
        session.execute(&id, args)?;
    }
    Ok(())
}
async fn measure(st: &Studio, p: &mut Project, ids: &[String]) -> R<()> {
    let Some(song) = mortar_context::song(p, ids) else {
        return Ok(());
    };
    let fps = p.fps;
    let c = p
        .tracks
        .iter_mut()
        .flat_map(|t| &mut t.clips)
        .find(|c| c.id == song)
        .unwrap();
    if c.beat_marks.is_empty() {
        let interval = c.duration as f64 * c.speed / fps;
        c.beat_marks = rhythm::marks(
            st,
            c.asset_id.as_deref().ok_or("Choose music first")?,
            c.source_in,
            interval,
            fps,
        )
        .await?;
        for m in &mut c.beat_marks {
            m.frame = (m.frame as f64 / c.speed).round() as i64;
            if c.reverse {
                m.frame = c.duration - 1 - m.frame;
            }
        }
        c.beat_marks.retain(|m| (0..c.duration).contains(&m.frame));
        c.beat_marks.sort_by_key(|m| m.frame);
        c.beat_marks.dedup_by_key(|m| m.frame);
        c.beats = c.beat_marks.iter().map(|m| m.frame).collect();
    }
    Ok(())
}
#[tauri::command]
async fn director(
    st: State<'_, Studio>,
    mut project: Project,
    ids: Vec<String>,
    recipe: String,
    strength: f64,
    stride: usize,
    half: bool,
    prompt: Option<String>,
    check_frames: Option<bool>,
) -> R<Value> {
    project.validate()?;
    if recipe == "macro.story_cut" {
        if let Some(a) = project.assets.iter().find(|a| a.kind == "audio") {
            rhythm::marks(&st, &a.id, 0., a.duration_sec.min(300.), project.fps).await?;
        }
    }
    if !recipe.starts_with("macro.") || recipe == "macro.beat_montage" {
        measure(&st, &mut project, &ids).await?;
    }
    let root = st.root.clone();
    let old = check_frames.unwrap_or(false).then(|| project.clone());
    let mut reply = tokio::task::spawn_blocking(move || {
        if recipe.starts_with("macro.") {
            return assistant::skill(
                project,
                &ids,
                &recipe,
                prompt.as_deref().unwrap_or_default(),
                &root,
            );
        }
        if recipe == "compound" {
            return mortar_context::editorial::compound(
                project,
                &ids,
                prompt.as_deref().unwrap_or_default(),
                strength,
                stride,
            );
        }
        if recipe == "assemble" || recipe == "match" {
            return mortar_context::assemble(
                project,
                &ids,
                prompt.as_deref().unwrap_or("match"),
                strength,
                stride,
            );
        }
        mortar_context::direct_filtered(
            project,
            &ids,
            &recipe,
            strength,
            stride,
            half,
            prompt.as_deref().and_then(mortar_context::requested_drum),
        )
    })
    .await
    .map_err(msg)??;
    if let Some(old) = old {
        let draft: Project = serde_json::from_value(reply["project"].clone()).map_err(msg)?;
        draft.validate()?;
        let visual = native::check_frames(&st, &draft, &old)?;
        reply["summary"] = json!(format!(
            "{}. {visual}",
            reply["summary"].as_str().unwrap_or_default()
        ));
    }
    Ok(reply)
}

#[tauri::command]
async fn master_audio(
    st: State<'_, Studio>,
    id: String,
    hz: f64,
    q: f64,
    gain: f64,
    threshold: f64,
) -> R<Value> {
    use crate::lifecycle::MediaChild;
    let dir = tempfile::tempdir_in(&st.root).map_err(msg)?;
    let file = dir.path().join("voice.wav");
    let dest = dir.path().join("Voice master.wav");
    if !st.legacy() {
        let input = st.source(&id)?;
        let out = file.clone();
        tokio::task::spawn_blocking(move || {
            mortar_codecs::float_wave(
                &input,
                &out,
                0.,
                mortar_codecs::inspect(&input)?.seconds,
                false,
            )
        })
        .await
        .map_err(msg)??;
    } else {
        let r = media::cmd(&st.tools().await?.0)
            .args(["-nostdin", "-v", "error", "-i"])
            .arg(st.source(&id)?)
            .args(["-vn", "-ar", "48000", "-ac", "2", "-c:a", "pcm_f32le"])
            .arg(&file)
            .tracked_output()
            .await
            .map_err(msg)?;
        if !r.status.success() {
            return Err("Could not decode audio".into());
        }
    }
    let target = dest.clone();
    let lufs = tokio::task::spawn_blocking(move || {
        mortar_codecs::dsp::master(&file, &target, hz, q, gain, threshold)
    })
    .await
    .map_err(msg)??;
    let asset = media::ingest(&st, &dest).await?;
    Ok(json!({"asset":asset,"lufs":lufs}))
}
mod cloud;
mod discord;
mod fonts;
mod lifecycle;
mod looks;
mod media;
mod model;
mod native;
mod presets;
mod projects;
mod render;
mod rhythm;
mod speech;
mod updates;
mod waves;
mod webm;
use media::{args, atomic, msg, output, Studio, R};
use model::{Asset, Project};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;
#[tauri::command]
async fn load_project(st: State<'_, Studio>) -> R<Value> {
    let _g = st.save.lock().await;
    let p = st.root.join("project.json");
    let journal = st.root.join("timeline.pending");
    if journal.exists() {
        let bytes = std::fs::read(&journal).map_err(msg)?;
        let v: Value = serde_json::from_slice(&bytes).map_err(msg)?;
        let pending: Project = serde_json::from_value(v["project"].clone()).map_err(msg)?;
        pending.validate()?;
        let current = std::fs::read(&p)
            .ok()
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
            .and_then(|v| v["revision"].as_u64())
            .unwrap_or(0);
        if v["revision"].as_u64() == Some(current + 1) {
            atomic(&p, &bytes)?
        }
        std::fs::remove_file(journal).map_err(msg)?;
    }
    if p.exists() {
        serde_json::from_slice(&std::fs::read(p).map_err(msg)?).map_err(msg)
    } else {
        Ok(json!({"project":null,"revision":0}))
    }
}
#[tauri::command]
async fn save_project(st: State<'_, Studio>, revision: u64, project: Project) -> R<u64> {
    project.validate()?;
    let _g = st.save.lock().await;
    let dest = st.root.join("project.json");
    if dest.exists() {
        let old: Value =
            serde_json::from_slice(&std::fs::read(&dest).map_err(msg)?).map_err(msg)?;
        if old["project"]["schemaVersion"].is_null() {
            file_backup(&dest)?;
        }
        if old["revision"] != revision {
            return Err("The saved timeline changed. Reopen the project.".into());
        }
    } else if revision != 0 {
        return Err("Unknown revision".into());
    }
    projects::remember(&st, &project)?;
    let next = revision + 1;
    let bytes = serde_json::to_vec(&json!({"revision":next,"project":project})).map_err(msg)?;
    let journal = st.root.join("timeline.pending");
    atomic(&journal, &bytes)?;
    atomic(&dest, &bytes)?;
    let _ = std::fs::remove_file(journal);
    Ok(next)
}
#[tauri::command]
async fn choose_media() -> R<Vec<PathBuf>> {
    Ok(rfd::AsyncFileDialog::new()
        .add_filter(
            "Media",
            &[
                "mp4", "mov", "mkv", "webm", "mp3", "wav", "ogg", "m4a", "flac", "jpg", "jpeg",
                "png", "webp",
            ],
        )
        .pick_files()
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.path().to_owned())
        .collect())
}
#[tauri::command]
async fn import_media(
    st: State<'_, Studio>,
    path: PathBuf,
    window: tauri::WebviewWindow,
) -> R<Asset> {
    let asset = media::ingest(&st, &path).await?;
    #[cfg(windows)]
    if asset.has_audio {
        let _ = waves::offer(&window, &st, &asset.id).await;
    }
    #[cfg(not(windows))]
    let _ = window;
    Ok(asset)
}
#[tauri::command]
async fn media_paths(st: State<'_, Studio>, app: AppHandle, id: String) -> R<Value> {
    let dir = st.dir(&id)?;
    let a: Asset = serde_json::from_slice(&std::fs::read(dir.join("asset.json")).map_err(msg)?)
        .map_err(msg)?;
    let original = st.source(&id)?;
    let proxy = match a.kind.as_str() {
        "audio" if dir.join("proxy.m4a").is_file() => dir.join("proxy.m4a"),
        "video" if dir.join("scrub.mp4").is_file() => dir.join("scrub.mp4"),
        "video" if dir.join("proxy.mp4").is_file() => dir.join("proxy.mp4"),
        _ => st.source(&id)?,
    };
    if !proxy.is_file() || !st.source(&id)?.is_file() {
        return Err("Missing local media".into());
    }
    app.asset_protocol_scope()
        .allow_file(&original)
        .map_err(msg)?;
    let thumb = dir.join("thumb.jpg");
    let strip = dir.join("filmstrip.jpg");
    if strip.is_file() {
        app.asset_protocol_scope().allow_file(&strip).map_err(msg)?;
    }
    app.asset_protocol_scope().allow_file(&proxy).map_err(msg)?;
    if thumb.exists() {
        app.asset_protocol_scope().allow_file(&thumb).map_err(msg)?
    }
    Ok(
        json!({"filmstrip":strip.is_file().then_some(strip),"proxy":proxy,"original":original,"ready":!st.legacy()||dir.join("scrub.mp4").is_file(),"thumb":if thumb.exists(){Some(thumb)}else{None}}),
    )
}
#[tauri::command]
async fn prepare_scrub(st: State<'_, Studio>, app: AppHandle, id: String) -> R<PathBuf> {
    if !st.legacy() {
        return st.source(&id);
    }
    static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let _slot = SLOT.acquire().await.map_err(msg)?;
    let dir = st.dir(&id)?;
    let dst = dir.join("scrub.mp4");
    if !dst.is_file() {
        let temp = tempfile::Builder::new()
            .suffix(".mp4")
            .tempfile_in(&dir)
            .map_err(msg)?
            .into_temp_path();
        let ff = st.tools().await?.0;
        let source = st.source(&id)?;
        output(
            &ff,
            &args(&[
                "-nostdin",
                "-v",
                "error",
                "-y",
                "-i",
                source.to_str().ok_or("Invalid path")?,
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-vf",
                "scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-pix_fmt",
                "yuv420p",
                "-g",
                "4",
                "-bf",
                "0",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
                temp.to_str().ok_or("Invalid path")?,
            ]),
        )
        .await?;
        temp.persist(&dst).map_err(msg)?;
    }
    app.asset_protocol_scope().allow_file(&dst).map_err(msg)?;
    Ok(dst)
}
#[tauri::command]
async fn waveform_peaks(st: State<'_, Studio>, id: String) -> R<Value> {
    let a: Asset =
        serde_json::from_slice(&std::fs::read(st.dir(&id)?.join("asset.json")).map_err(msg)?)
            .map_err(msg)?;
    Ok(json!({"peaks":a.peaks,"rms":a.rms}))
}
async fn frame(st: &Studio, id: &str, at: f64) -> R<Vec<u8>> {
    if !st.legacy() {
        let path = st.source(id)?;
        return tokio::task::spawn_blocking(move || {
            use mortar_codecs::Encoder;
            let mut r = mortar_codecs::Reader::open(&path)?;
            let im = image::DynamicImage::ImageRgba8(r.at(at.max(0.))?.clone())
                .thumbnail(640, 360)
                .to_rgb8();
            mortar_codecs::Jpeg(90).encode(&im, im.width() as u16, im.height() as u16)
        })
        .await
        .map_err(msg)?;
    }

    let ff = st.tools().await?.0;
    output(
        &ff,
        &args(&[
            "-v",
            "error",
            "-ss",
            &at.max(0.).to_string(),
            "-i",
            st.source(id)?.to_str().ok_or("Invalid path")?,
            "-frames:v",
            "1",
            "-vf",
            "scale=640:360:force_original_aspect_ratio=decrease",
            "-c:v",
            "mjpeg",
            "-f",
            "image2pipe",
            "pipe:1",
        ]),
    )
    .await
}
#[tauri::command]
async fn extract_frame(st: State<'_, Studio>, id: String, at: f64) -> R<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(frame(&st, &id, at).await?))
}
#[tauri::command]
async fn probe_media(st: State<'_, Studio>, id: String) -> R<Value> {
    if !st.legacy() {
        let file = st.source(&id)?;
        let i = tokio::task::spawn_blocking(move || mortar_codecs::inspect(&file))
            .await
            .map_err(msg)??;
        let mut streams = vec![];
        if i.width > 0 {
            streams.push(json!({"codec_type":"video","width":i.width,"height":i.height}))
        }
        if i.audio {
            streams.push(json!({"codec_type":"audio"}))
        }
        return Ok(json!({"format":{"duration":i.seconds.to_string()},"streams":streams}));
    }
    let probe = st.tools().await?.1;
    serde_json::from_slice(
        &output(
            &probe,
            &args(&[
                "-v",
                "error",
                "-show_streams",
                "-show_format",
                "-of",
                "json",
                st.source(&id)?.to_str().ok_or("Invalid path")?,
            ]),
        )
        .await?,
    )
    .map_err(msg)
}
#[tauri::command]
async fn interchange_file(st: State<'_, Studio>, project: Project, format: String) -> R<bool> {
    use mortar_engine::interchange::*;
    let data = match format.as_str() {
        "fcpxml" => fcpxml(&project, |a| {
            st.source(&a.id)
                .ok()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| a.name.clone())
        })?,
        "edl" => edl(&project)?,
        "otio" => serde_json::to_string_pretty(&otio(&project)?).map_err(msg)?,
        "srt" | "vtt" => captions(&project, format == "vtt")?,
        _ => return Err("Unknown format".into()),
    };
    let Some(path) = rfd::AsyncFileDialog::new()
        .add_filter(&format, &[&format])
        .set_file_name(format!("Timeline.{format}"))
        .save_file()
        .await
    else {
        return Ok(false);
    };
    if path.path().extension().and_then(|v| v.to_str()) != Some(format.as_str()) {
        return Err("Use the selected file extension".into());
    }
    atomic(path.path(), data.as_bytes())?;
    Ok(true)
}
#[tauri::command]
async fn choose_export(name: String, format: String) -> R<Option<PathBuf>> {
    if !["mp4", "webm", "wav", "flac", "aac"].contains(&format.as_str()) {
        return Err("Unknown format".into());
    }
    Ok(rfd::AsyncFileDialog::new()
        .set_file_name(format!(
            "{}.{}",
            name.replace(|c: char| !c.is_alphanumeric() && c != ' ', "_"),
            format
        ))
        .add_filter(&format, &[&format])
        .save_file()
        .await
        .map(|h| h.path().to_owned()))
}
#[tauri::command]
async fn export_project(
    st: State<'_, Studio>,
    app: AppHandle,
    project: Project,
    path: PathBuf,
    height: u32,
    captions: bool,
    normalize: bool,
    portable: Option<bool>,
    quality: Option<String>,
    crf: Option<u8>,
    kbps: Option<u32>,
    hevc: Option<bool>,
) -> R<()> {
    let _lock = st
        .render
        .try_lock()
        .map_err(|_| "An export is already running")?;
    if !st.legacy() {
        native::STOP.store(false, std::sync::atomic::Ordering::Release);
        return tokio::task::spawn_blocking(move || {
            let st = app.state::<Studio>();
            native::export(
                &st,
                &app,
                std::sync::Arc::new(project),
                path,
                height,
                captions,
                normalize,
                portable.unwrap_or(false),
                hevc.unwrap_or(false),
                match (crf, kbps.unwrap_or(0)) {
                    (Some(crf @ 14..=36), kbps @ 0..=200000) => {
                        mortar_codecs::software::Quality::Custom { crf, kbps }
                    }
                    (None, 0) => mortar_codecs::software::Quality::parse(
                        quality.as_deref().unwrap_or("Balanced"),
                    )?,
                    _ => return Err("Invalid CRF or bitrate".into()),
                },
            )
        })
        .await
        .map_err(msg)?;
    }
    render::render(&st, &project, &path, height, captions, normalize, |n| {
        let _ = app.emit("render-progress", n);
    })
    .await
}
#[tauri::command]
fn get_settings(st: State<Studio>) -> R<Value> {
    Ok(assistant::Settings::load(&st.root)?.public())
}
#[tauri::command]
async fn set_settings(st: State<'_, Studio>, settings: assistant::Settings) -> R<Value> {
    let _g = st.save.lock().await;
    let result = settings.save(&st)?;
    if !result["discord"].as_bool().unwrap_or(false) {
        discord::disable()
    }
    Ok(result)
}
#[tauri::command]
async fn test_provider(st: State<'_, Studio>) -> R<String> {
    let settings = assistant::Settings::load(&st.root)?;
    let value = assistant::reason(
        &st.root,
        settings,
        "Place a marker named Connection at frame 0".into(),
        json!({"frame":0,"fps":30,"tracks":[]}),
        None,
    )
    .await?;
    if !value.is_array() {
        return Err("Provider connected but did not return a valid editing response".into());
    }
    Ok("Connection verified".into())
}
#[tauri::command]
async fn assistant_edits(
    st: State<'_, Studio>,
    message: String,
    context: Value,
    project: Option<Project>,
) -> R<Value> {
    let mut p = project;
    let mut brief = if let Some(x) = &mut p {
        x.validate()?;
        let id = context["selected"].as_str().unwrap_or("");
        let lower = message.to_lowercase();
        if ["beat", "kick", "snare", "hi-hat", "downbeat"]
            .iter()
            .any(|word| lower.contains(word))
        {
            measure(&st, x, &[id.to_owned()]).await?
        }
        mortar_context::editorial::outline(x, id, context["frame"].as_i64().unwrap_or(0))
    } else {
        json!({"frame":context["frame"],"fps":context["fps"]})
    };
    brief["selection"] = context["selection"].clone();
    brief["selected"] = context["selected"].clone();
    brief["frame"] = context["frame"].clone();
    if let Some(history) = context["history"].as_array() {
        brief["history"] = json!(history.iter().rev().take(10).rev().collect::<Vec<_>>());
    }
    assistant::reason(
        &st.root,
        assistant::Settings::load(&st.root)?,
        message,
        brief,
        p.as_ref(),
    )
    .await
}
#[tauri::command]
async fn inspect_frame(st: State<'_, Studio>, id: String, at: f64, question: String) -> R<String> {
    assistant::vision(
        &st.root,
        &assistant::Settings::load(&st.root)?,
        frame(&st, &id, at).await?,
        &question,
    )
    .await
}
#[tauri::command]
async fn prepare_speech(st: State<'_, Studio>, app: AppHandle) -> R<()> {
    let s = assistant::Settings::load(&st.root)?;
    if s.managed || !s.speech_byok || s.speech == "local" {
        speech::prepare(&st, &app, &s.speech_model).await?;
    }
    Ok(())
}
async fn transcribe(
    st: &Studio,
    app: &AppHandle,
    s: &assistant::Settings,
    bytes: Vec<u8>,
) -> R<Value> {
    if s.managed || !s.speech_byok || s.speech == "local" {
        speech::words(st, app, &s.speech_model, bytes).await
    } else {
        assistant::speech(s, bytes, "audio/wav").await
    }
}
#[tauri::command]
async fn detect_beats(st: State<'_, Studio>, id: String, start: f64, duration: f64) -> R<Vec<f64>> {
    Ok(rhythm::beats(&st, &id, start, duration)
        .await?
        .iter()
        .map(|v| v.seconds)
        .collect())
}
#[tauri::command]
async fn align_audio(
    st: State<'_, Studio>,
    a: String,
    b: String,
    start_a: f64,
    start_b: f64,
    duration: f64,
) -> R<f64> {
    if !(0.5..=90.).contains(&duration)
        || ![start_a, start_b].iter().all(|v| v.is_finite() && *v >= 0.)
    {
        return Err("Invalid audio range".into());
    }
    let (a, b) = (st.source(&a)?, st.source(&b)?);
    tokio::task::spawn_blocking(move || {
        let a = mortar_codecs::pcm(&a, start_a, duration)?;
        let b = mortar_codecs::pcm(&b, start_b, duration)?;
        mortar_context::tracker::offset(&a, &b)
    })
    .await
    .map_err(msg)?
}
#[tauri::command]
async fn track_point(
    st: State<'_, Studio>,
    id: String,
    start: f64,
    frames: usize,
    step: f64,
    x: f32,
    y: f32,
) -> R<Vec<[f32; 3]>> {
    if !(1..=4096).contains(&frames)
        || !(0.00001..=4.).contains(&step)
        || !start.is_finite()
        || start < 0.
    {
        return Err("Track a continuous shot up to 4096 frames".into());
    }
    let path = st.source(&id)?;
    tokio::task::spawn_blocking(move || {
        let mut reader = mortar_codecs::Reader::open(&path)?;
        let mut tracker = None;
        let mut result = Vec::with_capacity(frames);
        for n in 0..frames {
            let frame = reader.at(start + step * n as f64)?;
            let w = 320usize;
            let h =
                ((frame.height() as usize * w / frame.width() as usize).clamp(32, 640)) as usize;
            let mut pixels = Vec::with_capacity(w * h);
            for b in 0..h {
                for a in 0..w {
                    let v = frame.get_pixel(
                        (a * frame.width() as usize / w) as u32,
                        (b * frame.height() as usize / h) as u32,
                    );
                    pixels.push(
                        ((v[0] as u32 * 54 + v[1] as u32 * 183 + v[2] as u32 * 19) >> 8) as u8,
                    );
                }
            }
            if tracker.is_none() {
                tracker = Some(mortar_context::tracker::Tracker::new(&pixels, w, x, y)?)
            }
            result.push(tracker.as_mut().unwrap().step(&pixels)?);
        }
        Ok(result)
    })
    .await
    .map_err(msg)?
}
#[tauri::command]
async fn sub_bass(st: State<'_, Studio>, id: String, start: f64, duration: f64) -> R<Vec<f32>> {
    if !start.is_finite() || start < 0. || !(0.00001..=600.).contains(&duration) {
        return Err("Select up to ten minutes of audio for sub-bass analysis".into());
    }
    let path = st.source(&id)?;
    tokio::task::spawn_blocking(move || {
        let mut envelope = rhythm::Bass::default();
        mortar_codecs::decode_pcm(&path, start, duration, |_, pcm| {
            envelope.push(pcm);
            Ok(())
        })?;
        Ok(envelope.finish())
    })
    .await
    .map_err(msg)?
}
#[tauri::command]
async fn classify_beats(
    st: State<'_, Studio>,
    id: String,
    start: f64,
    duration: f64,
    fps: f64,
) -> R<Vec<model::BeatMark>> {
    rhythm::marks(&st, &id, start, duration, fps).await
}
#[tauri::command]
async fn transcribe_clip(
    st: State<'_, Studio>,
    app: AppHandle,
    id: String,
    start: f64,
    duration: f64,
    local_only: Option<bool>,
) -> R<Value> {
    if start < 0. || duration <= 0. || duration > 86400. {
        return Err("Invalid speech range".into());
    }
    let mut s = assistant::Settings::load(&st.root)?;
    if local_only.unwrap_or(false) {
        s.speech_byok = false;
    }
    let source = st.source(&id)?;
    let mut words = vec![];
    let mut offset = 0.;
    while offset < duration {
        let bytes = if st.legacy() {
            output(
                &st.tools().await?.0,
                &args(&[
                    "-v",
                    "error",
                    "-ss",
                    &(start + offset).to_string(),
                    "-i",
                    source.to_str().ok_or("Invalid path")?,
                    "-t",
                    &(duration - offset).min(240.).to_string(),
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-f",
                    "wav",
                    "pipe:1",
                ]),
            )
            .await?
        } else {
            {
                let file = source.clone();
                tokio::task::spawn_blocking(move || {
                    let samples =
                        mortar_codecs::pcm(&file, start + offset, (duration - offset).min(240.))?;
                    let mut data = Vec::with_capacity(samples.len() / 3 + 44);
                    let len = (samples.len() / 6 * 2) as u32;
                    data.extend(b"RIFF");
                    data.extend((36 + len).to_le_bytes());
                    data.extend(b"WAVEfmt ");
                    for n in [16u32, 65537, 16000, 32000, 16 << 16 | 2] {
                        data.extend(n.to_le_bytes())
                    }
                    data.extend(b"data");
                    data.extend(len.to_le_bytes());
                    for block in samples.chunks_exact(6) {
                        data.extend(
                            ((block.iter().sum::<f32>() / 6. * 32767.) as i16).to_le_bytes(),
                        )
                    }
                    R::Ok(data)
                })
                .await
                .map_err(msg)??
            }
        };
        for w in transcribe(&st, &app, &s, bytes)
            .await?
            .as_array()
            .ok_or("No word timestamps")?
        {
            words.push(json!({"word":w["word"],"start":w["start"].as_f64().unwrap_or(0.)+offset,"end":w["end"].as_f64().unwrap_or(0.)+offset}))
        }
        offset += 240.;
    }
    let _guard = st.save.lock().await;
    assistant::store_transcript(&st, &id, &words, start, duration)?;
    Ok(json!(words))
}
#[tauri::command]
async fn dictate(st: State<'_, Studio>, app: AppHandle, bytes: Vec<u8>) -> R<Value> {
    if bytes.len() > 12_000_000 {
        return Err("Recording too long".into());
    }
    transcribe(&st, &app, &assistant::Settings::load(&st.root)?, bytes).await
}
#[tauri::command]
async fn demo_media(st: State<'_, Studio>) -> R<Vec<Asset>> {
    let mut cancel = example_cancel().subscribe();
    tokio::select! {result=prepare_example(&st)=>result,_=cancel.changed()=>Err("Example setup cancelled".into())}
}
fn example_cancel() -> &'static tokio::sync::watch::Sender<u64> {
    static CANCEL: std::sync::OnceLock<tokio::sync::watch::Sender<u64>> =
        std::sync::OnceLock::new();
    CANCEL.get_or_init(|| tokio::sync::watch::channel(0).0)
}
#[tauri::command]
fn cancel_example() {
    example_cancel().send_modify(|n| *n = n.wrapping_add(1));
}
async fn prepare_example(st: &Studio) -> R<Vec<Asset>> {
    if st.legacy() {
        st.tools().await?;
    }
    let tmp = tempfile::tempdir_in(&st.root).map_err(msg)?;
    let mut v = vec![];
    for (name, b) in [
        (
            "Traverse.mp4",
            &include_bytes!("../../examples/lunar-study/traverse.mp4")[..],
        ),
        (
            "Surface portrait.jpg",
            &include_bytes!("../../examples/lunar-study/portrait.jpg")[..],
        ),
        (
            "Rover survey.jpg",
            &include_bytes!("../../examples/lunar-study/rover.jpg")[..],
        ),
        (
            "Field tone.wav",
            &include_bytes!("../../examples/lunar-study/room-tone.wav")[..],
        ),
    ] {
        let p = tmp.path().join(name);
        std::fs::write(&p, b).map_err(msg)?;
        lifecycle::progress(format!("Opening example media: {name}"));
        v.push(
            tokio::time::timeout(
                std::time::Duration::from_secs(90),
                media::ingest_legacy(st, &p, name),
            )
            .await
            .map_err(|_| format!("Example media timed out: {name}"))??,
        )
    }
    Ok(v)
}
#[tauri::command]
async fn project_file(
    app: AppHandle,
    st: State<'_, Studio>,
    save: Option<Project>,
    save_as: Option<bool>,
) -> R<Option<Value>> {
    let directory = projects::documents(&app)?;
    if let Some(p) = save {
        p.validate()?;
        let id = p
            .project_id
            .as_deref()
            .filter(|id| model::valid_id(id))
            .ok_or("Missing project ID")?;
        let linked = if save_as.unwrap_or(false) {
            None
        } else {
            projects::destination(&st, id)?
        };
        let path = if let Some(path) = linked {
            path
        } else {
            let Some(dest) = rfd::AsyncFileDialog::new()
                .set_directory(&directory)
                .set_file_name(projects::filename(&p.name))
                .add_filter("Mortar project", &["mortar"])
                .save_file()
                .await
            else {
                return Ok(None);
            };
            dest.path().to_owned()
        };
        if !projects::is_document(&path) {
            return Err("Choose a .mortar filename".into());
        }
        let bytes = serde_json::to_vec_pretty(&p).map_err(msg)?;
        atomic(&path, &bytes)?;
        projects::bind(&st, id, &path, &bytes)?;
        return Ok(Some(
            json!({"path":path,"name":path.file_name().and_then(|v|v.to_str())}),
        ));
    }
    let Some(src) = rfd::AsyncFileDialog::new()
        .set_directory(directory)
        .add_filter("Mortar project", &["mortar", "json"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let bytes = std::fs::read(src.path()).map_err(msg)?;
    let mut p: Value = serde_json::from_slice(&bytes).map_err(msg)?;
    if p.get("project").is_some() {
        p = p["project"].take()
    }
    if p["schemaVersion"].is_null() {
        file_backup(src.path())?;
    }
    if p["version"] == 1 {
        let mut assets = vec![];
        for a in p["assets"].as_array().ok_or("Missing media library")? {
            let id = a["id"].as_str().ok_or("Missing asset ID")?;
            if !model::valid_id(id) {
                return Err("Invalid asset ID".into());
            }
            let folder = src
                .path()
                .parent()
                .unwrap_or(Path::new("."))
                .join("assets")
                .join(id);
            let original = std::fs::read_dir(folder)
                .ok()
                .into_iter()
                .flatten()
                .filter_map(Result::ok)
                .find(|f| f.path().file_stem().is_some_and(|n| n == "source"))
                .map(|f| f.path());
            let path = if let Some(p) = original {
                p
            } else {
                rfd::AsyncFileDialog::new()
                    .set_title(format!(
                        "Locate missing original: {}",
                        a["name"].as_str().unwrap_or(id)
                    ))
                    .pick_file()
                    .await
                    .ok_or("Media relink cancelled")?
                    .path()
                    .to_owned()
            };
            let mut copy = media::ingest_legacy(&st, &path, id).await?;
            copy.name = a["name"].as_str().unwrap_or("Media").to_owned();
            assets.push(json!({"old":id,"asset":copy}));
        }
        p["migrationAssets"] = json!(assets)
    } else {
        let doc: Project = serde_json::from_value(p.clone()).map_err(msg)?;
        doc.validate()?;
        if projects::is_document(src.path()) {
            if let Some(id) = doc.project_id.as_deref() {
                projects::bind(&st, id, src.path(), &bytes)?;
            }
        }
    }
    Ok(Some(p))
}
fn file_backup(path: &Path) -> R<()> {
    let mut name = path.as_os_str().to_owned();
    name.push(".pre-v04.bak");
    let backup = PathBuf::from(name);
    if !backup.exists() {
        let mut temp =
            tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid project path")?)
                .map_err(msg)?;
        std::io::copy(
            &mut std::fs::File::open(path).map_err(msg)?,
            temp.as_file_mut(),
        )
        .map_err(msg)?;
        temp.persist_noclobber(backup).map_err(msg)?;
    }
    Ok(())
}
#[tauri::command]
fn editor_fullscreen(window: tauri::WebviewWindow, enabled: Option<bool>) -> R<()> {
    let value = match enabled {
        Some(v) => v,
        None => !window.is_fullscreen().map_err(msg)?,
    };
    window.set_fullscreen(value).map_err(msg)
}
fn main() {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--inspect-draft-frame"))
    {
        if native::frame_pipe().is_err() {
            std::process::exit(1)
        }
        return;
    }
    if !matches!(updates::startup(), Ok(false)) {
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_focus();
            }
        }))
        .on_window_event(lifecycle::window_event)
        .setup(|app| {
            lifecycle::register(app.handle().clone());
            discord::init();
            // A disconnected Documents folder must not block editor startup.
            if let Err(e) = projects::documents(app.handle()) {
                eprintln!("Mortar Projects folder unavailable: {e}");
            }
            let root = std::env::var_os("MORTAR_DATA_DIR")
                .map(PathBuf::from)
                .unwrap_or(app.path().app_local_data_dir()?);
            std::fs::create_dir_all(root.join("assets"))?;
            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("main") {
                updates::bust_cache(&w, &root);
            }
            app.manage(Editor::default());
            app.manage(Studio {
                root,
                install: Mutex::new(()),
                save: Mutex::new(()),
                render: Mutex::new(()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            discord::presence,
            editor_fullscreen,
            legacy_media,
            native::preview::preview_pool,
            native::preview::scrub_source,
            native::preview::scrub_glyphs,
            native::preview::preview_frame,
            native::preview::preview_frame_nv12,
            native::preview::sync_preview_project,
            native::preview::idle::idle_preview,
            native::preview::idle::cancel_idle,
            native::preview::preview_metrics,
            native::graphics_driver,
            native::index_shots,
            template_video,
            template_file,
            native::cancel_export,
            webm::webm_pull,
            webm::webm_packets,
            looks::match_grade,
            looks::match_shots,
            native::local_words,
            presets::import_preset,
            presets::export_preset,
            looks::export_grade,
            master_audio,
            timeline_command,
            engine_commands,
            execute_edit,
            director,
            load_project,
            save_project,
            choose_media,
            import_media,
            waves::waveform_detail,
            media_paths,
            prepare_scrub,
            build_proxy,
            lifecycle::set_dirty,
            cancel_example,
            updates::app_version,
            updates::app_installation,
            updates::project_title,
            updates::open_release,
            updates::check_update,
            updates::install_update,
            updates::apply_update,
            looks::look_grid,
            looks::import_look,
            fonts::title_image,
            fonts::font_catalog,
            fonts::font_file,
            fonts::import_font,
            waveform_peaks,
            extract_frame,
            probe_media,
            choose_export,
            export_project,
            projects::project_link,
            projects::recent_projects,
            projects::recent_project,
            projects::relink_asset,
            projects::portable_project,
            projects::reverse_media,
            projects::ramp_audio,
            projects::normal_gain,
            cloud::review_cut,
            cloud::cloud_login,
            interchange_file,
            cloud::cloud_logout,
            cloud::cloud_balance,
            get_settings,
            set_settings,
            test_provider,
            assistant_edits,
            inspect_frame,
            align_audio,
            track_point,
            sub_bass,
            transcribe_clip,
            detect_beats,
            classify_beats,
            dictate,
            prepare_speech,
            demo_media,
            project_file
        ])
        .run(tauri::generate_context!())
        .expect("Start Mortar")
}

#[cfg(test)]
mod tests;

#[tauri::command]
async fn template_video(
    st: State<'_, Studio>,
    id: String,
    fps: f64,
    include_beats: bool,
) -> R<Value> {
    let src = st.source(&id)?;
    let info = mortar_codecs::inspect(&src)?;
    let rows = native::index_shots(st.clone(), id.clone(), fps, false, None).await?;
    let beats = if include_beats && info.audio {
        rhythm::marks(&st, &id, 0., info.seconds, fps).await?
    } else {
        vec![]
    };
    mortar_context::template::plan(fps, &rows, &beats)
}
#[tauri::command]
async fn template_file(plan: Option<Value>) -> R<Option<Value>> {
    let picker = rfd::AsyncFileDialog::new().add_filter("Mortar template", &["mortar-template"]);
    if let Some(v) = plan {
        let Some(f) = picker
            .set_file_name("Edit.mortar-template")
            .save_file()
            .await
        else {
            return Ok(None);
        };
        let bytes = serde_json::to_vec_pretty(&v).map_err(msg)?;
        if bytes.len() > 8 << 20 || f.path().extension().is_none_or(|s| s != "mortar-template") {
            return Err("Choose a .mortar-template under 8 MB".into());
        }
        atomic(f.path(), &bytes)?;
        return Ok(Some(v));
    }
    let Some(f) = picker.pick_file().await else {
        return Ok(None);
    };
    if f.path().metadata().map_err(msg)?.len() > 8 << 20 {
        return Err("Template exceeds 8 MB".into());
    }
    Ok(Some(serde_json::from_slice(&f.read().await).map_err(msg)?))
}

#[tauri::command]
async fn build_proxy(st: State<'_, Studio>, id: String, mode: String, fps: f64) -> R<()> {
    if !(1.0..=120.).contains(&fps) {
        return Err("Unsupported proxy frame rate".into());
    }
    let div = match mode.as_str() {
        "half" => 2,
        "quarter" => 4,
        _ => return Err("Choose half or quarter resolution".into()),
    };
    static ONE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let _permit = ONE.acquire().await.map_err(msg)?;
    let dir = st.dir(&id)?;
    let interval = if div == 4 { 1 } else { 3 };
    let target = dir.join(format!("scrub-v2-{mode}-{fps}.mp4"));
    if target.is_file() {
        return Ok(());
    }
    let src = st.source(&id)?;
    tokio::task::spawn_blocking(move || -> R<()> {
        let info = mortar_codecs::inspect(&src)?;
        if info.still || info.width == 0 || !(0.001..=86400.).contains(&info.seconds) {
            return Err("Choose video to create a proxy".into());
        }
        let w = (info.width / div / 4 * 4).max(4);
        let h = (info.height / div / 2 * 2).max(2);
        let tmp = tempfile::Builder::new()
            .suffix(".mp4")
            .tempfile_in(&dir)
            .map_err(msg)?
            .into_temp_path();
        let encode = |hw: bool| -> R<()> {
            let mut source = mortar_codecs::Reader::open(&src)?;
            let mut writer = if hw {
                Ok(mortar_codecs::Writer::scrub(&tmp, w, h, fps, interval)?)
            } else {
                Err(mortar_codecs::software::Writer::new(&tmp, w, h, fps)?
                    .key_interval(interval as usize))
            };
            for i in 0..(info.seconds * fps).floor().max(1.) as usize {
                let pic = source.at(i as f64 / fps)?;
                let rgb = image::DynamicImage::ImageRgba8(image::imageops::thumbnail(pic, w, h))
                    .to_rgb8();
                match &mut writer {
                    Ok(v) => v.frame(&rgb, &[])?,
                    Err(v) => v.frame(&rgb, &[])?,
                }
            }
            match writer {
                Ok(v) => v.finish()?,
                Err(v) => v.finish()?,
            };
            let probe = mortar_codecs::inspect(&tmp)?;
            if (probe.width, probe.height) != (w, h) {
                return Err("Invalid proxy dimensions".into());
            }
            Ok(())
        };
        encode(true).or_else(|_| encode(false))?;
        tmp.persist(&target).map_err(msg)?;
        Ok(())
    })
    .await
    .map_err(msg)?
}
