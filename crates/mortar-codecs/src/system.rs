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
        let path = CString::new(p.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
        let (mut w, mut h, mut a, mut t) = (0, 0, 0, 0.);
        let handle = Self(
            NonNull::new(unsafe {
                mort_open(path.as_ptr(), audio as i32, &mut w, &mut h, &mut a, &mut t)
            })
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
    image: image::RgbaImage,
}
impl Reader {
    pub fn open(p: &Path) -> Result<Self> {
        let (track, i) = Track::open(p, false)?;
        Ok(Self {
            track,
            image: image::RgbaImage::new(i.width, i.height),
        })
    }
    pub fn at(&mut self, t: f64) -> Result<&image::RgbaImage> {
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
