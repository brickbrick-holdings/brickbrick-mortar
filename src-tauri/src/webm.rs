//! Bounded transport between the Rust renderer and the platform VP8/Opus devices.
use crate::{
    media::{msg, R},
    native::STOP,
};
use mortar_codecs::webm::Webm;
use std::{
    fs::File,
    io::BufWriter,
    path::Path,
    sync::{atomic::Ordering, Mutex},
    time::{Duration, Instant},
};
use tauri::{ipc::Response, AppHandle, Emitter};
struct Job {
    mux: Webm<BufWriter<File>>,
    frame: Option<Vec<u8>>,
    done: bool,
    error: Option<String>,
}
static ACTIVE: Mutex<Option<Job>> = Mutex::new(None);
pub struct Sink;
impl Sink {
    pub fn open(app: &AppHandle, path: &Path, w: u32, h: u32, fps: f64, n: usize) -> R<Self> {
        let out = BufWriter::new(File::create(path).map_err(msg)?);
        let mux = Webm::new(out, w, h, fps, n).map_err(msg)?;
        *ACTIVE.lock().map_err(msg)? = Some(Job {
            mux,
            frame: None,
            done: false,
            error: None,
        });
        let sink = Self;
        app.emit("webm-start", (w, h, fps)).map_err(msg)?;
        Ok(sink)
    }
    fn wait(&self, mut data: Option<Vec<u8>>, finish: bool) -> R<()> {
        let start = Instant::now();
        loop {
            if STOP.load(Ordering::Acquire) {
                return Err("Export canceled".into());
            }
            {
                let mut lock = ACTIVE.lock().map_err(msg)?;
                let j = lock.as_mut().ok_or("WebM session ended")?;
                if let Some(e) = &j.error {
                    return Err(e.clone());
                }
                if j.frame.is_none() {
                    if let Some(d) = data.take() {
                        j.frame = Some(d);
                        if !finish {
                            return Ok(());
                        }
                    }
                    if j.done {
                        return Ok(());
                    }
                }
            }
            if start.elapsed() > Duration::from_secs(30) {
                return Err("The platform video encoder did not respond".into());
            }
            std::thread::sleep(Duration::from_millis(2))
        }
    }
    pub fn send(&self, mut rgba: Vec<u8>, audio: &[f32]) -> R<()> {
        rgba.reserve(audio.len() * 4);
        for x in audio {
            rgba.extend(x.to_le_bytes())
        }
        self.wait(Some(rgba), false)
    }
    pub fn finish(self) -> R<()> {
        self.wait(Some(vec![0]), true)?;
        ACTIVE
            .lock()
            .map_err(msg)?
            .take()
            .ok_or("WebM session ended")?
            .mux
            .finish()
            .map_err(msg)
    }
}
impl Drop for Sink {
    fn drop(&mut self) {
        if let Ok(mut job) = ACTIVE.lock() {
            *job = None
        }
    }
}
#[tauri::command]
pub fn webm_pull() -> R<Response> {
    let mut lock = ACTIVE.lock().map_err(msg)?;
    let j = lock.as_mut().ok_or("WebM session ended")?;
    Ok(Response::new(j.frame.take().unwrap_or_default()))
}
#[tauri::command]
pub fn webm_packets(
    packets: Vec<(u64, bool, bool, String)>,
    done: bool,
    error: Option<String>,
) -> R<()> {
    use base64::Engine;
    let mut lock = ACTIVE.lock().map_err(msg)?;
    let j = lock.as_mut().ok_or("WebM session ended")?;
    for (ms, video, key, data) in packets {
        let payload = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(msg)?;
        j.mux.packet(ms, video, key, &payload).map_err(msg)?;
    }
    j.error = error;
    j.done = done;
    Ok(())
}
