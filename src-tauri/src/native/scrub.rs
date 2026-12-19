//! Session-only, source-time seek index for reduced Windows previews.
//! An anonymous file contains half-resolution NV12 before any edits. Import,
//! playback and shutdown never wait for indexing. Full preview and exports
//! always bypass this file. Only the current output ring holds composed frames.
use super::*;
use crate::model::Asset;
use std::{
    collections::VecDeque,
    fs::File,
    sync::{
        mpsc::{sync_channel, SyncSender},
        Mutex,
    },
};
const LIMIT: usize = 256 << 20;
struct Entry {
    id: String,
    file: File,
    first: f64,
    period: f64,
    width: u32,
    height: u32,
    len: usize,
    frames: usize,
    matrix: f32,
}
#[derive(Default)]
struct Index {
    entries: VecDeque<Entry>,
    queued: Vec<String>,
}
fn index() -> std::sync::MutexGuard<'static, Index> {
    static BANK: OnceLock<Mutex<Index>> = OnceLock::new();
    BANK.get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}
struct Job {
    id: String,
    path: PathBuf,
    start: f64,
    duration: f64,
}
pub fn schedule(a: &Asset, path: PathBuf, start: f64) {
    if a.kind != "video"
        || a.width.max(a.height) < 1280
        || a.width.max(a.height) > 3840
        || a.width % 8 != 0
        || a.height % 4 != 0
    {
        return;
    }
    static QUEUE: OnceLock<Option<SyncSender<Job>>> = OnceLock::new();
    let Some(tx) = QUEUE.get_or_init(|| {
        let (tx, rx) = sync_channel::<Job>(2);
        std::thread::Builder::new()
            .name("mortar-scrub".into())
            .spawn(move || {
                while let Ok(job) = rx.recv() {
                    let _ = build(&job);
                    index().queued.retain(|id| id != &job.id);
                }
            })
            .ok()?;
        Some(tx)
    }) else {
        return;
    };
    let mut bank = index();
    if bank.queued.contains(&a.id)
        || bank.entries.iter().any(|e| {
            e.id == a.id
                && start >= e.first - e.period / 2.
                && start < e.first + e.frames as f64 * e.period
        })
    {
        return;
    }
    if tx
        .try_send(Job {
            id: a.id.clone(),
            path,
            start,
            duration: a.duration_sec,
        })
        .is_ok()
    {
        bank.queued.push(a.id.clone());
    }
}
fn build(job: &Job) -> Option<()> {
    let mut reader = mortar_codecs::Reader::surface(&job.path).ok()?;
    let (_, period) = reader.frame_clock()?;
    if !(1. / 121.0..=1. / 5.).contains(&period) {
        return None;
    }
    let first = (job.start / period).floor() * period;
    let frame = reader.frame_surface(first).ok()?;
    let (w, h, matrix) = (frame.width / 2, frame.height / 2, frame.format);
    if w % 4 != 0 || h % 2 != 0 || w == 0 || h == 0 || w.max(h) > 1920 {
        return None;
    }
    let len = w as usize * h as usize * 3 / 2;
    let frames = (((job.duration - first) / period).round() as usize).min(LIMIT / len);
    if frames < 2 {
        return None;
    }
    let path = job.path.parent()?.parent()?.parent()?;
    let file = tempfile::tempfile_in(path).ok()?;

    {
        let mut bank = index();
        bank.entries.retain(|e| e.id != job.id);
        while bank.entries.iter().map(|e| e.frames * e.len).sum::<usize>() + frames * len > LIMIT {
            bank.entries.pop_front()?;
        }
        bank.entries.push_back(Entry {
            id: job.id.clone(),
            file,
            first,
            period,
            width: w,
            height: h,
            len,
            frames: 0,
            matrix,
        });
    }
    let mut output = vec![0; len];
    for n in 0..frames {
        let t = first + period * n as f64;
        let f = reader.frame_surface(t).ok()?;
        if f.format != matrix || f.width != 2 * w || f.height != 2 * h || f.bytes.len() != len * 4 {
            break;
        }
        half(f.bytes, &mut output, w as usize, h as usize);
        // Stop at variable cadence, a duplicate sample or an edit-list discontinuity.
        if (reader.frame_clock()?.0 - t).abs() > period * 0.2 {
            break;
        }
        use std::os::windows::fs::FileExt;
        let mut bank = index();
        let entry = bank.entries.iter_mut().find(|e| e.id == job.id)?;
        let mut bytes = &output[..];
        while !bytes.is_empty() {
            let written = entry
                .file
                .seek_write(bytes, ((n + 1) * len - bytes.len()) as u64)
                .ok()?;
            if written == 0 {
                return None;
            }
            bytes = &bytes[written..];
        }
        entry.frames = n + 1;
    }
    Some(())
}
fn half(src: &[u8], dst: &mut [u8], w: usize, h: usize) {
    let (input_y, input_uv) = src.split_at(w * h * 4);
    let (y, uv) = dst.split_at_mut(w * h);
    // Average chroma pairs independently so U never leaks into V.
    for (input, output, step) in [(input_y, y, 1), (input_uv, uv, 2)] {
        for (row, lines) in output.chunks_exact_mut(w).zip(input.chunks_exact(w * 4)) {
            for (i, p) in row.iter_mut().enumerate() {
                let x = i * 2 - i % step;
                *p = ((lines[x] as u16
                    + lines[x + step] as u16
                    + lines[2 * w + x] as u16
                    + lines[2 * w + x + step] as u16
                    + 2)
                    / 4) as u8;
            }
        }
    }
}
pub struct Picture {
    data: Vec<u8>,
    w: u32,
    h: u32,
    matrix: f32,
}
impl Picture {
    pub fn surface(&self) -> FrameSurface<'_> {
        FrameSurface {
            bytes: &self.data,
            width: self.w,
            height: self.h,
            format: self.matrix,
        }
    }
}
pub fn read(id: &str, at: f64, w: u32, h: u32) -> Option<Picture> {
    use std::os::windows::fs::FileExt;
    let mut bank = index();
    let e = bank.entries.iter_mut().find(|e| e.id == id)?;
    if w > e.width || h > e.height || at < e.first - e.period / 2. {
        return None;
    }
    let n = ((at - e.first) / e.period).round() as usize;
    if n >= e.frames {
        return None;
    }
    let mut data = vec![0; e.len];
    if e.file.seek_read(&mut data, (e.len * n) as u64).ok()? != e.len {
        return None;
    }
    Some(Picture {
        data,
        w: e.width,
        h: e.height,
        matrix: e.matrix,
    })
}
#[test]
fn averages_planes_without_chroma_leak() {
    let mut src = vec![0; 48];
    for (i, p) in src[..32].iter_mut().enumerate() {
        *p = i as u8
    }
    for pair in src[32..].chunks_exact_mut(2) {
        pair.copy_from_slice(&[77, 151]);
    }
    let mut output = vec![0; 12];
    half(&src, &mut output, 4, 2);
    assert_eq!(output, [5, 7, 9, 11, 21, 23, 25, 27, 77, 151, 77, 151]);
}
