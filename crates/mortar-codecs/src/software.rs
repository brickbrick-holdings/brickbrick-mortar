//! Portable AVC and AAC-LC writer. No platform APIs or codec dependencies.
pub use avc::Quality;
mod aac;
mod avc;
mod mp4;
pub mod stems;
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::Path,
};
#[derive(Default)]
struct Bits {
    data: Vec<u8>,
    len: usize,
}
impl Bits {
    fn push(&mut self, v: usize, n: usize) {
        for k in (0..n).rev() {
            if self.len % 8 == 0 {
                self.data.push(0)
            }
            self.data[self.len / 8] |= (((v >> k) & 1) as u8) << (7 - self.len % 8);
            self.len += 1;
        }
    }
    fn se(&mut self, value: i32) {
        self.ue((value.unsigned_abs() * 2) as usize - usize::from(value > 0));
    }
    fn ue(&mut self, u: usize) {
        let n = (u + 1).ilog2() as usize;
        self.push(u + 1, n * 2 + 1)
    }
    fn rbsp(mut self, h: u8) -> Vec<u8> {
        self.push(1, 1);
        let mut out = Vec::with_capacity(self.data.len() + 1);
        out.push(h);
        let mut zeros = 0;
        for b in self.data {
            if b < 4 && zeros >= 2 {
                out.push(3);
                zeros = 0
            }
            out.push(b);
            zeros = if b == 0 { zeros + 1 } else { 0 };
        }
        out
    }
}
pub struct Writer {
    out: BufWriter<File>,
    video: avc::Stream,
    yuv: Vec<u8>,
    delayed: Vec<u8>,
    audio: aac::Stream,
    #[cfg(all(target_os = "macos", feature = "system-media"))]
    platform_audio: Option<platform_aac::Stream>,
    mux: mp4::Index,

