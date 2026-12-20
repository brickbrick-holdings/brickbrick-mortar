//! Per-source 48 kHz stereo envelopes. Each level has little endian
//! [left peak, right peak, left RMS, right RMS] u16 bins.
use crate::media::{atomic, msg, Studio, R};
use std::{
    collections::VecDeque,
    fs::File,
    io::BufReader,
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::SystemTime,
};

struct Index {
    frames: u64,
    input: IndexData,
}
enum IndexData {
    Memory(Arc<[u8]>),
    Stream(Mutex<BufReader<File>>),
}
type Cached = (PathBuf, SystemTime, u64, Arc<Index>);
fn open(path: &Path) -> R<Arc<Index>> {
    static FILES: OnceLock<Mutex<VecDeque<Cached>>> = OnceLock::new();
    let files = FILES.get_or_init(Default::default);
    let info = path.metadata().map_err(msg)?;
    let changed = info.modified().map_err(msg)?;
    let len = info.len();
    {
        let mut bank = files.lock().map_err(msg)?;
        if let Some(i) = bank
            .iter()
            .position(|e| e.0 == path && e.1 == changed && e.2 == len)
        {
            let item = bank.remove(i).unwrap();
            let result = item.3.clone();
            bank.push_back(item);
            return Ok(result);
        }
    }
    let mut file = File::open(path).map_err(msg)?;
    let mut header = [0u8; 16];
    let input = if len <= 8 << 20 {
        let mut data = vec![0u8; len as usize];
        file.read_exact(&mut data).map_err(msg)?;
        header.copy_from_slice(data.get(..16).ok_or("Incomplete waveform index")?);
        IndexData::Memory(data.into())
    } else {
        let mut file = BufReader::with_capacity(65536, file);
        file.read_exact(&mut header).map_err(msg)?;
        IndexData::Stream(Mutex::new(file))
    };
    let frames = u64::from_le_bytes(header[8..].try_into().unwrap());
    if &header[..8] != MAGIC
        || frames > 48000 * 86400
        || len != 16 + STRIDES.iter().map(|s| frames.div_ceil(*s) * 8).sum::<u64>()
    {
        return Err("Invalid waveform index".into());
    }
    let v = Arc::new(Index { frames, input });
    let mut bank = files.lock().map_err(msg)?;
    bank.retain(|e| e.0 != path);
    bank.push_back((path.to_owned(), changed, len, v.clone()));
    while bank.len() > 32
        || bank
            .iter()
            .map(|e| match &e.3.input {
                IndexData::Memory(m) => m.len(),
                _ => 65536,
            })
            .sum::<usize>()
            > 32 << 20
    {
        bank.pop_front();
    }
    Ok(v)
}

