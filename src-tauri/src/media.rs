use crate::lifecycle::MediaChild;
use crate::model::{valid_id, Asset};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{io::AsyncReadExt, process::Command, sync::Mutex};
use uuid::Uuid;
pub type R<T> = Result<T, String>;
pub fn msg(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub struct Studio {
    pub root: PathBuf,
    pub install: Mutex<()>,
    pub save: Mutex<()>,
    pub render: Mutex<()>,
}
const ARCHIVE: &str = "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip";
const HASH: &str = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd";
pub fn cmd(file: &Path) -> Command {
    let mut c = Command::new(file);
    c.kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x08000000);
    c
}
pub async fn output(file: &Path, args: &[String]) -> R<Vec<u8>> {
    let o = cmd(file).args(args).tracked_output().await.map_err(msg)?;
    if !o.status.success() {
        return Err(String::from_utf8_lossy(&o.stderr)
            .chars()
            .rev()
            .take(1600)
            .collect::<String>()
            .chars()
            .rev()
            .collect());
    }
    Ok(o.stdout)
}
pub fn args(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}
#[cfg(not(windows))]
pub fn executable(name: &str) -> R<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .chain(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from))
        .filter(|p| p.is_absolute())
        .map(|p| p.join(name))
        .find(|p| p.is_file())
        .ok_or_else(|| format!("Install {name} and retry"))
}
impl Studio {
    pub fn legacy(&self) -> bool {
        self.root.join("legacy.enabled").is_file()
    }
    fn require_legacy(&self) -> R<()> {
        if self.legacy() {
            Ok(())
        } else {
            Err("This format needs the optional FFmpeg compatibility mode in Settings.".into())
        }
    }

