use crate::lifecycle::MediaChild;
use crate::media::{cmd, msg, Studio, R};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::File,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

const ENGINE_URL: &str =
    "https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip";
const ENGINE_SHA: &str = "49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a";
const MODEL_BASE: &str =
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1";
struct Runtime {
    directory: tempfile::TempDir,
    models: HashSet<PathBuf>,
}
static CACHE: Mutex<Option<Runtime>> = Mutex::const_new(None);
static INFERENCE: Mutex<()> = Mutex::const_new(());
fn verified(path: &Path, expected: &str) -> R<bool> {
    if !path.is_file() {
        return Ok(false);
    }
    let mut file = File::open(path).map_err(msg)?;
    let mut hash = Sha256::new();
    let mut block = vec![0; 128 * 1024];
    loop {
        let n = file.read(&mut block).map_err(msg)?;
        if n == 0 {
            break;
        }
        hash.update(&block[..n]);
    }
    Ok(hex::encode(hash.finalize()) == expected)
}
async fn fetch(
    app: &AppHandle,
    dir: &Path,
    name: &str,
    url: &str,
    sha: &str,
    size: u64,
) -> R<PathBuf> {
    let path = dir.join(name);
    if verified(&path, sha)? {
        return Ok(path);
    }
    if std::env::var_os("MORTAR_SPEECH_OFFLINE").is_some() {
        return Err(format!("Offline mode needs a verified cached {name}"));
    }
    let mut out = tempfile::NamedTempFile::new_in(dir).map_err(msg)?;
    let mut response = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(msg)?
        .get(url)
        .send()
        .await
        .map_err(msg)?
        .error_for_status()
        .map_err(msg)?;
    let mut hash = Sha256::new();
    let mut count = 0;
    let mut reported = 0;
    let notify = |received| {
        let _ = app.emit(
            "speech-download",
            json!({"name":name,"received":received,"total":size}),
        );
    };
    notify(0);
    while let Some(bytes) = response.chunk().await.map_err(msg)? {
        count += bytes.len() as u64;
        if count > size {
            return Err("Unexpected speech download size".into());
        }
        hash.update(&bytes);
        out.write_all(&bytes).map_err(msg)?;
        if count - reported >= 512 * 1024 {
            notify(count);
            reported = count;
        }
    }
    if count != size || hex::encode(hash.finalize()) != sha {
        return Err("Speech download failed SHA-256 verification. Retry to download again.".into());
    }
    out.persist(&path).map_err(msg)?;
    notify(size);
    Ok(path)
}
pub async fn prepare(st: &Studio, app: &AppHandle, model: &str) -> R<(PathBuf, PathBuf)> {
    let (name, sha, size) = match model {
        "base.en" => (
            "ggml-base.en.bin",
            "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002",
            147964211,
        ),
        "tiny.en" => (
            "ggml-tiny.en.bin",
            "921e4cf8686fdd993dcd081a5da5b6c365bfde1162e72b08d75ac75289920b1f",
            77704715,
        ),
        _ => return Err("Unknown local speech model".into()),
    };
    let dir = st.root.join("tools").join("speech");
    std::fs::create_dir_all(&dir).map_err(msg)?;
    #[cfg(not(windows))]
    {
        let bin = crate::media::executable("whisper-cli")?;
        let path = fetch(app, &dir, name, &format!("{MODEL_BASE}/{name}"), sha, size).await?;
        return Ok((bin, path));
    }
    let mut cache = CACHE.lock().await;
    if cache.is_none() {
        let zip = fetch(
            app,
            &dir,
            "whisper-1.9.2.zip",
            ENGINE_URL,
            ENGINE_SHA,
            8194445,
        )
        .await?;
        let bin = tempfile::tempdir_in(&dir).map_err(msg)?;
        let mut archive = zip::ZipArchive::new(File::open(zip).map_err(msg)?).map_err(msg)?;
        for i in 0..archive.len() {
            let mut file = archive.by_index(i).map_err(msg)?;
            let Some(entry) = file.name().strip_prefix("Release/") else {
                continue;
            };
            if entry.contains(['/', '\\'])
                || !(entry == "whisper-cli.exe" || entry.ends_with(".dll"))
            {
                continue;
            }
            let mut dest = File::create(bin.path().join(entry)).map_err(msg)?;
            std::io::copy(&mut file, &mut dest).map_err(msg)?;
        }
        if !bin.path().join("whisper-cli.exe").is_file() {
            return Err("Speech executable missing from release".into());
        }
        *cache = Some(Runtime {
            directory: bin,
            models: HashSet::new(),
        });
    }
    let rt = cache.as_mut().unwrap();
    let path = dir.join(name);
    if !rt.models.contains(&path) {
        fetch(app, &dir, name, &format!("{MODEL_BASE}/{name}"), sha, size).await?;
        rt.models.insert(path.clone());
    }
    Ok((rt.directory.path().join("whisper-cli.exe"), path))
}
// Whisper can stretch a word over silence as far as the next word's onset.
fn long_silences(pcm: &[u8]) -> Vec<(f64, f64)> {
    const WINDOW_BYTES: usize = 640; // 20 ms of 16 kHz mono PCM.
    let mut spans = Vec::new();
    let mut quiet_start = None;
    for (index, window) in pcm.chunks(WINDOW_BYTES).enumerate() {
        let frames = window.len() / 2;
        let energy: i64 = window
            .chunks_exact(2)
            .map(|v| {
                let sample = i16::from_le_bytes([v[0], v[1]]) as i64;
                sample * sample
            })
            .sum();
        let at = index as f64 * 0.02;
        if energy <= frames as i64 * 100 * 100 {
            quiet_start.get_or_insert(at);
        } else if let Some(start) = quiet_start.take() {
            if at - start >= 0.7 {
                spans.push((start, at));
            }
        }
    }
    let end = pcm.len() as f64 / 32000.0;
    if let Some(start) = quiet_start {
        if end - start >= 0.7 {
            spans.push((start, end));
        }
    }
    spans
}
fn audible_word(start: f64, end: f64, silences: &[(f64, f64)]) -> Option<(f64, f64)> {
    let mut cursor = start;
    let mut best = (start, start);
    for &(from, to) in &silences[silences.partition_point(|&(_, to)| to <= start)..] {
        if from >= end {
            break;
        }
        if from - cursor > best.1 - best.0 {
            best = (cursor, from);
        }
        cursor = cursor.max(to);
    }
    if end - cursor > best.1 - best.0 {
        best = (cursor, end);
    }
    (best.1 > best.0).then_some(best)
}
#[cfg(test)]
mod tests {
    #[test]
    fn a_word_cannot_extend_across_a_long_quiet_interval() {
        let mut pcm = Vec::new();
        for level in [2500_i16, 0, 2500] {
            for _ in 0..16000 {
                pcm.extend_from_slice(&level.to_le_bytes());
            }
        }
        let gaps = super::long_silences(&pcm);
        assert_eq!(gaps, vec![(1.0, 2.0)]);
        assert_eq!(super::audible_word(0.7, 2.03, &gaps), Some((0.7, 1.0)));
        assert_eq!(super::audible_word(1.2, 1.8, &gaps), None);
        assert_eq!(super::audible_word(1.3, 2.4, &gaps), Some((2.0, 2.4)));
    }
}
pub async fn words(st: &Studio, app: &AppHandle, model: &str, mut wav: Vec<u8>) -> R<Value> {
    if wav.len() < 44 || !wav.starts_with(b"RIFF") || wav.get(8..12) != Some(b"WAVE") {
        return Err("Expected 16 kHz mono PCM WAV audio".into());
    }
    // FFmpeg emits unknown chunk lengths when writing WAV to a pipe.
    let riff = (wav.len() - 8) as u32;
    wav[4..8].copy_from_slice(&riff.to_le_bytes());
    let mut offset = 12;
    let mut audio_bytes = 0;
    while offset + 8 <= wav.len() {
        let len = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().unwrap()) as usize;
        if &wav[offset..offset + 4] == b"data" {
            audio_bytes = wav.len() - offset - 8;
            wav[offset + 4..offset + 8].copy_from_slice(&(audio_bytes as u32).to_le_bytes());
            break;
        }
        offset += 8 + len + (len % 2);
    }
    if audio_bytes == 0 {
        return Ok(json!([]));
    }
    let silences = long_silences(&wav[offset + 8..]);
    let _lock = INFERENCE.lock().await;
    let (cli, model) = prepare(st, app, model).await?;
    let tmp = tempfile::tempdir_in(&st.root).map_err(msg)?;
    let input = tmp.path().join("speech.wav");
    let prefix = tmp.path().join("words");
    std::fs::write(&input, wav).map_err(msg)?;
    let threads = std::thread::available_parallelism()
        .map(|n| n.get().min(8))
        .unwrap_or(4);
    let out = cmd(&cli)
        .current_dir(cli.parent().unwrap())
        .args([
            "-ng",
            "-l",
            "en",
            "-t",
            &threads.to_string(),
            "-ml",
            "1",
            "-sow",
            "-oj",
            "-np",
            "-m",
        ])
        .arg(model)
        .arg("-f")
        .arg(input)
        .arg("-of")
        .arg(&prefix)
        .tracked_output()
        .await
        .map_err(msg)?;
    if !out.status.success() {
        return Err(format!("Local speech engine exited with {}", out.status));
    }
    let doc: Value =
        serde_json::from_slice(&std::fs::read(prefix.with_extension("json")).map_err(msg)?)
            .map_err(msg)?;
    let mut result = vec![];
    let duration = audio_bytes as f64 / 32000.;
    for segment in doc["transcription"]
        .as_array()
        .ok_or("Missing local transcript")?
    {
        let text = segment["text"].as_str().unwrap_or("").trim();
        if text.is_empty() || text.starts_with("[BLANK_AUDIO]") {
            continue;
        }
        let start = (segment["offsets"]["from"]
            .as_f64()
            .ok_or("Missing word start")?
            / 1000.)
            .clamp(0., duration);
        let end = (segment["offsets"]["to"]
            .as_f64()
            .ok_or("Missing word end")?
            / 1000.)
            .clamp(start, duration);
        if let Some((start, end)) = audible_word(start, end, &silences) {
            result.push(json!({"word":text,"start":start,"end":end}));
        }
    }
    Ok(Value::Array(result))
}
