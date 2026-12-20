use super::{Info, Result};
use std::{
    ffi::{c_char, c_void, CString},
    os::unix::ffi::OsStrExt,
    path::Path,
    ptr::NonNull,
};
extern "C" {
    fn mort_open(
        path: *const c_char,
        audio: i32,
        w: *mut i32,
        h: *mut i32,
        a: *mut i32,
        t: *mut f64,
    ) -> *mut c_void;
    fn mort_surface_format(raw: *mut c_void) -> i32;
    fn mort_close(raw: *mut c_void);
    fn mort_read(raw: *mut c_void, at: f64, out: *mut u8, len: i32) -> i32;
}
struct Track(NonNull<c_void>);
impl Drop for Track {
    fn drop(&mut self) {
        unsafe { mort_close(self.0.as_ptr()) }
    }
}
impl Track {
    fn open(p: &Path, audio: bool) -> Result<(Self, Info)> {
        Self::mode(p, audio as i32)
    }
    fn mode(p: &Path, mode: i32) -> Result<(Self, Info)> {
        let audio = mode == 1;
        let path = CString::new(p.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
        let (mut w, mut h, mut a, mut t) = (0, 0, 0, 0.);
        let handle = Self(
            NonNull::new(unsafe { mort_open(path.as_ptr(), mode, &mut w, &mut h, &mut a, &mut t) })
                .ok_or("No system decoder for this stream. Use compatibility mode in Settings.")?,
        );
        if !(0.001..=86400.).contains(&t)
            || !audio && (w < 1 || h < 1 || w as i64 * h as i64 > 64_000_000)
        {
            return Err("Invalid media dimensions or duration".into());
        }
        Ok((
            handle,
            Info {
                seconds: t,
                width: w as u32,
                height: h as u32,
                audio: a != 0,
                still: false,
            },
        ))
    }
    fn read(&mut self, t: f64, dst: &mut [u8]) -> Result<usize> {
        let n = unsafe { mort_read(self.0.as_ptr(), t, dst.as_mut_ptr(), dst.len() as i32) };
        usize::try_from(n).map_err(|_| "Could not read media sample".into())
    }
}
pub fn inspect(p: &Path) -> Result<Info> {
    Track::open(p, false)
        .or_else(|_| Track::open(p, true))
        .map(|x| x.1)
}
pub struct Reader {
    track: Track,
    pub packed: Option<Vec<u8>>,
    image: image::RgbaImage,
    #[cfg(target_os = "macos")]
    rgba: image::RgbaImage,
}
impl Reader {
    pub fn open(p: &Path) -> Result<Self> {
        Self::create(p, false)
    }
    pub fn high_precision(p: &Path) -> Result<Self> {
        Self::create(p, true)
    }
    fn create(p: &Path, high: bool) -> Result<Self> {
        let (track, i) = Track::mode(p, if high { 2 } else { 0 })?;
        if high && (i.width | i.height) & 1 != 0 {
            return Err("P010 requires even dimensions".into());
        }
        Ok(Self {
            track,
            packed: high.then(|| vec![0; i.width as usize * i.height as usize * 3]),
            image: image::RgbaImage::new(i.width, i.height),
            #[cfg(target_os = "macos")]
            rgba: image::RgbaImage::new(0, 0),
        })
    }
    pub fn at_p010(&mut self, t: f64) -> Result<super::FrameSurface<'_>> {
        let data = self.packed.as_mut().ok_or("Expected a P010 decoder")?;
        if self.track.read(t, data)? != data.len() {
            return Err("Incomplete P010 video frame".into());
        }
        let format = unsafe { mort_surface_format(self.track.0.as_ptr()) };
        if !(3..=5).contains(&format) {
            return Err("Unexpected video format".into());
        }
        Ok(super::FrameSurface {
            bytes: data,
            width: self.image.width(),
            height: self.image.height(),
            format: format as f32,
        })
    }
    pub fn at(&mut self, t: f64) -> Result<&image::RgbaImage> {
        if self.packed.is_some() {
            return Err("Use frame_surface for P010".into());
        }
        #[cfg(target_os = "macos")]
        {
            self.native_at(t)?;
            self.rgba.clone_from(&self.image);
            for px in self.rgba.pixels_mut() {
                px.0.swap(0, 2);
            }
            Ok(&self.rgba)
        }
        #[cfg(not(target_os = "macos"))]
        self.native_at(t)
    }
    pub fn native_at(&mut self, t: f64) -> Result<&image::RgbaImage> {
        if self.track.read(t, self.image.as_mut())? != self.image.as_raw().len() {
            return Err("No image at the requested time".into());
        }
        Ok(&self.image)
    }
}
pub fn decode_pcm(
    p: &Path,
    at: f64,
    duration: f64,
    mut visit: impl FnMut(usize, &[f32]) -> Result<()>,
) -> Result<()> {
    let (mut track, _) = Track::open(p, true)?;
    let mut data = vec![0; 1024 * 1024];
    let mut i = 0;
    let limit = (duration * 48000.).round() as usize;
    while i < limit {
        let n = track.read(if i == 0 { at } else { -1. }, &mut data)?;
        if n < 8 {
            break;
        }
        let samples = data[..n]
            .chunks_exact(4)
            .take(2 * (limit - i))
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect::<Vec<_>>();
        visit(i, &samples)?;
        i += samples.len() / 2;
    }
    Ok(())
}
pub fn pcm(p: &Path, at: f64, duration: f64) -> Result<Vec<f32>> {
    if !(0.0..=600.).contains(&duration) {
        return Err("Invalid audio block".into());
    }
    let mut out = vec![];
    decode_pcm(p, at, duration, |_, b| {
        out.extend(b);
        Ok(())
    })?;
    Ok(out)
}

