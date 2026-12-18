use crate::media::{msg, R};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{AppHandle, Emitter};
const RELEASES: &str = "https://github.com/brickbrick-holdings/brickbrick-mortar/releases";
const MAX: u64 = 256 << 20;
#[derive(Deserialize, Serialize, Clone)]
pub struct Manifest {
    version: String,
    sha256: String,
    size: u64,
    signature: String,
}
const ARCH: &str = if cfg!(target_arch = "aarch64") {
    "arm64"
} else {
    "x64"
};
fn verify(m: &Manifest, key: &[u8]) -> R<semver::Version> {
    let version = semver::Version::parse(&m.version).map_err(msg)?;
    if !version.pre.is_empty()
        || !version.build.is_empty()
        || m.size == 0
        || m.size > MAX
        || !crate::looks::is_hash(&m.sha256)
    {
        return Err("Invalid Windows update manifest".into());
    }
    let signed = format!(
        "mortar-windows-{ARCH}\n{}\n{}\n{}\n",
        m.version, m.size, m.sha256
    );
    let signature = STANDARD.decode(&m.signature).map_err(msg)?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(signed.as_bytes(), &signature)
        .map_err(|_| "Update signature is invalid")?;
    Ok(version)
}
fn client() -> R<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(180))
        .user_agent("Mortar updater")
        .build()
        .map_err(msg)
}
async fn available() -> R<Option<Manifest>> {
    if !cfg!(windows) {
        return Ok(None);
    }
    let manifest = if ARCH == "arm64" {
        "latest-arm64.json"
    } else {
        "latest.json"
    };
    let res = client()?
        .get(format!("{RELEASES}/latest/download/{manifest}"))
        .send()
        .await
        .map_err(msg)?;
    if res.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let mut res = res.error_for_status().map_err(msg)?;
    let mut bytes = vec![];
    while let Some(chunk) = res.chunk().await.map_err(msg)? {
        if bytes.len() + chunk.len() > 16384 {
            return Err("Oversize manifest".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let m: Manifest = serde_json::from_slice(&bytes).map_err(msg)?;
    let v = verify(
        &m,
        &URL_SAFE_NO_PAD
            .decode(include_str!("../update-public-key.txt").trim())
            .map_err(msg)?,
    )?;
    Ok((v > semver::Version::parse(env!("CARGO_PKG_VERSION")).map_err(msg)?).then_some(m))
}
#[tauri::command]
pub async fn check_update() -> R<Option<String>> {
    Ok(available().await?.map(|m| m.version))
}
static STAGED: std::sync::Mutex<Option<(tempfile::TempPath, PathBuf)>> =
    std::sync::Mutex::new(None);
#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> R<()> {
    static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = INSTALL.try_lock().map_err(|_| "An update is in progress")?;
    let m = available().await?.ok_or("Already up to date")?;
    if m.version != version {
        return Err("The release changed. Check again.".into());
    }
    let original = std::env::current_exe().map_err(msg)?;
    let parent = original.parent().ok_or("Missing install folder")?;
    let mut tmp = tempfile::Builder::new()
        .prefix(".mortar-download-")
        .suffix(".tmp")
        .tempfile_in(parent)
        .map_err(|_| "The folder containing Mortar must be writable")?;
    let mut stream = client()?
        .get(format!(
            "{RELEASES}/download/v{0}/Mortar-{0}-windows-{ARCH}.exe",
            m.version
        ))
        .send()
        .await
        .map_err(msg)?
        .error_for_status()
        .map_err(msg)?;
    let mut hash = Sha256::new();
    let mut n = 0;
    let mut percent = 0;
    while let Some(bytes) = stream.chunk().await.map_err(msg)? {
        n += bytes.len() as u64;
        if n > m.size {
            return Err("Update length mismatch".into());
        }
        hash.update(&bytes);
        tmp.write_all(&bytes).map_err(msg)?;
        let next = n * 100 / m.size;
        if next != percent {
            percent = next;
            app.emit("update-progress", percent).map_err(msg)?
        }
    }
    if n != m.size || hex::encode(hash.finalize()) != m.sha256 {
        return Err("Update checksum mismatch".into());
    }
    tmp.as_file().sync_all().map_err(msg)?;
    let stage = parent.join(format!(".mortar-stage-{}.exe", uuid::Uuid::new_v4()));
    tmp.into_temp_path()
        .persist_noclobber(&stage)
        .map_err(msg)?;
    *STAGED.lock().map_err(msg)? = Some((
        tempfile::TempPath::try_from_path(&stage).map_err(msg)?,
        original,
    ));
    Ok(())
}
#[tauri::command]
pub fn apply_update(app: AppHandle) -> R<()> {
    let (staged, original) = STAGED
        .lock()
        .map_err(msg)?
        .take()
        .ok_or("Download an update first")?;
    let stage = staged.keep().map_err(msg)?;
    let result = std::process::Command::new(&stage)
        .arg("--mortar-install")
        .arg(original.file_name().ok_or("Missing executable name")?)
        .spawn();
    if let Err(e) = result {
        let _ = fs::remove_file(&stage);
        return Err(msg(e));
    }
    app.exit(0);
    Ok(())
}
fn sibling(exe: &Path, name: &std::ffi::OsStr) -> R<PathBuf> {
    let n = Path::new(name);
    if n.file_name() != Some(name) || !n.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe"))
    {
        return Err("Invalid update destination".into());
    }
    Ok(exe.with_file_name(name))
}
fn is_stage(p: &Path) -> bool {
    p.file_stem()
        .and_then(|f| f.to_str())
        .and_then(|s| s.strip_prefix(".mortar-stage-"))
        .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok())
}
fn retry<T>(mut op: impl FnMut() -> std::io::Result<T>) -> R<T> {
    for _ in 0..100 {
        match op() {
            Ok(value) => return Ok(value),
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::WouldBlock
                ) || e.raw_os_error() == Some(32) =>
            {
                std::thread::sleep(Duration::from_millis(100))
            }
            Err(e) => return Err(msg(e)),
        }
    }
    Err("The running executable could not be replaced".into())
}
pub fn startup() -> R<bool> {
    let args: Vec<_> = std::env::args_os().collect();
    if args.len() != 3 {
        return Ok(false);
    }
    let exe = std::env::current_exe().map_err(msg)?;
    if args[1] == "--mortar-cleanup" {
        let path = sibling(&exe, &args[2])?;
        if is_stage(&path) && path != exe {
            let _ = retry(|| fs::remove_file(&path));
        }
        return Ok(false);
    }
    if args[1] != "--mortar-install" {
        return Ok(false);
    }
    let target = sibling(&exe, &args[2])?;
    if !is_stage(&exe) || target == exe || is_stage(&target) || !target.is_file() {
        return Err("Invalid update source or destination".into());
    }
    // Windows locks a running image. Keep the old executable in place until the atomic replacement succeeds.
    let result = (|| -> R<()> {
        let dir = target.parent().ok_or("Missing install folder")?;
        let mut staged = tempfile::NamedTempFile::new_in(dir).map_err(msg)?;
        std::io::copy(&mut fs::File::open(&exe).map_err(msg)?, &mut staged).map_err(msg)?;
        staged.as_file().sync_all().map_err(msg)?;
        let mut temp = Some(staged.into_temp_path());
        retry(|| match temp.take().unwrap().persist(&target) {
            Ok(()) => Ok(()),
            Err(e) => {
                temp = Some(e.path);
                Err(e.error)
            }
        })
    })();
    // A failed replacement can still relaunch the original.
    std::process::Command::new(&target)
        .arg("--mortar-cleanup")
        .arg(exe.file_name().unwrap())
        .spawn()
        .map_err(msg)?;
    result?;
    Ok(true)
}
#[cfg(test)]
mod tests {
    use super::*;
    use ring::{
        rand::SystemRandom,
        signature::{Ed25519KeyPair, KeyPair},
    };
    #[test]
    fn signed_manifest_rejects_tampered_metadata() {
        let k = Ed25519KeyPair::from_pkcs8(
            Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
                .unwrap()
                .as_ref(),
        )
        .unwrap();
        let mut m = Manifest {
            version: "0.6.1".into(),
            size: 25,
            sha256: "a".repeat(64),
            signature: String::new(),
        };
        m.signature = STANDARD.encode(
            k.sign(format!("mortar-windows-{ARCH}\n0.6.1\n25\n{}\n", m.sha256).as_bytes())
                .as_ref(),
        );
        assert_eq!(verify(&m, k.public_key().as_ref()).unwrap().patch, 1);
        m.size += 1;
        assert!(verify(&m, k.public_key().as_ref()).is_err());
    }
}