    #[cfg(not(windows))]
    pub async fn tools(&self) -> R<(PathBuf, PathBuf)> {
        self.require_legacy()?;
        Ok((executable("ffmpeg")?, executable("ffprobe")?))
    }
    #[cfg(windows)]
    pub async fn tools(&self) -> R<(PathBuf, PathBuf)> {
        self.require_legacy()?;
        let _lock = self.install.lock().await;
        let cache = self.root.join("tools/ffmpeg-9.1");
        let pair = |dir: &Path| (dir.join("ffmpeg.exe"), dir.join("ffprobe.exe"));
        for d in [
            std::env::current_exe()
                .map_err(msg)?
                .parent()
                .unwrap()
                .join("media-tools"),
            cache.clone(),
        ] {
            let (a, b) = pair(&d);
            if a.is_file() && b.is_file() {
                return Ok((a, b));
            }
        }
        let parent = cache.parent().unwrap();
        std::fs::create_dir_all(parent).map_err(msg)?;
        let tmp = tempfile::tempdir_in(parent).map_err(msg)?;
        let archive = tmp.path().join("tools.zip");
        crate::lifecycle::progress("Connecting to the FFmpeg download");
        let mut stream = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(12))
            .read_timeout(std::time::Duration::from_secs(25))
            .timeout(std::time::Duration::from_secs(600))
            .build()
            .map_err(msg)?
            .get(ARCHIVE)
            .send()
            .await
            .map_err(msg)?
            .error_for_status()
            .map_err(msg)?;
        let mut hash = Sha256::new();
        let mut out = std::fs::File::create(&archive).map_err(msg)?;
        let total = stream.content_length();
        let mut downloaded = 0u64;
        let mut reported = u64::MAX;
        while let Some(chunk) = stream.chunk().await.map_err(msg)? {
            downloaded += chunk.len() as u64;
            let mb = downloaded / 1_000_000;
            if mb != reported {
                reported = mb;
                crate::lifecycle::progress(match total {
                    Some(t) => format!("Downloading FFmpeg ({mb} / {} MB)", t.div_ceil(1_000_000)),
                    None => format!("Downloading FFmpeg ({mb} MB)"),
                });
            }
            hash.update(&chunk);
            out.write_all(&chunk).map_err(msg)?
        }
        drop(out);
        crate::lifecycle::progress("Verifying FFmpeg SHA-256");
        if hex::encode(hash.finalize()) != HASH {
            return Err("Media tool checksum mismatch".into());
        }
        let bin = tmp.path().join("bin");
        std::fs::create_dir(&bin).map_err(msg)?;
        crate::lifecycle::progress("Extracting FFmpeg and FFprobe");
        let into = bin.clone();
        tokio::task::spawn_blocking(move || -> R<()> {
            let mut zip =
                zip::ZipArchive::new(std::fs::File::open(archive).map_err(msg)?).map_err(msg)?;
            for name in ["ffmpeg.exe", "ffprobe.exe"] {
                let suffix = format!("/bin/{name}");
                let index = (0..zip.len())
                    .find(|&i| zip.by_index(i).is_ok_and(|e| e.name().ends_with(&suffix)))
                    .ok_or("Missing media tool")?;
                let mut file = std::fs::File::create(into.join(name)).map_err(msg)?;
                std::io::copy(&mut zip.by_index(index).map_err(msg)?, &mut file).map_err(msg)?;
            }
            Ok(())
        })
        .await
        .map_err(msg)??;
        if cache.is_dir() {
            for name in ["ffmpeg.exe", "ffprobe.exe"] {
                let mut file = tempfile::NamedTempFile::new_in(&cache).map_err(msg)?;
                std::io::copy(
                    &mut std::fs::File::open(bin.join(name)).map_err(msg)?,
                    file.as_file_mut(),
                )
                .map_err(msg)?;
                file.persist(cache.join(name)).map_err(msg)?;
            }
        } else {
            std::fs::rename(bin, &cache).map_err(msg)?;
        }
        Ok(pair(&cache))
    }
    pub fn dir(&self, id: &str) -> R<PathBuf> {
        if !valid_id(id) {
            return Err("Invalid asset identifier".into());
        }
        Ok(self.root.join("assets").join(id))
    }
    pub fn source(&self, id: &str) -> R<PathBuf> {
        let dir = self.dir(id)?;
        for f in std::fs::read_dir(dir).map_err(msg)? {
            let p = f.map_err(msg)?.path();
            if p.file_stem().is_some_and(|n| n == "source") {
                return Ok(p);
            }
        }
        Err("Original media unavailable".into())
    }
}
pub fn atomic(path: &Path, data: &[u8]) -> R<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(msg)?;
    tmp.write_all(data).map_err(msg)?;
    tmp.as_file().sync_all().map_err(msg)?;
    tmp.persist(path).map_err(msg)?;
    Ok(())
}
pub async fn waveform(ff: &Path, file: &Path, seconds: f64) -> R<(Vec<f32>, Vec<f32>)> {
    tokio::time::timeout(
        std::time::Duration::from_secs(1800),
        decode_wave(ff, file, seconds),
    )
    .await
    .map_err(|_| "Audio waveform timed out")?
}
async fn decode_wave(ff: &Path, file: &Path, seconds: f64) -> R<(Vec<f32>, Vec<f32>)> {
    let bin = (seconds * 8000.0 / 16384.0).ceil().max(80.0) as usize;
    let mut child = cmd(ff)
        .args(["-v", "error", "-nostdin", "-i"])
        .arg(file)
        .args(["-vn", "-ac", "1", "-ar", "8000", "-f", "f32le", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .tracked_spawn()
        .map_err(msg)?;
    let mut pipe = child.stdout.take().unwrap();
    let mut reader = tokio::io::BufReader::new(&mut pipe);
    let (mut sum, mut peak, mut n) = (0f64, 0f32, 0usize);
    let (mut peaks, mut rms) = (vec![], vec![]);
    loop {
        let x = match reader.read_f32_le().await {
            Ok(x) => x.clamp(-1., 1.),
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(msg(e)),
        };
        peak = peak.max(x.abs());
        sum += f64::from(x) * f64::from(x);
        n += 1;
        if n == bin {
            peaks.push(peak);
            rms.push((sum / n as f64).sqrt() as f32);
            sum = 0.;
            peak = 0.;
            n = 0
        }
    }
    if n > 0 {
        peaks.push(peak);
        rms.push((sum / n as f64).sqrt() as f32)
    }
    if !child.wait().await.map_err(msg)?.success() {
        return Err("Could not decode the audio stream".into());
    }
    Ok((peaks, rms))
}
pub async fn ingest(st: &Studio, path: &Path) -> R<Asset> {
    ingest_as(st, path, Uuid::new_v4().to_string()).await
}
pub async fn ingest_legacy(st: &Studio, path: &Path, old: &str) -> R<Asset> {
    let mut hash = Sha256::new();
    hash.update(old.as_bytes());
    hash.update([0]);
    let mut source = tokio::fs::File::open(path).await.map_err(msg)?;
    let mut buf = vec![0; 64 * 1024];
    loop {
        let n = source.read(&mut buf).await.map_err(msg)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    let id = format!("legacy-{}", hex::encode(hash.finalize()));
    let meta = st.dir(&id)?.join("asset.json");
    if meta.is_file() {
        return serde_json::from_slice(&std::fs::read(meta).map_err(msg)?).map_err(msg);
    }
    ingest_as(st, path, id).await
}
async fn ingest_as(st: &Studio, path: &Path, id: String) -> R<Asset> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ![
        "mp4", "mov", "mkv", "webm", "mp3", "wav", "ogg", "m4a", "flac", "jpg", "jpeg", "png",
        "webp",
    ]
    .contains(&ext.as_str())
    {
        return Err("Unsupported media format".into());
    }
    let basedir = st.root.join("assets");
    let temp = tempfile::tempdir_in(&basedir).map_err(msg)?;
    let file = temp.path().join(format!("source.{ext}"));
    tokio::fs::copy(path, &file).await.map_err(msg)?;
    if !st.legacy() {
        let name = path
            .file_name()
            .ok_or("Missing file name")?
            .to_string_lossy()
            .into_owned();
        let dest = st.dir(&id)?;
        return tokio::task::spawn_blocking(move || {
            let info = mortar_codecs::inspect(&file)?;
            let kind = if info.still {
                "image"
            } else if info.width > 0 {
                "video"
            } else {
                "audio"
            };
            if info.width > 0 {
                let mut source = mortar_codecs::Reader::open(&file)?;
                let im = image::imageops::thumbnail(
                    source.at(0.)?,
                    480,
                    ((270f64 * info.height as f64 * 16. / 9. / info.width as f64).round() as u32)
                        .clamp(1, 1080),
                );
                image::DynamicImage::ImageRgba8(im)
                    .to_rgb8()
                    .save(temp.path().join("thumb.jpg"))
                    .map_err(msg)?;
                if !info.still && info.seconds > 0. {
                    use mortar_codecs::Encoder;
                    let mut strip = image::RgbImage::new(12 * 128, 72);
                    let mut decoded = true;
                    for i in 0..12 {
                        let t = info.seconds * (i as f64 + 0.5) / 12.;
                        let Ok(frame) = source.at(t) else {
                            decoded = false;
                            break;
                        };
                        let tile = image::DynamicImage::ImageRgba8(image::imageops::thumbnail(
                            frame, 128, 72,
                        ))
                        .to_rgb8();
                        image::imageops::replace(&mut strip, &tile, i * 128, 0);
                    }
                    if decoded {
                        atomic(
                            &temp.path().join("filmstrip.jpg"),
                            &mortar_codecs::Jpeg(83).encode(&strip, 1536, 72)?,
                        )?;
                    }
                }
            }
            let (mut peaks, mut rms) = (vec![], vec![]);
            if info.audio {
                let mut detail = crate::waves::Pyramid::default();
                let bin = (info.seconds * 48000. / 65536.).ceil().max(96.) as usize;
                let (mut n, mut peak, mut sum) = (0, 0f32, 0f64);
                mortar_codecs::decode_pcm(&file, 0., info.seconds, |_, samples| {
                    detail.push(samples);
                    for pair in samples.chunks_exact(2) {
                        let v = pair[0].abs().max(pair[1].abs());
                        peak = peak.max(v);
                        sum += (v * v) as f64;
                        n += 1;
                        if n == bin {
                            peaks.push(peak);
                            rms.push((sum / n as f64).sqrt() as f32);
                            n = 0;
                            sum = 0.;
                            peak = 0.;
                        }
                    }
                    Ok(())
                })?;
                detail.save(&temp.path().join("wave.bin"))?;
                if n > 0 {
                    peaks.push(peak);
                    rms.push((sum / n as f64).sqrt() as f32)
                }
            }
            let a = Asset {
                id,
                name,
                kind: kind.into(),
                duration_sec: info.seconds,
                width: info.width,
                height: info.height,
                has_audio: info.audio,
                peaks,
                rms,
            };
            std::fs::write(
                temp.path().join("asset.json"),
                serde_json::to_vec(&a).map_err(msg)?,
            )
            .map_err(msg)?;
            #[cfg(windows)]
            let indexed = dest.join(file.file_name().ok_or("Invalid source name")?);
            std::fs::rename(temp.path(), dest).map_err(msg)?;
            #[cfg(windows)]
            crate::native::scrub::schedule(&a, indexed, 0.);
            Ok(a)
        })
        .await
        .map_err(msg)?;
    }
    let (ff, probe) = st.tools().await?;
    let file_s = file.to_str().ok_or("Invalid path")?;
    let meta: Value = serde_json::from_slice(
        &output(
            &probe,
            &args(&[
                "-v",
                "error",
                "-show_streams",
                "-show_format",
                "-of",
                "json",
                file_s,
            ]),
        )
        .await?,
    )
    .map_err(msg)?;
    let streams = meta["streams"]
        .as_array()
        .ok_or("Cannot probe this media")?;
    let v = streams.iter().find(|s| {
        s["codec_type"] == "video" && s["disposition"]["attached_pic"].as_u64() != Some(1)
    });
    let audio = streams.iter().any(|s| s["codec_type"] == "audio");
    let kind = if ["jpg", "jpeg", "png", "webp"].contains(&ext.as_str()) {
        "image"
    } else if v.is_some() {
        "video"
    } else if audio {
        "audio"
    } else {
        return Err("No usable media streams".into());
    };
    let dur = meta["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.);
    if kind != "image" && (!(1. / 60.0..=86400.).contains(&dur)) {
        return Err("Media duration unavailable or unsupported".into());
    }
    if kind != "audio" {
        let thumb = temp.path().join("thumb.jpg");
        output(
            &ff,
            &args(&[
                "-v",
                "error",
                "-nostdin",
                "-i",
                file_s,
                "-frames:v",
                "1",
                "-vf",
                "scale=480:270:force_original_aspect_ratio=decrease",
                thumb.to_str().unwrap(),
            ]),
        )
        .await?;
    }
    if kind == "audio" {
        let proxy = temp.path().join("proxy.m4a");
        output(
            &ff,
            &args(&[
                "-v",
                "error",
                "-nostdin",
                "-i",
                file_s,
                "-vn",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
                proxy.to_str().ok_or("Invalid proxy path")?,
            ]),
        )
        .await?;
    }
    let (peaks, rms) = if audio {
        waveform(&ff, &file, dur).await?
    } else {
        (vec![], vec![])
    };
    let mut a = Asset {
        id,
        name: path.file_name().unwrap().to_string_lossy().into_owned(),
        kind: kind.into(),
        duration_sec: dur,
        width: v.and_then(|s| s["width"].as_u64()).unwrap_or(0) as u32,
        height: v.and_then(|s| s["height"].as_u64()).unwrap_or(0) as u32,
        has_audio: audio,
        peaks,
        rms,
    };
    if let Some(v) = v {
        if v["side_data_list"].as_array().is_some_and(|v| {
            v.iter()
                .any(|d| d["rotation"].as_i64().unwrap_or(0).abs() % 180 == 90)
        }) {
            std::mem::swap(&mut a.width, &mut a.height)
        }
    }
    std::fs::write(
        temp.path().join("asset.json"),
        serde_json::to_vec(&a).map_err(msg)?,
    )
    .map_err(msg)?;
    std::fs::rename(temp.path(), st.dir(&a.id)?).map_err(msg)?;
    Ok(a)
}