use std::{
    io::{Read, Seek, SeekFrom},
    path::Path,
};
const STRIDES: [u64; 3] = [64, 512, 4096];
const MAGIC: &[u8; 8] = b"MWAV0001";
#[derive(Default, Clone, Copy)]
struct Window {
    peak: [f32; 2],
    energy: [f64; 2],
    count: u64,
}
impl Window {
    fn add(&mut self, v: Self) {
        self.count += v.count;
        for c in 0..2 {
            self.peak[c] = self.peak[c].max(v.peak[c]);
            self.energy[c] += v.energy[c];
        }
    }
    fn write(self, b: &mut Vec<u8>) {
        for f in [
            self.peak[0],
            self.peak[1],
            (self.energy[0] / self.count as f64).sqrt() as f32,
            (self.energy[1] / self.count as f64).sqrt() as f32,
        ] {
            b.extend_from_slice(&((f.clamp(0., 1.) * 65535.).round() as u16).to_le_bytes())
        }
    }
}
#[derive(Default)]
pub struct Pyramid {
    frames: u64,
    bins: [Vec<u8>; 3],
    acc: [Window; 3],
}
impl Pyramid {
    pub fn push(&mut self, pcm: &[f32]) {
        for v in pcm.chunks_exact(2) {
            self.frames += 1;
            let w = &mut self.acc[0];
            for c in 0..2 {
                w.peak[c] = w.peak[c].max(v[c].abs());
                w.energy[c] += f64::from(v[c]).powi(2);
            }
            w.count += 1;
            if w.count == 64 {
                self.flush(false)
            }
        }
    }
    fn flush(&mut self, tail: bool) {
        for (level, step) in STRIDES.iter().enumerate() {
            let w = self.acc[level];
            if w.count == 0 || (!tail && w.count < *step) {
                continue;
            }
            w.write(&mut self.bins[level]);
            if level < 2 {
                self.acc[level + 1].add(w);
            }
            self.acc[level] = Window::default();
        }
    }
    pub fn save(mut self, path: &Path) -> R<()> {
        self.flush(true);
        let mut data = Vec::with_capacity(16 + self.bins.iter().map(Vec::len).sum::<usize>());
        data.extend_from_slice(MAGIC);
        data.extend_from_slice(&self.frames.to_le_bytes());
        for level in self.bins {
            data.extend_from_slice(&level);
        }
        atomic(path, &data)
    }
}
fn slice(path: &Path, start: f64, end: f64, columns: usize, stereo: bool) -> R<Vec<u8>> {
    if !(1..=32768).contains(&columns)
        || !(0.0..=86400.).contains(&start)
        || !(end > start && end <= 86401.)
    {
        return Err("Invalid waveform range".into());
    }
    let index = open(path)?;
    let frames = index.frames;
    let from = start * 48000.;
    let scale = (end - start) * 48000. / columns as f64;
    let mut offset = 16;
    let mut step = STRIDES[0];
    for &s in &STRIDES[1..] {
        if scale < s as f64 {
            break;
        }
        offset += frames.div_ceil(step) * 8;
        step = s;
    }
    let count = frames.div_ceil(step);
    let a = ((from as u64) / step).min(count);
    let b = ((end * 48000.).ceil() as u64).div_ceil(step).min(count);
    let at = offset + a * 8;
    let size = ((b - a) * 8) as usize;
    let mut buffer;
    let input = match &index.input {
        IndexData::Memory(data) => &data[at as usize..at as usize + size],
        IndexData::Stream(lock) => {
            let mut file = lock.lock().map_err(msg)?;
            file.seek(SeekFrom::Start(at)).map_err(msg)?;
            buffer = vec![0u8; size];
            file.read_exact(&mut buffer).map_err(msg)?;
            &buffer[..]
        }
    };
    let mut out = Vec::with_capacity(columns * if stereo { 8 } else { 4 });
    // Assign each bin to the physical column containing its leading sample.
    // At sub-bin zoom a column reads the bin under its center instead.
    for x in 0..columns {
        let lo = from + x as f64 * scale;
        let mut v = [0u16; 4];
        if lo < frames as f64 {
            let k = step as f64;
            let (l, r) = if scale < k {
                let i = ((lo + scale * 0.5) / k).floor() as u64;
                (i, i + 1)
            } else {
                ((lo / k).ceil() as u64, ((lo + scale) / k).ceil() as u64)
            };
            for i in l.max(a)..r.min(b) {
                let j = ((i - a) * 8) as usize;
                for c in 0..4 {
                    v[c] = v[c].max(u16::from_le_bytes([input[j + c * 2], input[j + c * 2 + 1]]));
                }
            }
        }
        if stereo {
            for value in v {
                out.extend_from_slice(&value.to_le_bytes());
            }
        } else {
            for value in [v[0].max(v[1]), v[2].max(v[3])] {
                out.extend_from_slice(&value.to_le_bytes());
            }
        }
    }
    Ok(out)
}
#[tauri::command]
pub async fn waveform_detail(
    map_index: Option<bool>,
    st: tauri::State<'_, Studio>,
    id: String,
    start_sec: f64,
    end_sec: f64,
    columns: usize,
    stereo: bool,
) -> R<tauri::ipc::Response> {
    let path = st.dir(&id)?.join("wave.bin");
    let missing = !path.is_file();
    let source = if missing { Some(st.source(&id)?) } else { None };
    let data = tokio::task::spawn_blocking(move || {
        if let Some(source) = source {
            static BUILD: std::sync::Mutex<()> = std::sync::Mutex::new(());
            let _guard = BUILD.lock().map_err(msg)?;
            if !path.is_file() {
                let info = mortar_codecs::inspect(&source)?;
                if !info.audio || !(0.0..=86400.).contains(&info.seconds) {
                    return Err("No compatible audio".into());
                }
                let mut p = Pyramid::default();
                mortar_codecs::decode_pcm(&source, 0., info.seconds, |_, s| {
                    p.push(s);
                    Ok(())
                })?;
                p.save(&path)?;
            }
        }
        // The viewport can map a short asset once, then answer zoom requests
        // from its packed bins without a browser network round trip per clip.
        // Long recordings always use bounded range reads.
        if map_index == Some(true) {
            if let IndexData::Memory(data) = &open(&path)?.input {
                return Ok(data.to_vec());
            }
        }
        slice(&path, start_sec, end_sec, columns, stereo)
    })
    .await
    .map_err(msg)??;
    Ok(tauri::ipc::Response::new(data))
}
// Deliver short, newly indexed audio with the import result. The WebView
// can answer its first viewport read without a second network-style fetch.
// Long assets and missing legacy indexes use the bounded lazy reader.
#[cfg(windows)]
pub async fn offer(window: &tauri::WebviewWindow, st: &Studio, id: &str) -> R<()> {
    if window.label() != "main" {
        return Ok(());
    }
    let path = st.dir(id)?.join("wave.bin");
    let packed = tokio::task::spawn_blocking(move || -> R<Option<Arc<[u8]>>> {
        if path.metadata().map_err(msg)?.len() > 2 << 20 {
            return Ok(None);
        }
        Ok(match &open(&path)?.input {
            IndexData::Memory(bytes) => Some(bytes.clone()),
            _ => None,
        })
    })
    .await
    .map_err(msg)??;
    if let Some(bytes) = packed {
        crate::native::preview::shared::send_binary(
            window,
            serde_json::json!({"mortarWave":id}),
            vec![bytes],
        )
        .await?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cold_pack_and_ranges() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("wave.bin");
        let mut bank = Pyramid::default();
        bank.push(&vec![0.25; 3 * 48000 * 2]);
        bank.save(&path).unwrap();
        let start = std::time::Instant::now();
        let index = open(&path).unwrap();
        let IndexData::Memory(bytes) = &index.input else {
            panic!("expected packed data")
        };
        let data = bytes.to_vec();
        let cold = start.elapsed();
        assert_eq!(&data[..8], MAGIC);
        let mut worst = std::time::Duration::ZERO;
        for cols in [17, 120, 1440].into_iter().cycle().take(31) {
            let start = std::time::Instant::now();
            let data = slice(&path, 0., 3., cols, true).unwrap();
            worst = worst.max(start.elapsed());
            assert_eq!(data.len(), cols * 8)
        }
        println!("Cold index read + pack {cold:?}, worst cached range {worst:?}");
        if !cfg!(debug_assertions) && std::env::var_os("MORTAR_TIMING_GATES").is_some() {
            assert!(cold <= std::time::Duration::from_millis(2));
            assert!(worst < std::time::Duration::from_micros(800));
        }
    }
    #[test]
    fn stereo_levels_and_partial_tail() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("wave.bin");
        let mut samples = vec![0f32; 96002];
        samples[48000] = 1.;
        samples[96001] = 0.5;
        let mut bank = Pyramid::default();
        for block in samples.chunks(222) {
            bank.push(block)
        }
        bank.save(&path).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().len(),
            16 + (751 + 94 + 12) * 8
        );
        for cols in [10, 90, 750, 1500] {
            let data = slice(&path, 0., 1., cols, true).unwrap();
            let high = data.chunks_exact(8).position(|c| c[1] == 255).unwrap();
            assert!(high.abs_diff(cols / 2) <= 1);
            assert_eq!(data[high * 8 + 3], 0);
        }
        let mono = slice(&path, 1., 1.00001, 1, false).unwrap();
        assert_eq!(mono[1], 128);
        assert!(slice(&path, 0., f64::NAN, 1, false).is_err());
    }
}
