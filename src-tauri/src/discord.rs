//! Discord desktop IPC. Only the latest snapshot is retained.
use crate::{assistant::Settings, media::Studio};
use serde_json::{json, Value};
use std::{
    io,
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::State;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::watch,
    time::{sleep, timeout, Instant},
};
static BUS: OnceLock<watch::Sender<Option<Value>>> = OnceLock::new();
static START: OnceLock<u64> = OnceLock::new();
fn stamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn clean(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars().filter(|c| !c.is_control()) {
        if out.len() + c.len_utf8() > 110 {
            break;
        }
        out.push(c)
    }
    out
}
fn snapshot(name: &str, state: &str, show: bool) -> Value {
    let title = if show && !name.is_empty() {
        format!("Editing {}", clean(name))
    } else {
        "Editing in Mortar".into()
    };
    json!({"details":title,"state":clean(state),"timestamps":{"start":START.get_or_init(stamp)},"assets":{"large_image":"mortar-mark","large_text":"Mortar"},"buttons":[{"label":"Get Mortar","url":"https://mortar.brick-brick.org"}]})
}
#[tauri::command]
pub fn presence(st: State<'_, Studio>, name: String, state: String) {
    if let Some(tx) = BUS.get() {
        let next = Settings::load(&st.root)
            .ok()
            .filter(|s| s.discord)
            .map(|s| snapshot(&name, &state, s.discord_name));
        tx.send_replace(next);
    }
}
pub fn disable() {
    if let Some(tx) = BUS.get() {
        tx.send_replace(None);
    }
}
// A public Discord application identifier, shared by local and packaged builds.
const MORTAR_DISCORD_APP_ID: &str = match option_env!("MORTAR_DISCORD_APP_ID") {
    Some(id) => id,
    None => "1584102420349452350",
};
pub fn init() {
    let id = std::env::var("MORTAR_DISCORD_APP_ID")
        .ok()
        .filter(|v| v.len() >= 16 && v.parse::<u64>().is_ok())
        .unwrap_or_else(|| MORTAR_DISCORD_APP_ID.to_owned());
    START.get_or_init(stamp);
    let (tx, mut rx) = watch::channel(None);
    if BUS.set(tx).is_err() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            if rx.wait_for(Option::is_some).await.is_err() {
                return;
            }
            if let Ok(Some(pipe)) = timeout(Duration::from_secs(2), connect()).await {
                if session(pipe, &id, &mut rx).await.is_ok() {
                    continue;
                }
            }
            sleep(Duration::from_secs(30)).await;
        }
    });
}
#[cfg(windows)]
async fn connect() -> Option<tokio::net::windows::named_pipe::NamedPipeClient> {
    (0..10).find_map(|n| {
        tokio::net::windows::named_pipe::ClientOptions::new()
            .open(format!(r"\\.\pipe\discord-ipc-{n}"))
            .ok()
    })
}
#[cfg(unix)]
async fn connect() -> Option<tokio::net::UnixStream> {
    for dir in ["XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(std::path::PathBuf::from)
        .chain([std::path::PathBuf::from("/tmp")])
    {
        for n in 0..10 {
            if let Ok(s) =
                tokio::net::UnixStream::connect(dir.join(format!("discord-ipc-{n}"))).await
            {
                return Some(s);
            }
        }
    }
    None
}
async fn write(w: &mut (impl AsyncWrite + Unpin), op: u32, data: Value) -> io::Result<()> {
    let bytes = serde_json::to_vec(&data)?;
    timeout(Duration::from_secs(1), async {
        w.write_u32_le(op).await?;
        w.write_u32_le(bytes.len() as u32).await?;
        w.write_all(&bytes).await
    })
    .await?
}
async fn read(r: &mut (impl AsyncRead + Unpin)) -> io::Result<(u32, Value)> {
    let op = r.read_u32_le().await?;
    let len = r.read_u32_le().await?;
    if len > 65536 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut buf = vec![0; len as usize];
    r.read_exact(&mut buf).await?;
    Ok((op, serde_json::from_slice(&buf)?))
}
fn activity(v: Option<Value>) -> Value {
    json!({"cmd":"SET_ACTIVITY","args":{"pid":std::process::id(),"activity":v},"nonce":uuid::Uuid::new_v4().to_string()})
}
async fn session<S: AsyncRead + AsyncWrite + Unpin>(
    pipe: S,
    id: &str,
    rx: &mut watch::Receiver<Option<Value>>,
) -> io::Result<()> {
    let (mut r, mut w) = tokio::io::split(pipe);
    write(&mut w, 0, json!({"v":1,"client_id":id})).await?;
    let (op, event) = timeout(Duration::from_secs(3), read(&mut r)).await??;
    if op != 1 || event["evt"] != "READY" {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut next = Instant::now();
    let mut dirty = true;
    loop {
        let packet = read(&mut r);
        tokio::pin!(packet);
        loop {
            tokio::select! {
            msg=&mut packet=>{match msg?{(3,ping)=>write(&mut w,4,ping).await?,(1,v) if v["evt"]!="ERROR"=>(),_=>return Err(io::ErrorKind::BrokenPipe.into())}break},
            change=rx.changed()=>{if change.is_err()||rx.borrow().is_none(){write(&mut w,1,activity(None)).await?;return write(&mut w,2,json!({})).await}dirty=true},
            _=tokio::time::sleep_until(next),if dirty=>{
            let v=rx.borrow_and_update().clone();
            if v.is_none(){return write(&mut w,2,json!({})).await}
            write(&mut w,1,activity(v)).await?;dirty=false;next=Instant::now()+Duration::from_secs(5);
            }
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "uses the signed-in local Discord desktop app for a brief private activity"]
    async fn live_desktop_presence() {
        let mut pipe = connect().await.expect("Discord desktop IPC unavailable");
        write(
            &mut pipe,
            0,
            json!({"v":1,"client_id":MORTAR_DISCORD_APP_ID}),
        )
        .await
        .unwrap();
        let (opcode, ready) = timeout(Duration::from_secs(6), read(&mut pipe))
            .await
            .unwrap()
            .unwrap();
        assert!(
            opcode == 1 && ready["evt"] == "READY",
            "Discord handshake rejected"
        );
        let sample = snapshot("hidden QA name", "Editing video", false);
        assert!(!sample.to_string().contains("hidden QA name"));
        for (i, value) in [Some(sample), None].into_iter().enumerate() {
            let request = activity(value);
            let nonce = request["nonce"].clone();
            write(&mut pipe, 1, request).await.unwrap();
            let reply = timeout(Duration::from_secs(7), async {
                loop {
                    let (op, data) = read(&mut pipe).await.unwrap();
                    if op == 3 {
                        write(&mut pipe, 4, data).await.unwrap();
                        continue;
                    }
                    assert_eq!(op, 1);
                    if data["nonce"] == nonce {
                        break data;
                    }
                }
            })
            .await
            .unwrap();
            assert!(
                reply["evt"] != "ERROR" && reply["cmd"] == "SET_ACTIVITY",
                "Discord rejected activity, code {:?}",
                reply["data"]["code"].as_i64()
            );
            if i == 0 {
                assert!(
                    reply["data"]["details"] == "Editing in Mortar",
                    "Unexpected activity title"
                );
                assert!(
                    reply["data"]["assets"]["large_image"].is_string(),
                    "No Discord artwork"
                );
            }
        }
        write(&mut pipe, 2, json!({})).await.unwrap();
        println!("Discord desktop acknowledged handshake, private activity, artwork and clear");
    }
    #[tokio::test]
    async fn private_pipe_toggle_and_shutdown() {
        for drop_sender in [false, true] {
            let (tx, mut rx) =
                watch::channel(Some(snapshot("confidential", "Edit · 1080p 30fps", false)));
            let (a, mut b) = tokio::io::duplex(4096);
            let task = tokio::spawn(async move { session(a, "123", &mut rx).await });
            assert_eq!(
                read(&mut b).await.unwrap(),
                (0, json!({"client_id":"123","v":1}))
            );
            write(&mut b, 1, json!({"evt":"READY"})).await.unwrap();
            let (op, v) = read(&mut b).await.unwrap();
            assert_eq!(op, 1);
            assert_eq!(v["cmd"], "SET_ACTIVITY");
            assert!(!v.to_string().contains("confidential"));
            assert_eq!(snapshot("Demo", "Edit", true)["details"], "Editing Demo");
            write(&mut b, 3, json!({"ok":1})).await.unwrap();
            assert_eq!(read(&mut b).await.unwrap().0, 4);
            if drop_sender {
                drop(tx)
            } else {
                tx.send_replace(None);
            }
            assert!(read(&mut b).await.unwrap().1["args"]["activity"].is_null());
            assert_eq!(read(&mut b).await.unwrap().0, 2);
            task.await.unwrap().unwrap();
        }
    }
}