    buf: Vec<f32>,
}
impl Writer {
    pub fn new(path: &Path, w: u32, h: u32, fps: f64) -> Result<Self, String> {
        if !(2..=4096).contains(&w)
            || !(2..=4096).contains(&h)
            || (w | h) % 2 != 0
            || !(1.0..=120.).contains(&fps)
        {
            return Err("AVC requires an even frame size and a valid frame rate".into());
        }
        let video = avc::Stream::new(w as usize, h as usize, fps)?;
        let mut out = BufWriter::new(
            File::options()
                .read(true)
                .write(true)
                .create(true)
                .truncate(true)
                .open(path)
                .map_err(|e| e.to_string())?,
        );
        let mux =
            mp4::Index::open(&mut out, w, h, fps, video.config()).map_err(|e| e.to_string())?;
        Ok(Self {
            out,
            video,
            yuv: vec![],
            delayed: vec![],
            audio: aac::Stream::new(),
            #[cfg(all(target_os = "macos", feature = "system-media"))]
            platform_audio: None,
            mux,

            buf: vec![],
        })
    }
    #[cfg(not(windows))]
    pub(crate) fn encoded(
        &mut self,
        data: &[u8],
        config: &[u8],
        sync: bool,
        main10: bool,
        pcm: &[f32],
    ) -> Result<(), String> {
        self.mux
            .packet(&mut self.out, data, config, sync, main10)
            .map_err(|e| e.to_string())?;
        self.buf.extend_from_slice(pcm);
        self.flush_pcm().map_err(|e| e.to_string())
    }
    fn flush_pcm(&mut self) -> std::io::Result<()> {
        let mut consumed = 0;
        for block in self.buf.chunks_exact(2048) {
            #[cfg(all(target_os = "macos", feature = "system-media"))]
            if let Some(encoder) = &mut self.platform_audio {
                if let Some(bytes) = encoder.packet(block) {
                    self.mux.audio(&mut self.out, &bytes)?;
                    consumed += 2048;
                    continue;
                }
                if encoder.started {
                    return Err(std::io::Error::other("AudioToolbox stopped encoding AAC"));
                }
                self.platform_audio = None;
            }
            let data = self.audio.packet(block);
            self.mux.audio(&mut self.out, &data)?;
            consumed += 2048;
        }
        self.buf.drain(..consumed);
        Ok(())
    }
    #[cfg(all(target_os = "macos", feature = "system-media"))]
    pub(crate) fn enable_audio_toolbox(&mut self) {
        self.platform_audio = platform_aac::Stream::new()
    }
    pub fn key_interval(mut self, keyint: usize) -> Self {
        self.video.keyint = keyint.min(240);
        self
    }
    pub fn audio_kbps(mut self, rate: usize) -> Self {
        self.audio.kbps = rate.clamp(96, 320);
        self
    }
    pub fn quality(mut self, q: Quality) -> Self {
        if self.mux.frames() == 0 {
            self.video.quality = q;
            self.mux.config = self.video.config();
        }
        self
    }
    pub fn frame(&mut self, rgb: &[u8], pcm: &[f32]) -> Result<(), String> {
        if pcm.len() % 2 != 0 {
            return Err("Incomplete stereo pair".into());
        }
        crate::nv12_into(
            rgb,
            self.video.w,
            self.video.h,
            if self.video.h >= 720 {
                crate::ColorMatrix::Bt709
            } else {
                crate::ColorMatrix::Bt601
            },
            &mut self.yuv,
        )?;
        let yuv = std::mem::take(&mut self.yuv);
        let result = self.frame_nv12(&yuv, pcm);
        self.yuv = yuv;
        result
    }
    pub fn frame_nv12(&mut self, yuv: &[u8], pcm: &[f32]) -> Result<(), String> {
        if yuv.len() != self.video.w * self.video.h * 3 / 2 || pcm.len() % 2 != 0 {
            return Err("Invalid NV12 frame or incomplete stereo pair".into());
        }
        if !self.delayed.is_empty() {
            let mut frame = std::mem::take(&mut self.delayed);
            if let Some((anchor, b)) = self.video.pair(&frame, yuv) {
                self.mux
                    .video(&mut self.out, &anchor, false, 1)
                    .map_err(|e| e.to_string())?;
                self.mux
                    .video(&mut self.out, &b, false, -1)
                    .map_err(|e| e.to_string())?;
            } else {
                self.write_anchor(&frame)?;
                self.write_anchor(yuv)?;
            }
            frame.clear();
            self.delayed = frame;
        } else if self.video.can_delay() {
            self.delayed.extend_from_slice(yuv);
        } else {
            self.write_anchor(yuv)?;
        }
        self.buf.extend_from_slice(pcm);
        self.flush_pcm().map_err(|e| e.to_string())
    }
    fn write_anchor(&mut self, yuv: &[u8]) -> Result<(), String> {
        let (bytes, key) = self.video.encode(yuv);
        self.mux
            .video(&mut self.out, &bytes, key, 0)
            .map_err(|e| e.to_string())
    }
    pub fn finish(mut self) -> Result<(), String> {
        if !self.delayed.is_empty() {
            let tail = std::mem::take(&mut self.delayed);
            self.write_anchor(&tail)?;
        }
        self.buf
            .resize(self.buf.len().div_ceil(2048) * 2048 + 2048, 0.);
        self.flush_pcm().map_err(|e| e.to_string())?;
        self.mux.close(&mut self.out).map_err(|e| e.to_string())?;
        self.out.flush().map_err(|e| e.to_string())
    }
}

#[cfg(all(target_os = "macos", feature = "system-media"))]
mod platform_aac {
    use std::ffi::c_void;
    extern "C" {
        fn mort_aac_open() -> *mut c_void;
        fn mort_aac_packet(c: *mut c_void, src: *const f32, dst: *mut u8, capacity: i32) -> i32;
        fn mort_aac_close(c: *mut c_void);
    }
    pub struct Stream {
        inner: std::ptr::NonNull<c_void>,
        pub started: bool,
    }
    impl Stream {
        pub fn new() -> Option<Self> {
            Some(Self {
                inner: std::ptr::NonNull::new(unsafe { mort_aac_open() })?,
                started: false,
            })
        }
        pub fn packet(&mut self, pcm: &[f32]) -> Option<Vec<u8>> {
            if pcm.len() != 2048 {
                return None;
            }
            let mut data = vec![0; 8192];
            let count = unsafe {
                mort_aac_packet(self.inner.as_ptr(), pcm.as_ptr(), data.as_mut_ptr(), 8192)
            };
            if count <= 0 || count > 8192 {
                return None;
            }
            data.truncate(count as usize);
            self.started = true;
            Some(data)
        }
    }
    impl Drop for Stream {
        fn drop(&mut self) {
            unsafe { mort_aac_close(self.inner.as_ptr()) }
        }
    }
}
