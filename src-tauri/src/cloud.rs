use crate::{
    assistant::protect,
    media::{atomic, msg, Studio, R},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::State;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::Mutex,
};
const ORIGIN: &str = "https://mortar.brick-brick.org";
#[cfg(any(test, debug_assertions, feature = "qa-cloud"))]
fn qa_origin(raw: &str) -> R<String> {
    if raw == ORIGIN || raw == REVIEW_HOST {
        return Ok(raw.into());
    }
    if let Some(port) = raw
        .strip_prefix("http://127.0.0.1:")
        .and_then(|s| s.parse::<u16>().ok())
    {
        if port > 0 && raw == format!("http://127.0.0.1:{port}") {
            return Ok(raw.into());
        }
    }
    Err("Choose an approved Mortar origin or an explicit IPv4 loopback port".into())
}
fn origin() -> R<String> {
    #[cfg(any(debug_assertions, feature = "qa-cloud"))]
    if let Ok(value) = std::env::var("MORTAR_CLOUD_ORIGIN") {
        return qa_origin(&value);
    }
    Ok(ORIGIN.into())
}
fn session_file(root: &Path) -> R<std::path::PathBuf> {
    let host = origin()?;
    Ok(root.join(if host == ORIGIN {
        "cloud-session.bin".to_string()
    } else if host == REVIEW_HOST {
        "cloud-session-firebase-qa.bin".to_string()
    } else {
        format!("cloud-session-qa-{}.bin", host.rsplit(':').next().unwrap())
    }))
}
static LOCK: Mutex<()> = Mutex::const_new(());
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tokens {
    access_token: String,
    refresh_token: String,
    #[serde(default)]
    expires: u64,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn secret() -> String {
    let mut n = Vec::new();
    n.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
    n.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
    URL_SAFE_NO_PAD.encode(n)
}
async fn request(path: &str, body: Option<Value>, token: Option<&str>) -> R<Value> {
    let client = reqwest::Client::builder()
        .min_tls_version(reqwest::tls::Version::TLS_1_3)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(150))
        .build()
        .map_err(msg)?;
    let url = format!("{}/api/v1/{path}", origin()?);
    let mut req = if let Some(b) = body {
        client.post(url).json(&b)
    } else {
        client.get(url)
    };
    if let Some(t) = token {
        req = req.bearer_auth(t)
    }
    let res = req
        .send()
        .await
        .map_err(|_| "Mortar Cloud is unavailable".to_string())?;
    if res.status().as_u16() == 204 {
        return Ok(Value::Null);
    }
    let status = res.status();
    let v: Value = res
        .json()
        .await
        .map_err(|_| "Invalid cloud response".to_string())?;
    if !status.is_success() {
        return Err(v["error"]
            .as_str()
            .unwrap_or("Cloud request failed")
            .chars()
            .take(250)
            .collect());
    }
    Ok(v)
}
fn store(root: &Path, value: Value) -> R<Tokens> {
    let mut t: Tokens = serde_json::from_value(value).map_err(msg)?;
    t.expires = now() + 570;
    atomic(
        &session_file(root)?,
        &protect(&serde_json::to_vec(&t).map_err(msg)?, true)?,
    )?;
    Ok(t)
}
fn load(root: &Path) -> R<Tokens> {
    let b = std::fs::read(session_file(root)?)
        .map_err(|_| "Sign in to Mortar Cloud first".to_string())?;
    serde_json::from_slice(&protect(&b, false)?).map_err(msg)
}
async fn access(root: &Path) -> R<String> {
    let _g = LOCK.lock().await;
    let mut t = load(root)?;
    if now() >= t.expires {
        t = store(
            root,
            request(
                "session/refresh",
                Some(json!({"refreshToken":t.refresh_token})),
                None,
            )
            .await?,
        )?
    }
    Ok(t.access_token)
}
pub async fn call(root: &Path, kind: &str, body: Value) -> R<Value> {
    let token = access(root).await?;
    let mut value = request(&format!("ai/{kind}"), Some(body), Some(&token)).await?;
    Ok(value["value"].take())
}
#[tauri::command]
pub async fn cloud_balance(st: State<'_, Studio>) -> R<Value> {
    let token = access(&st.root).await?;
    request("balance", None, Some(&token)).await
}
#[tauri::command]
pub async fn cloud_logout(st: State<'_, Studio>) -> R<()> {
    let _g = LOCK.lock().await;
    if session_file(&st.root)?.exists() {
        let t = load(&st.root)?;
        request(
            "session/logout",
            Some(json!({"refreshToken":t.refresh_token})),
            None,
        )
        .await?;
        std::fs::remove_file(session_file(&st.root)?).map_err(msg)?
    }
    Ok(())
}
#[cfg(not(windows))]
fn browse(url: &str) -> R<()> {
    std::process::Command::new(if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    })
    .arg(url)
    .spawn()
    .map_err(msg)?;
    Ok(())
}
#[cfg(windows)]
fn browse(url: &str) -> R<()> {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let code = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            wide("open").as_ptr(),
            wide(url).as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if code as usize <= 32 {
        return Err("Could not open the system browser".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn cloud_login(st: State<'_, Studio>) -> R<Value> {
    let listener = TcpListener::bind("127.0.0.1:0").await.map_err(msg)?;
    let port = listener.local_addr().map_err(msg)?.port();
    let verifier = secret();
    let state = secret();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    browse(&format!(
        "{}/auth/desktop?port={port}&state={state}&challenge={challenge}",
        origin()?
    ))?;
    let code=tokio::time::timeout(Duration::from_secs(180),async{loop{let(mut stream,_)=listener.accept().await.map_err(msg)?;let mut buf=[0u8;4096];let mut n=0;while n<buf.len(){match tokio::time::timeout(Duration::from_secs(2),stream.read(&mut buf[n..])).await{Ok(Ok(k)) if k>0=>{n+=k;if buf[..n].windows(4).any(|s|s==b"\r\n\r\n"){break}},_=>break}}let raw=String::from_utf8_lossy(&buf[..n]);let target=raw.lines().next().and_then(|line|line.strip_prefix("GET ")).and_then(|line|line.split(' ').next()).unwrap_or("");let url=reqwest::Url::parse(&format!("http://127.0.0.1{target}"));if let Ok(u)=url{let args=u.query_pairs().collect::<std::collections::HashMap<_,_>>();if u.path()=="/callback"&&args.get("state").is_some_and(|v|v==state.as_str()){if let Some(c)=args.get("code").filter(|s|s.len()==43){let _=stream.write_all(b"HTTP/1.1 200 OK\r\nCache-Control: no-store\r\nContent-Type: text/html; charset=utf-8\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>Return to Mortar</title><style>body{background:#edeae3;color:#1b1a18;font:16px/1.5 system-ui;display:grid;place-items:center;min-height:90vh}main{background:#fbfaf7;border:1px solid #e1dcd0;border-radius:10px;padding:32px;max-width:350px}strong{color:#ab3924}</style><main><strong>Mortar by BrickBrick</strong><h1>Return to Mortar</h1><p>Your sign-in details have reached the editor. Open Settings to see your monthly balance.</p><p>You can close this tab.</p></main></html>").await;return Ok::<String,String>(c.to_string())}}}let _=stream.write_all(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nInvalid callback").await;}}).await.map_err(|_|"Google sign-in timed out")??;
    {
        let _g = LOCK.lock().await;
        store(
            &st.root,
            request(
                "session/exchange",
                Some(json!({"code":code,"verifier":verifier})),
                None,
            )
            .await?,
        )?;
    }
    cloud_balance(st).await
}

#[cfg(test)]
mod origin_tests {
    use super::*;
    #[test]
    fn qa_is_restricted_to_exact_origins() {
        for valid in [ORIGIN, REVIEW_HOST, "http://127.0.0.1:8020"] {
            assert_eq!(qa_origin(valid).unwrap(), valid);
        }
        for invalid in [
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://127.0.0.1:8000/login",
            "http://127.0.0.1:80@host",
            "https://mortar.brick-brick.org.test",
            "https://brickbrick-mortar.web.app.test",
            "http://localhost:8080",
            "http://127.1:8080",
        ] {
            assert!(qa_origin(invalid).is_err());
        }
    }
}

// During migration, share only through the isolated Hosting target. The same
// desktop access tokens are verified there. Review capabilities never enter projects.
const REVIEW_HOST: &str = "https://brickbrick-mortar.web.app";
fn review_path(root: &Path, id: &str) -> R<std::path::PathBuf> {
    if !mortar_engine::model::valid_id(id) {
        return Err("Save a project before sharing".into());
    }
    Ok(root.join(format!("review-{id}.bin")))
}
async fn review_response(req: reqwest::RequestBuilder) -> R<Value> {
    let response = req.send().await.map_err(|_| "Review service unavailable")?;
    let ok = response.status().is_success();
    let data: Value = response
        .json()
        .await
        .map_err(|_| "Unexpected review response")?;
    if !ok {
        return Err(data["error"]
            .as_str()
            .unwrap_or("Review unavailable")
            .into());
    }
    Ok(data)
}
#[tauri::command]
pub async fn review_cut(
    st: State<'_, Studio>,
    app: tauri::AppHandle,
    project: crate::model::Project,
    action: String,
    comment: Option<String>,
    resolved: Option<bool>,
) -> R<Value> {
    use tauri::Manager;
    let id = project
        .project_id
        .as_deref()
        .ok_or("Missing project identifier")?;
    let file = review_path(&st.root, id)?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(55))
        .build()
        .map_err(msg)?;
    let _ = access(&st.root).await?;
    let token = if action == "share" {
        let _lock = st
            .render
            .try_lock()
            .map_err(|_| "An export is already running")?;
        let frames = project.end();
        let fps = project.fps;
        if frames <= 0 || frames as f64 / fps > 3600. {
            return Err("Select a cut up to an hour".into());
        }
        let dir = tempfile::tempdir().map_err(msg)?;
        let path = dir.path().join("review.mp4");
        let output = path.clone();
        crate::native::STOP.store(false, std::sync::atomic::Ordering::Release);
        tokio::task::spawn_blocking(move || {
            let studio = app.state::<Studio>();
            crate::native::export(
                &studio,
                &app,
                std::sync::Arc::new(project),
                output,
                360,
                true,
                false,
                true,
                false,
                mortar_codecs::software::Quality::Custom { crf: 28, kbps: 720 },
            )
        })
        .await
        .map_err(msg)??;
        if std::fs::metadata(&path).map_err(msg)?.len() > 24 * 1024 * 1024 {
            return Err("Review exceeds 24 MB. Share a shorter sequence.".into());
        }
        let result = review_response(
            client
                .post(format!("{REVIEW_HOST}/api/v1/reviews"))
                .bearer_auth(access(&st.root).await?)
                .header("x-fps", fps.to_string())
                .header("x-frames", frames.to_string())
                .header("Content-Type", "video/mp4")
                .body(tokio::fs::read(path).await.map_err(msg)?),
        )
        .await?;
        let token = result["token"]
            .as_str()
            .ok_or("Missing review link")?
            .to_owned();
        atomic(&file, &protect(token.as_bytes(), true)?)?;
        token
    } else {
        let data = std::fs::read(file).map_err(|_| "Share a review first")?;
        String::from_utf8(protect(&data, false)?).map_err(msg)?
    };
    let url = format!("{REVIEW_HOST}/api/v1/review");
    let request = if action == "resolve" {
        client
            .post(format!("{url}/resolve"))
            .json(&json!({"id":comment,"resolved":resolved}))
    } else {
        client.get(format!("{url}/sync"))
    };
    let mut data = review_response(
        request
            .bearer_auth(access(&st.root).await?)
            .header("X-Mortar-Review", &token),
    )
    .await?;
    // Prefer branded links once the review player is actually deployed there.
    // The readiness probe never carries a session or review capability.
    let branded = client
        .head(format!("{ORIGIN}/review.js"))
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .is_ok_and(|res| {
            res.status().is_success()
                && res
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|v| v.contains("javascript"))
        });
    let host = if branded { ORIGIN } else { REVIEW_HOST };
    data["url"] = json!(format!("{host}/review/{token}"));
    Ok(data)
}
