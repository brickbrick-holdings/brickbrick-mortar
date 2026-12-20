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
    #[serde(default)]
    details: String,
    #[serde(default, rename = "detailsSignature")]
    details_signature: String,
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

const VERSION: &str = env!("CARGO_PKG_VERSION");
#[derive(Deserialize)]
struct Target {
    size: u64,
    sha256: String,
}
#[derive(Deserialize)]
struct Details {
    version: String,
    arch: String,
    highlights: Vec<String>,
    targets: std::collections::HashMap<String, Target>,
}
fn public_key() -> R<Vec<u8>> {
    URL_SAFE_NO_PAD
        .decode(include_str!("../update-public-key.txt").trim())
        .map_err(msg)
}
fn details(m: &Manifest) -> R<Details> {
    let signature = STANDARD.decode(&m.details_signature).map_err(msg)?;
    UnparsedPublicKey::new(&ED25519, public_key()?)
        .verify(
            format!("mortar-release\n{}", m.details).as_bytes(),
            &signature,
        )
        .map_err(|_| "Invalid release metadata signature")?;
    let d: Details = serde_json::from_str(&m.details).map_err(msg)?;
    if d.version != m.version
        || d.arch != ARCH
        || d.targets
            .values()
            .any(|t| t.size == 0 || t.size > MAX || !crate::looks::is_hash(&t.sha256))
    {
        return Err("Invalid release target".into());
    }
    Ok(d)
}
fn installed(path: &Path) -> bool {
    cfg!(windows)
        && path
            .file_name()
            .is_some_and(|s| s.eq_ignore_ascii_case("mortar.exe"))
        && path.with_file_name("Uninstall.exe").is_file()
}
#[cfg(windows)]
fn registry_version(exe: &Path) -> R<()> {
    use winreg::{enums::*, RegKey};
    let dir = exe.parent().ok_or("Missing install folder")?;
    let mut key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Mortar".to_owned();
    // A self-contained test profile must never alter an actual installation.
    if std::env::var_os("MORTAR_DATA_DIR").as_deref() == Some(dir.as_os_str()) {
        let leaf = dir.file_name().unwrap_or_default().to_string_lossy();
        if leaf.starts_with("mortar-update-")
            && leaf.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            key = format!(r"Software\BrickBrick\Mortar\UpdateTests\{leaf}");
        }
    }
    for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
        if let Ok(k) = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(&key, KEY_READ | KEY_SET_VALUE | view)
        {
            let folder = k
                .get_value::<String, _>("InstallLocation")
                .unwrap_or_default();
            let uninstaller = k
                .get_value::<String, _>("UninstallString")
                .unwrap_or_default();
            let path = if folder.trim_matches('"').is_empty() {
                Path::new(uninstaller.trim_matches('"')).parent()
            } else {
                Some(Path::new(folder.trim_matches('"')))
            };
            if path.and_then(|p| p.canonicalize().ok()) == Some(dir.canonicalize().map_err(msg)?) {
                if k.get_value::<String, _>("DisplayVersion")
                    .unwrap_or_default()
                    != VERSION
                {
                    k.set_value("DisplayVersion", &VERSION).map_err(msg)?;
                }
                return Ok(());
            }
        }
    }
    Err("Installation record missing or belongs to a different folder".into())
}
fn requires_setup(path: &Path) -> bool {
    installed(path)
        && path
            .parent()
            .is_some_and(|p| tempfile::NamedTempFile::new_in(p).is_err())
}
#[tauri::command]
pub fn app_version() -> &'static str {
    VERSION
}
#[tauri::command]
pub fn app_installation() -> R<serde_json::Value> {
    let exe = std::env::current_exe().map_err(msg)?;
    let mut notice = None::<String>;
    #[cfg(windows)]
    if installed(&exe) && !requires_setup(&exe) {
        notice = registry_version(&exe).err()
    }
    Ok(
        serde_json::json!({"installed":installed(&exe),"updated":std::env::args_os().nth(1).is_some_and(|s|s=="--mortar-cleanup"),"notice":notice}),
    )
}
#[tauri::command]
pub fn project_title(window: tauri::WebviewWindow, name: String) -> R<()> {
    window
        .set_title(&format!(
            "Mortar v{VERSION} | {}",
            name.replace(['\r', '\n', '\0'], " ")
        ))
        .map_err(msg)
}
#[cfg(windows)]
pub fn bust_cache(window: &tauri::WebviewWindow, root: &Path) {
    use webview2_com::{ClearBrowsingDataCompletedHandler, Microsoft::Web::WebView2::Win32::*};
    use windows_core::Interface;
    let marker = root.join("webview-version");
    if fs::read_to_string(&marker).as_deref().ok() == Some(VERSION) {
        return;
    }
    // Remove only cached responses. Cookies, project data and preferences survive.
    let _ = window.with_webview(move |v| {
        let run = || -> windows_core::Result<()> {
            unsafe {
                let profile = v
                    .controller()
                    .CoreWebView2()?
                    .cast::<ICoreWebView2_13>()?
                    .Profile()?
                    .cast::<ICoreWebView2Profile2>()?;
                profile.ClearBrowsingData(
                    COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE,
                    &ClearBrowsingDataCompletedHandler::create(Box::new(move |result| {
                        if result.is_ok() {
                            let _ = fs::write(&marker, VERSION);
                        }
                        Ok(())
                    })),
                )
            }
        };
        let _ = run();
    });
}
fn platform_file(setup: bool) -> String {
    if cfg!(target_os = "macos") {
        "macos-universal.dmg".into()
    } else if cfg!(windows) {
        format!("windows-{ARCH}{}.exe", if setup { "-setup" } else { "" })
    } else {
        format!("linux-{ARCH}.AppImage")
    }
}
fn download(version: &str, setup: bool) -> String {
    format!(
        "{RELEASES}/download/v{version}/Mortar-{version}-{}",
        platform_file(setup)
    )
}
#[tauri::command]
pub async fn check_update() -> R<Option<serde_json::Value>> {
    let Some(m) = available().await? else {
        return Ok(None);
    };
    let d = details(&m)?;
    let setup = requires_setup(&std::env::current_exe().map_err(msg)?);
    let (size, hash) = if cfg!(windows) && !setup {
        (m.size, &m.sha256)
    } else {
        let t = d
            .targets
            .get(&platform_file(setup))
            .ok_or("No matching platform download")?;
        (t.size, &t.sha256)
    };
    Ok(Some(
        serde_json::json!({"version":m.version,"size":size,"hash":hash,"highlights":d.highlights,"external":!cfg!(windows),"setup":setup}),
    ))
}
#[tauri::command]
pub async fn open_release(version: String) -> R<()> {
    let m = available().await?.ok_or("No update available")?;
    if m.version != version
        || cfg!(windows)
        || !details(&m)?.targets.contains_key(&platform_file(false))
    {
        return Err("Release changed".into());
    }
    crate::cloud::browse(&download(&version, false))
}
#[cfg(windows)]
fn elevate(path: &Path, dir: &Path) -> R<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let mut args = std::ffi::OsString::from("/S /UPDATE /R /D=");
    args.push(dir);
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            wide("runas".as_ref()).as_ptr(),
            wide(path.as_os_str()).as_ptr(),
            wide(&args).as_ptr(),
            std::ptr::null(),
            1,
        )
    };
    if result as usize <= 32 {
        return Err("Windows did not approve installation".into());
    }
    Ok(())
}
fn destination(old: &Path) -> PathBuf {
    let Some(name) = old.file_name().and_then(|v| v.to_str()) else {
        return old.to_owned();
    };
    let tail = format!("-windows-{ARCH}.exe");
    if let Some(v) = name
        .strip_prefix("Mortar-")
        .and_then(|v| v.strip_suffix(&tail))
        .and_then(|s| semver::Version::parse(s).ok())
    {
        if v < semver::Version::parse(VERSION).unwrap() && v.pre.is_empty() && v.build.is_empty() {
            return old.with_file_name(format!("Mortar-{VERSION}{tail}"));
        }
    }
    old.to_owned()
}
static STAGED: std::sync::Mutex<Option<(tempfile::TempPath, PathBuf, bool, String)>> =
    std::sync::Mutex::new(None);
