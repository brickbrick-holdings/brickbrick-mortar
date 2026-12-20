//! Speculative frames have their own decoder thread. Foreground cancellation
//! invalidates a ticket without waiting for file I/O or a submitted GPU pass.
use super::*;
use sha2::{Digest, Sha256};
use std::{
    fs,
    sync::atomic::AtomicU64,
    time::{Duration, SystemTime},
};
static TICKET: AtomicU64 = AtomicU64::new(0);
static WRITER: Mutex<()> = Mutex::new(());
const RAM: usize = 64 * 1024 * 1024;
#[derive(Default)]
pub(super) struct Index {
    prefix: PathBuf,
    frames: std::collections::BTreeSet<i64>,
    ram: VecDeque<(i64, Arc<Vec<u8>>)>,
}
impl Index {
    fn remember(&mut self, f: i64, v: Arc<Vec<u8>>) {
        self.ram.retain(|x| x.0 != f);
        while (self.ram.len() + 1) * v.len() > RAM && !self.ram.is_empty() {
            self.ram.pop_front();
        }
        if v.len() <= RAM {
            self.ram.push_back((f, v))
        }
        self.frames.insert(f);
    }
    fn path(&self, f: i64) -> PathBuf {
        self.prefix.with_extension(format!("{f}.frame"))
    }
}
#[tauri::command]
pub fn cancel_idle() {
    TICKET.fetch_add(1, Ordering::AcqRel);
}
fn valid(id: u64) -> bool {
    TICKET.load(Ordering::Acquire) == id
}
fn read(path: &Path, len: usize) -> Option<Arc<Vec<u8>>> {
    if fs::metadata(path).ok()?.len() != len as u64 + 32 {
        return None;
    }
    let mut data = fs::read(path).ok()?;
    if data.len() != len + 32 || &Sha256::digest(&data[..len])[..] != &data[len..] {
        return None;
    }
    data.truncate(len);
    if let Ok(file) = fs::OpenOptions::new().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
    Some(Arc::new(data))
}
pub(super) fn lookup(rev: &str, f: i64, view: View) -> Option<Arc<Vec<u8>>> {
    let path = {
        let mut t = lock();
        if t.revision != rev || t.view != Some(view) || !t.idle.frames.contains(&f) {
            return None;
        }
        if let Some(i) = t.idle.ram.iter().position(|v| v.0 == f) {
            let pair = t.idle.ram.remove(i)?;
            let bytes = pair.1.clone();
            t.idle.ram.push_back(pair);
            return Some(bytes);
        }
        t.idle.path(f)
    };
    let bytes = read(&path, length(view))?;
    let mut t = lock();
    if t.revision != rev || t.view != Some(view) {
        return None;
    }
    t.idle.remember(f, bytes.clone());
    Some(bytes)
}
fn length(v: View) -> usize {
    v.w as usize * v.h as usize * if v.nv { 3 } else { 8 } / 2
}
fn fingerprint(st: &Studio, p: &Project, v: View) -> R<PathBuf> {
    let mut hash = Sha256::new();
    hash.update(format!(
        "{}:{}:{}:{}",
        env!("CARGO_PKG_VERSION"),
        v.w,
        v.h,
        v.nv
    ));
    hash.update(serde_json::to_vec(p).map_err(msg)?);
    for a in &p.assets {
        if let Ok(path) = st.source(&a.id) {
            let m = fs::metadata(&path).map_err(msg)?;
            hash.update(format!("{path:?}:{}:{:?}", m.len(), m.modified()));
        }
    }
    Ok(st
        .root
        .join("cache/frames")
        .join(hex::encode(hash.finalize())))
}
struct Budget {
    files: VecDeque<(SystemTime, PathBuf, u64)>,
    total: u64,
    limit: u64,
}
impl Budget {
    fn scan(dir: &Path, limit: u64) -> R<Self> {
        fs::create_dir_all(dir).map_err(msg)?;
        let mut files = Vec::new();
        let mut total = 0;
        for e in fs::read_dir(dir).map_err(msg)?.flatten() {
            let path = e.path();
            if path.extension().and_then(|x| x.to_str()) != Some("frame")
                || !e.file_type().is_ok_and(|t| t.is_file())
            {
                continue;
            }
            if let Ok(m) = e.metadata() {
                total += m.len();
                files.push((
                    m.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                    path,
                    m.len(),
                ))
            }
        }
        files.sort_unstable();
        Ok(Self {
            files: files.into(),
            total,
            limit,
        })
    }
    fn reserve(&mut self, n: u64, id: u64) -> bool {
        while self.total + n > self.limit {
            if !valid(id) {
                return false;
            }
            let Some((time, path, len)) = self.files.pop_front() else {
                return false;
            };
            if let Ok(m) = fs::metadata(&path) {
                if let Ok(new) = m.modified() {
                    if new > time {
                        self.files.push_back((new, path, len));
                        continue;
                    }
                }
                if fs::remove_file(path).is_err() {
                    return false;
                }
            }
            self.total = self.total.saturating_sub(len);
        }
        true
    }
}
fn heavy(layers: &[(&Clip, Timing<'_>)]) -> bool {
    layers.len() > 1
        || layers.iter().any(|(c, t)| {
            c.adjustment
                || c.compound.is_some()
                || c.interpolation.as_deref() == Some("flow")
                || !c.effects.is_empty()
                || !c.look.is_empty()
                || c.blur > 0.
                || !t.effect.is_empty()
        })
}
fn run(
    app: AppHandle,
    rev: String,
    frame: i64,
    view: View,
    p: Arc<Project>,
    limit: u64,
    id: u64,
) -> R<()> {
    let _writer = WRITER.lock().map_err(msg)?;
    if !valid(id) {
        return Ok(());
    }
    let st = app.state::<Studio>();
    let prefix = fingerprint(&st, &p, view)?;
    let dir = prefix.parent().unwrap();
    let mut budget = Budget::scan(dir, limit)?;
    if !budget.reserve(0, id) || !valid(id) {
        return Ok(());
    }
    {
        let mut t = lock();
        if !valid(id) || t.revision != rev || t.view != Some(view) {
            return Ok(());
        }
        t.idle = Index {
            prefix: prefix.clone(),
            ..Default::default()
        };
    }
    if limit == 0 {
        return Ok(());
    }
    let end = p
        .tracks
        .iter()
        .flat_map(|t| &t.clips)
        .map(|c| c.start + c.duration)
        .max()
        .unwrap_or(0)
        .min(648000);
    let size = length(view);
    let mut scene = Scene::default();
    scene.preview = true;
    let mut count = 0;
    let mut batch = Vec::new();
    let report = |frames: &mut Vec<i64>| {
        if !frames.is_empty() && valid(id) {
            let _ = app.emit("idle-frames", (&rev, view.w, view.h, &frames));
            frames.clear();
        }
    };
    for f in (frame..end).chain(0..frame.min(end)) {
        if !valid(id) || (count + 1) * (size as u64 + 32) > limit {
            break;
        }
        let (layers, _) =
            super::super::stack::visible(&st, &p, f, view.w, view.h, true, &mut scene.opaque);
        if !heavy(&layers) {
            continue;
        }
        let path = prefix.with_extension(format!("{f}.frame"));
        let pixels = if let Some(data) = read(&path, size) {
            data
        } else {
            if !valid(id) {
                break;
            }
            let data = scene.render(
                &st,
                &p,
                f,
                view.w,
                view.h,
                true,
                if view.nv { Output::Nv12 } else { Output::Rgba },
            )?;
            if !valid(id) || data.len() != size || !budget.reserve(size as u64 + 32, id) {
                break;
            }
            use std::io::Write;
            let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(msg)?;
            temp.write_all(&data).map_err(msg)?;
            temp.write_all(&Sha256::digest(&data)).map_err(msg)?;
            if !valid(id) {
                break;
            }
            temp.persist(&path).map_err(msg)?;
            budget.total += size as u64 + 32;
            Arc::new(data)
        };
        {
            let mut t = lock();
            if !valid(id) || t.revision != rev || t.view != Some(view) {
                break;
            }
            t.idle.remember(f, pixels);
        }
        batch.push(f);
        count += 1;
        if count == 1 || batch.len() >= 12 {
            report(&mut batch)
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    report(&mut batch);
    Ok(())
}
#[tauri::command]
pub async fn idle_preview(app: AppHandle, revision: String, frame: i64, cap: u32) -> R<()> {
    let (p, view, id) = {
        let t = lock();
        if t.revision != revision || !(0..=648000).contains(&frame) {
            return Ok(());
        }
        let (Some(p), Some(view)) = (&t.edits, t.view) else {
            return Ok(());
        };
        (p.clone(), view, TICKET.fetch_add(1, Ordering::AcqRel) + 1)
    };
    tauri::async_runtime::spawn_blocking(move || {
        run(
            app,
            revision,
            frame,
            view,
            p,
            cap.min(16384) as u64 * 1024 * 1024,
            id,
        )
    })
    .await
    .map_err(msg)?
}
#[test]
fn bounded_integrity_and_cancel() {
    let id = TICKET.fetch_add(1, Ordering::AcqRel) + 1;
    let d = tempfile::tempdir().unwrap();
    let path = d.path().join("test.frame");
    let mut data = vec![5u8; 128];
    data.extend(Sha256::digest(&data));
    fs::write(&path, &data).unwrap();
    assert!(read(&path, 128).is_some());
    data[1] = 0;
    fs::write(&path, &data).unwrap();
    assert!(read(&path, 128).is_none());
    let mut b = Budget::scan(d.path(), 180).unwrap();
    assert!(b.reserve(160, id));
    assert!(!path.exists());
    let start = std::time::Instant::now();
    cancel_idle();
    assert!(!valid(id));
    assert!(start.elapsed() < Duration::from_millis(5));
}
