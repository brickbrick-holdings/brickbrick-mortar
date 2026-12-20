use crate::{
    media::{self, atomic, msg, Studio, R},
    model::{valid_id, Asset, Clip, Project},
};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::State;
pub fn remember(st: &Studio, p: &Project) -> R<()> {
    if let Some(id) = &p.project_id {
        if !valid_id(id) {
            return Err("Invalid project ID".into());
        }
        let folder = st.root.join("projects");
        std::fs::create_dir_all(&folder).map_err(msg)?;
        atomic(
            &folder.join(format!("{id}.mortar")),
            &serde_json::to_vec(p).map_err(msg)?,
        )?
    }
    Ok(())
}
#[tauri::command]
pub async fn recent_projects(st: State<'_, Studio>) -> R<Vec<Value>> {
    let dir = st.root.join("projects");
    let mut rows = vec![];
    if dir.is_dir() {
        for entry in std::fs::read_dir(dir).map_err(msg)?.filter_map(Result::ok) {
            let p = entry.path();
            if p.extension().is_some_and(|x| x == "mortar") {
                let v: Value =
                    serde_json::from_slice(&std::fs::read(&p).map_err(msg)?).map_err(msg)?;
                rows.push((
                    entry.metadata().map_err(msg)?.modified().map_err(msg)?,
                    json!({"id":v["projectId"],"name":v["name"]}),
                ))
            }
        }
    }
    rows.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(rows.into_iter().map(|v| v.1).collect())
}
#[tauri::command]
pub async fn recent_project(st: State<'_, Studio>, id: String) -> R<Project> {
    if !valid_id(&id) {
        return Err("Invalid project ID".into());
    }
    let p: Project = serde_json::from_slice(
        &std::fs::read(st.root.join("projects").join(format!("{id}.mortar"))).map_err(msg)?,
    )
    .map_err(msg)?;
    p.validate()?;
    Ok(p)
}
#[tauri::command]
pub async fn relink_asset(st: State<'_, Studio>, asset: Asset) -> R<Asset> {
    let path = rfd::AsyncFileDialog::new()
        .set_title(format!("Missing media: locate {}", asset.name))
        .pick_file()
        .await
        .ok_or("Missing media relink cancelled")?;
    let mut a = media::ingest(&st, path.path()).await?;
    if a.kind != asset.kind
        || a.has_audio != asset.has_audio
        || a.duration_sec + 0.001 < asset.duration_sec
    {
        return Err(
            "Choose the original file or compatible media of at least the same length".into(),
        );
    }
    a.name = asset.name;
    Ok(a)
}
#[tauri::command]
pub async fn portable_project(st: State<'_, Studio>, save: Option<Project>) -> R<Option<Project>> {
    if let Some(p) = save {
        let Some(path) = rfd::AsyncFileDialog::new()
            .set_file_name("sequence.mortar.zip")
            .add_filter("Mortar portable project", &["zip"])
            .save_file()
            .await
        else {
            return Ok(None);
        };
        pack(&st, &p, path.path())?;
        return Ok(None);
    }
    let Some(path) = rfd::AsyncFileDialog::new()
        .add_filter("Mortar portable project", &["zip"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    unpack(&st, path.path()).await.map(Some)
}
fn resources(p: &Project) -> std::collections::BTreeSet<(String, String)> {
    fn visit(
        tracks: &[crate::model::Track],
        out: &mut std::collections::BTreeSet<(String, String)>,
    ) {
        for t in tracks {
            for c in &t.clips {
                if let Some(id) = c
                    .font_id
                    .strip_prefix("import-")
                    .filter(|s| crate::looks::is_hash(s))
                {
                    out.insert(("fonts".into(), format!("{id}.ttf")));
                }
                if crate::looks::is_hash(&c.look) {
                    out.insert(("looks".into(), format!("{}.cube", c.look)));
                }
                if let Some(group) = &c.compound {
                    visit(&group.tracks, out)
                }
            }
        }
    }
    let mut out = std::collections::BTreeSet::new();
    visit(&p.tracks, &mut out);
    out
}
pub fn pack(st: &Studio, p: &Project, path: &Path) -> R<()> {
    p.validate()?;
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing directory")?).map_err(msg)?;
    {
        let mut zip = zip::ZipWriter::new(file.as_file_mut());
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored)
            .large_file(true);
        zip.start_file("project.mortar", options).map_err(msg)?;
        zip.write_all(&serde_json::to_vec(p).map_err(msg)?)
            .map_err(msg)?;
        let mut media = serde_json::Map::new();
        for asset in &p.assets {
            let src = st.source(&asset.id)?;
            let ext = src
                .extension()
                .and_then(|e| e.to_str())
                .ok_or("Invalid original")?;
            let name = format!("assets/{}/source.{ext}", asset.id);
            media.insert(asset.id.clone(), json!(ext));
            zip.start_file(name, options).map_err(msg)?;
            std::io::copy(&mut std::fs::File::open(src).map_err(msg)?, &mut zip).map_err(msg)?;
        }
        for (dir, name) in resources(p) {
            zip.start_file(format!("{dir}/{name}"), options)
                .map_err(msg)?;
            let mut f = std::fs::File::open(st.root.join(dir).join(name)).map_err(msg)?;
            std::io::copy(&mut f, &mut zip).map_err(msg)?;
        }
        zip.start_file("media.json", options).map_err(msg)?;
        zip.write_all(&serde_json::to_vec(&media).map_err(msg)?)
            .map_err(msg)?;
        zip.finish().map_err(msg)?;
    }
    file.persist(path).map_err(msg)?;
    Ok(())
}
pub async fn unpack(st: &Studio, path: &Path) -> R<Project> {
    let tmp = tempfile::tempdir_in(&st.root).map_err(msg)?;
    let mut zip = zip::ZipArchive::new(std::fs::File::open(path).map_err(msg)?).map_err(msg)?;
    let mut p: Project = {
        let e = zip.by_name("project.mortar").map_err(msg)?;
        serde_json::from_reader(e.take(64 << 20)).map_err(msg)?
    };
    p.validate()?;
    for (dir, name) in resources(&p) {
        use sha2::{Digest, Sha256};
        let entry = zip.by_name(&format!("{dir}/{name}")).map_err(msg)?;
        if entry.size() > 32 << 20 {
            return Err("Project resource exceeds 32 MB".into());
        }
        let mut bytes = Vec::new();
        entry
            .take((32 << 20) + 1)
            .read_to_end(&mut bytes)
            .map_err(msg)?;
        if !name.starts_with(&hex::encode(Sha256::digest(&bytes))) {
            return Err("Project resource checksum mismatch".into());
        }
        if dir == "looks" {
            crate::looks::install(&st.root, &bytes)?;
        } else {
            crate::fonts::import(&st.root, bytes)?;
        }
    }
    let files: Value =
        serde_json::from_reader(zip.by_name("media.json").map_err(msg)?.take(8 << 20))
            .map_err(msg)?;
    let mut map = std::collections::HashMap::new();
    for a in &mut p.assets {
        let ext = files[&a.id]
            .as_str()
            .ok_or("Missing media manifest entry")?;
        if ![
            "mp4", "mov", "mkv", "webm", "mp3", "wav", "ogg", "m4a", "flac", "jpg", "jpeg", "png",
            "webp",
        ]
        .contains(&ext)
        {
            return Err("Unsupported archive format".into());
        }
        let source = tmp.path().join(format!("{}.{}", a.id, ext));
        {
            let mut entry = zip
                .by_name(&format!("assets/{}/source.{ext}", a.id))
                .map_err(msg)?;
            if entry.compression() != zip::CompressionMethod::Stored {
                return Err("Expected stored original media".into());
            }
            std::io::copy(
                &mut entry,
                &mut std::fs::File::create(&source).map_err(msg)?,
            )
            .map_err(msg)?;
        }
        let mut imported = media::ingest(st, &source).await?;
        imported.name = a.name.clone();
        map.insert(a.id.clone(), imported.id.clone());
        *a = imported
    }
    fn remap(c: &mut Clip, map: &std::collections::HashMap<String, String>) {
        if let Some(v) = &c.asset_id {
            c.asset_id = map.get(v).cloned()
        }
        if let Some(comp) = &mut c.compound {
            for t in &mut comp.tracks {
                for c in &mut t.clips {
                    remap(c, map)
                }
            }
        }
    }
    for t in &mut p.tracks {
        for c in &mut t.clips {
            remap(c, &map)
        }
    }
    p.project_id = Some(uuid::Uuid::new_v4().to_string());
    p.validate()?;
    Ok(p)
}
#[tauri::command]
pub async fn reverse_media(
    st: State<'_, Studio>,
    app: tauri::AppHandle,
    id: String,
    start: f64,
    duration: f64,
    audio: bool,
) -> R<PathBuf> {
    use tauri::Manager;
    if !start.is_finite()
        || !duration.is_finite()
        || start < 0.
        || duration <= 0.
        || duration > 86400.
    {
        return Err("Invalid reverse range".into());
    }
    let dir = st.dir(&id)?;
    if audio && !st.legacy() {
        let dst = dir.join(format!(
            "reverse-{:x}-{:x}.wav",
            start.to_bits(),
            duration.to_bits()
        ));
        if !dst.exists() {
            let input = st.source(&id)?;
            let output = dst.clone();
            tokio::task::spawn_blocking(move || {
                let temp = tempfile::NamedTempFile::new_in(dir).map_err(msg)?;
                mortar_codecs::float_wave(&input, temp.path(), start, duration, true)?;
                temp.persist(output).map_err(msg)?;
                R::Ok(())
            })
            .await
            .map_err(msg)??;
        }
        app.asset_protocol_scope().allow_file(&dst).map_err(msg)?;
        return Ok(dst);
    }
    let dst = dir.join(format!(
        "reverse-{:x}-{:x}-{}.{}",
        start.to_bits(),
        duration.to_bits(),
        audio,
        if audio { "m4a" } else { "mp4" }
    ));
    if !dst.exists() {
        let ff = st.tools().await?.0;
        let source = st.source(&id)?;
        let temp = tempfile::Builder::new()
            .suffix(if audio { ".m4a" } else { ".mp4" })
            .tempfile_in(&dir)
            .map_err(msg)?
            .into_temp_path();
        // Read the source backwards in short chunks so the reverse filter has bounded memory.
        let parts = tempfile::tempdir_in(&dir).map_err(msg)?;
        let mut left = duration;
        let mut names = String::new();
        let mut n = 0;
        while left > 0.00001 {
            let piece = left.min(8.);
            left -= piece;
            let name = format!("part{n}.{}", if audio { "m4a" } else { "mp4" });
            let mut args = media::args(&[
                "-v",
                "error",
                "-y",
                "-ss",
                &(start + left).to_string(),
                "-t",
                &piece.to_string(),
                "-i",
                source.to_str().ok_or("Invalid source")?,
            ]);
            if audio {
                args.extend(media::args(&["-vn", "-af", "areverse", "-c:a", "alac"]))
            } else {
                args.extend(media::args(&["-an","-vf","scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2,reverse","-c:v","libx264","-preset","veryfast","-pix_fmt","yuv420p"]))
            }
            args.push(parts.path().join(&name).to_string_lossy().into_owned());
            media::output(&ff, &args).await?;
            names.push_str(&format!("file '{name}'\n"));
            n += 1
        }
        let list = parts.path().join("parts.txt");
        std::fs::write(&list, names).map_err(msg)?;
        let mut args = media::args(&[
            "-v",
            "error",
            "-y",
            "-f",
            "concat",
            "-safe",
            "1",
            "-i",
            list.to_str().unwrap(),
        ]);
        args.extend(if audio {
            media::args(&["-c:a", "aac"])
        } else {
            media::args(&["-c:v", "copy"])
        });
        args.push(temp.to_string_lossy().into_owned());
        media::output(&ff, &args).await?;
        temp.persist(&dst).map_err(msg)?;
    }
    app.asset_protocol_scope().allow_file(&dst).map_err(msg)?;
    Ok(dst)
}

#[tauri::command]
pub async fn normal_gain(
    st: State<'_, Studio>,
    id: String,
    start: f64,
    duration: f64,
    fill: String,
    pan: f64,
) -> R<f64> {
    if !start.is_finite()
        || !duration.is_finite()
        || start < 0.
        || duration <= 0.
        || duration > 86400.
        || !(-1.0..=1.0).contains(&pan)
    {
        return Err("Invalid audio range".into());
    }
    let file = st.source(&id)?;
    tokio::task::spawn_blocking(move || {
        let mut peak = 0f64;
        mortar_codecs::decode_pcm(&file, start, duration, |_, pcm| {
            for pair in pcm.chunks_exact(2) {
                let (a, b) = (pair[0] as f64, pair[1] as f64);
                let (l, r) = match fill.as_str() {
                    "stereo" => (a, b),
                    "mono" => ((a + b) * 0.5, (a + b) * 0.5),
                    "leftFromRight" => (b, b),
                    "rightFromLeft" => (a, a),
                    _ => return Err("Invalid channel fill".into()),
                };
                peak = peak
                    .max(l.abs() * (1. - pan.max(0.)))
                    .max(r.abs() * (1. + pan.min(0.)));
            }
            Ok(())
        })?;
        let db = 20. * peak.log10();
        if db < -90. {
            return Err("The clip is silent".into());
        }
        Ok((-1. - db).clamp(-24., 24.))
    })
    .await
    .map_err(msg)?
}

// The only source of a document path is a native picker. Never use a path
// supplied by a project, its media, the assistant, or a webview argument.
pub fn documents(app: &tauri::AppHandle) -> R<PathBuf> {
    use tauri::Manager;
    let path = app
        .path()
        .document_dir()
        .map_err(msg)?
        .join("Mortar Projects");
    std::fs::create_dir_all(&path).map_err(msg)?;
    Ok(path)
}

pub fn filename(name: &str) -> String {
    let stem: String = name
        .chars()
        .take(96)
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let stem = stem.trim_matches([' ', '.']);
    let base = stem
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (base.len() == 4
            && (base.starts_with("COM") || base.starts_with("LPT"))
            && base.ends_with(|c: char| c.is_ascii_digit()));
    if stem.is_empty() {
        "Untitled.mortar".into()
    } else if reserved {
        format!("_{stem}.mortar")
    } else {
        format!("{stem}.mortar")
    }
}
#[derive(serde::Serialize, serde::Deserialize)]
pub struct Link {
    pub path: PathBuf,
    hash: String,
}
fn sidecar(st: &Studio, id: &str) -> R<PathBuf> {
    if !valid_id(id) {
        return Err("Invalid project ID".into());
    }
    Ok(st.root.join("projects").join(format!("{id}.link")))
}
fn digest(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn read_link(st: &Studio, id: &str) -> R<Option<Link>> {
    let p = sidecar(st, id)?;
    if !p.try_exists().map_err(msg)? {
        return Ok(None);
    }
    let link: Link = serde_json::from_slice(&std::fs::read(p).map_err(msg)?).map_err(msg)?;
    if !link.path.is_absolute() || !is_document(&link.path) {
        return Err("Invalid file link. Use Save As.".into());
    }
    Ok(Some(link))
}
pub fn is_document(path: &Path) -> bool {
    path.extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("mortar"))
}
pub fn bind(st: &Studio, id: &str, path: &Path, bytes: &[u8]) -> R<()> {
    let p = sidecar(st, id)?;
    std::fs::create_dir_all(st.root.join("projects")).map_err(msg)?;
    atomic(
        &p,
        &serde_json::to_vec(&Link {
            path: path.into(),
            hash: digest(bytes),
        })
        .map_err(msg)?,
    )
}
pub fn destination(st: &Studio, id: &str) -> R<Option<PathBuf>> {
    let Some(link) = read_link(st, id)? else {
        return Ok(None);
    };
    if !link.path.is_file() {
        return Ok(None);
    }
    if digest(&std::fs::read(&link.path).map_err(msg)?) != link.hash {
        return Err("This file changed on disk. Reopen it or use Save As.".into());
    }
    Ok(Some(link.path))
}
#[tauri::command]
pub async fn project_link(st: State<'_, Studio>, project: Project) -> R<Option<Value>> {
    let Some(id) = project.project_id.as_deref() else {
        return Ok(None);
    };
    let Some(link) = read_link(&st, id)? else {
        return Ok(None);
    };
    let clean = std::fs::read(&link.path).ok().is_some_and(|b| {
        digest(&b) == link.hash
            && serde_json::from_slice::<Project>(&b)
                .ok()
                .is_some_and(|doc| {
                    serde_json::to_value(doc).ok() == serde_json::to_value(&project).ok()
                })
    });
    Ok(Some(json!({"path":link.path,"clean":clean})))
}

#[test]
fn document_names() {
    assert_eq!(filename(".. .."), "Untitled.mortar");
    assert_eq!(filename(" LPT1. "), "_LPT1.mortar");
    assert_eq!(filename("1/2:3?"), "1_2_3_.mortar");
}

/// Cache only the clock-mapped source. The live mixer still owns gain, pan,
/// fades and processing. The export bus supplies the same WSOLA grain offsets.
#[tauri::command]
pub async fn ramp_audio(
    st: State<'_, Studio>,
    app: tauri::AppHandle,
    mut project: Project,
    clip_id: String,
) -> R<PathBuf> {
    use sha2::{Digest, Sha256};
    use tauri::Manager;
    project.validate()?;
    let mut track = project
        .tracks
        .iter()
        .find(|t| t.kind == "audio" && t.clips.iter().any(|c| c.id == clip_id))
        .ok_or("Missing audio track")?
        .clone();
    track.clips.retain(|c| c.id == clip_id);
    let c = &mut track.clips[0];
    let id = c.asset_id.as_ref().ok_or("Missing audio source")?;
    let dir = st.dir(id)?;
    let input = st.source(id)?;
    c.curves.retain(|k, _| k == "speed");
    let frames = c.duration;
    if frames <= 0 || frames as f64 > project.fps * 7200. || !c.curves.contains_key("speed") {
        return Err("Invalid speed ramp".into());
    }
    let key = Sha256::digest(
        serde_json::to_vec(&(
            project.fps,
            c.duration,
            c.speed,
            c.source_in,
            c.reverse,
            c.maintain_pitch,
            &c.curves,
        ))
        .map_err(msg)?,
    );
    let dst = dir.join(format!("speed-v1-{}.wav", hex::encode(key)));
    if !dst.is_file() {
        c.start = 0;
        c.fade_in = 0;
        c.fade_out = 0;
        c.gain_db = 0.;
        c.pan = 0.;
        c.keys.clear();
        c.isolation = None;
        c.voice_master = None;
        c.fill = "stereo".into();
        c.disabled = false;
        track.muted = false;
        track.solo = false;
        track.mix = Default::default();
        project.tracks = vec![track];
        project.transitions.clear();
        project.master = Default::default();
        let output = dst.clone();
        tokio::task::spawn_blocking(move || {
            let tmp = tempfile::NamedTempFile::new_in(dir).map_err(msg)?;
            let mut bus = mortar_context::audio::Bus::default();
            mortar_codecs::write_blocks(tmp.path(), frames, |f| {
                bus.mix(|_| Ok(input.clone()), &project, f)
            })?;
            if !output.is_file() {
                tmp.persist(output).map_err(msg)?;
            }
            R::Ok(())
        })
        .await
        .map_err(msg)??;
    }
    app.asset_protocol_scope().allow_file(&dst).map_err(msg)?;
    Ok(dst)
}