#[tauri::command]
pub async fn install_update(app: AppHandle, version: String) -> R<()> {
    static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = INSTALL.try_lock().map_err(|_| "An update is in progress")?;
    if !cfg!(windows) {
        return Err("Use the platform download".into());
    }
    let mut m = available().await?.ok_or("Already up to date")?;
    if m.version != version {
        return Err("The release changed. Check again.".into());
    }
    let original = std::env::current_exe().map_err(msg)?;
    let parent = original.parent().ok_or("Missing install folder")?;
    let setup = requires_setup(&original);
    if setup {
        let d = details(&m)?;
        let t = d
            .targets
            .get(&platform_file(true))
            .ok_or("Signed installer unavailable")?;
        m.size = t.size;
        m.sha256 = t.sha256.clone();
    }
    let folder = if setup {
        std::env::temp_dir()
    } else {
        parent.to_owned()
    };
    let mut tmp = tempfile::Builder::new()
        .prefix(".mortar-download-")
        .suffix(".tmp")
        .tempfile_in(&folder)
        .map_err(|_| "The folder containing Mortar must be writable")?;
    let mut stream = client()?
        .get(download(&m.version, setup))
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
    let stage = folder.join(format!(".mortar-stage-{}.exe", uuid::Uuid::new_v4()));
    tmp.into_temp_path()
        .persist_noclobber(&stage)
        .map_err(msg)?;
    *STAGED.lock().map_err(msg)? = Some((
        tempfile::TempPath::try_from_path(&stage).map_err(msg)?,
        original,
        setup,
        m.sha256,
    ));
    Ok(())
}
#[tauri::command]
pub fn apply_update(app: AppHandle) -> R<()> {
    let (staged, original, setup, hash) = STAGED
        .lock()
        .map_err(msg)?
        .take()
        .ok_or("Download an update first")?;
    if setup {
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let mut lock = fs::OpenOptions::new()
                .read(true)
                .share_mode(1)
                .open(&staged)
                .map_err(msg)?;
            let mut digest = Sha256::new();
            let mut buffer = [0u8; 65536];
            loop {
                let n = std::io::Read::read(&mut lock, &mut buffer).map_err(msg)?;
                if n == 0 {
                    break;
                }
                digest.update(&buffer[..n]);
            }
            if hex::encode(digest.finalize()) != hash {
                return Err("Installer changed".into());
            }
            elevate(&staged, original.parent().ok_or("Missing install folder")?)?;
            let _ = staged.keep().map_err(msg)?;
            app.exit(0);
            return Ok(());
        }
        #[cfg(not(windows))]
        {
            let _ = hash;
            return Err("Windows installer required".into());
        }
    }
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
    // The newly downloaded stage owns this migration, including updates from older clients.
    let next = destination(&target);
    let renamed = next != target;
    let dir = target.parent().ok_or("Missing install folder")?;
    let mut staged = tempfile::NamedTempFile::new_in(dir).map_err(msg)?;
    std::io::copy(&mut fs::File::open(&exe).map_err(msg)?, &mut staged).map_err(msg)?;
    staged.as_file().sync_all().map_err(msg)?;
    if renamed {
        // Never overwrite an unrelated download. Move the old image out of
        // the way only after the new one is safely on disk.
        if let Err(e) = staged.persist_noclobber(&next) {
            if e.error.kind() != std::io::ErrorKind::AlreadyExists
                || fs::read(&next).map_err(msg)? != fs::read(&exe).map_err(msg)?
            {
                std::process::Command::new(&target).spawn().map_err(msg)?;
                return Err("A different file already occupies the update destination".into());
            }
        }
    } else {
        let mut temp = Some(staged.into_temp_path());
        if let Err(e) = retry(|| match temp.take().unwrap().persist(&target) {
            Ok(()) => Ok(()),
            Err(e) => {
                temp = Some(e.path);
                Err(e.error)
            }
        }) {
            std::process::Command::new(&target).spawn().map_err(msg)?;
            return Err(e);
        }
    }
    if renamed {
        retry(|| fs::remove_file(&target))?;
    }
    std::process::Command::new(&next)
        .arg("--mortar-cleanup")
        .arg(exe.file_name().unwrap())
        .spawn()
        .map_err(msg)?;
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
            details: String::new(),
            details_signature: String::new(),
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