extern "C" {
    fn mort_avc_open(w: i32, h: i32, rate: i32, keyint: i32, candidate: i32) -> *mut c_void;
    fn mort_avc_close(d: *mut c_void);
    fn mort_avc_packet(
        d: *mut c_void,
        src: *const u8,
        out: *mut u8,
        cap: i32,
        config: *mut u8,
        cfglen: *mut i32,
        sync: *mut i32,
    ) -> i32;
}
struct Device(NonNull<c_void>);
impl Drop for Device {
    fn drop(&mut self) {
        unsafe { mort_avc_close(self.0.as_ptr()) }
    }
}
pub struct Writer {
    inner: crate::software::Writer,
    device: Option<Device>,
    first: bool,
    main10: bool,
    candidate: i32,
    rate: i32,
    keyint: i32,
    w: usize,
    h: usize,
    packet: Vec<u8>,
}
impl Writer {
    pub fn new(path: &Path, w: u32, h: u32, fps: f64) -> Result<Self> {
        Self::with_gop(path, w, h, fps, (fps * 2.).round() as i32, false)
    }
    pub fn proxy(path: &Path, w: u32, h: u32, fps: f64) -> Result<Self> {
        Self::scrub(path, w, h, fps, 3)
    }
    pub fn scrub(path: &Path, w: u32, h: u32, fps: f64, interval: u32) -> Result<Self> {
        if !(1..=4).contains(&interval) {
            return Err("Invalid scrub interval".into());
        }
        Self::with_gop(path, w, h, fps, interval as i32, false)
    }
    pub fn main10(path: &Path, w: u32, h: u32, fps: f64) -> Result<Self> {
        Self::with_gop(path, w, h, fps, (fps * 2.).round() as i32, true)
    }
    fn with_gop(path: &Path, w: u32, h: u32, fps: f64, keyint: i32, main10: bool) -> Result<Self> {
        let mut inner =
            crate::software::Writer::new(path, w, h, fps)?.key_interval(keyint as usize);
        #[cfg(target_os = "macos")]
        inner.enable_audio_toolbox();
        let mut candidate = if main10 { 4 } else { 0 };
        let rate = (fps * 1000.).round() as i32;
        let device = Self::next_device(&mut candidate, w as i32, h as i32, rate, keyint, main10);
        if main10 && device.is_none() {
            return Err("No HEVC Main 10 hardware encoder is available".into());
        }
        Ok(Self {
            main10,
            inner,
            device,
            candidate,
            keyint,
            rate,
            first: true,
            w: w as usize,
            h: h as usize,
            packet: vec![],
        })
    }
    fn next_device(
        index: &mut i32,
        w: i32,
        h: i32,
        rate: i32,
        keyint: i32,
        main10: bool,
    ) -> Option<Device> {
        while *index < if main10 { 6 } else { 4 } {
            let candidate = *index;
            *index += 1;
            if let Some(ptr) = NonNull::new(unsafe { mort_avc_open(w, h, rate, keyint, candidate) })
            {
                return Some(Device(ptr));
            }
        }
        None
    }
    pub fn frame(&mut self, rgb: &[u8], audio: &[f32]) -> Result<()> {
        if self.device.is_none() {
            return self.inner.frame(rgb, audio);
        }
        self.frame_nv12(&crate::nv12(rgb, self.w, self.h)?, audio)
    }
    pub fn frame_nv12(&mut self, data: &[u8], audio: &[f32]) -> Result<()> {
        if self.main10 {
            return Err("A Main 10 export requires P010 frames".into());
        }
        self.send(data, audio)
    }
    pub fn frame_p010(&mut self, data: &[u8], audio: &[f32]) -> Result<()> {
        if !self.main10 {
            return Err("Open a Main 10 stream first".into());
        }
        self.send(data, audio)
    }
    fn send(&mut self, data: &[u8], audio: &[f32]) -> Result<()> {
        if data.len() != self.w * self.h * 3 / (if self.main10 { 1 } else { 2 })
            || audio.len() % 2 != 0
        {
            return Err("Invalid NV12 frame or incomplete stereo pair".into());
        }
        let Some(device) = &self.device else {
            if self.main10 {
                return Err(
                    "The device rejected HEVC Main 10. Choose H.264 or another encoder.".into(),
                );
            }
            return self.inner.frame_nv12(data, audio);
        };
        let mut config = [0u8; 4096];
        let mut len = config.len() as i32;
        let mut sync = 0;
        self.packet.resize((data.len() * 4).max(1048576), 0);
        let n = unsafe {
            mort_avc_packet(
                device.0.as_ptr(),
                data.as_ptr(),
                self.packet.as_mut_ptr(),
                self.packet.len() as i32,
                config.as_mut_ptr(),
                &mut len,
                &mut sync,
            )
        };
        if n <= 0 || len < 7 || len > 4096 || self.first && sync == 0 {
            if !self.first {
                return Err(
                    "Hardware encoder stopped. Retry with the Mortar software encoder.".into(),
                );
            }
            self.device = Self::next_device(
                &mut self.candidate,
                self.w as i32,
                self.h as i32,
                self.rate,
                self.keyint,
                self.main10,
            );
            return self.send(data, audio);
        }
        if self.main10 && (len < 23 || config[0] != 1 || config[17] & 7 != 2 || config[18] & 7 != 2)
        {
            return Err("Hardware did not deliver 10-bit HEVC".into());
        }
        self.first = false;
        self.inner.encoded(
            &self.packet[..n as usize],
            &config[..len as usize],
            sync != 0,
            self.main10,
            audio,
        )
    }
    pub fn finish(self) -> Result<()> {
        self.inner.finish()
    }
}
