use std::path::Path;
pub type Result<T> = std::result::Result<T, String>;
#[derive(Clone, Debug, Default)]
pub struct Info {
    pub seconds: f64,
    pub width: u32,
    pub height: u32,
    pub audio: bool,
    pub still: bool,
}
pub fn inspect(path: &Path) -> Result<Info> {
    if matches!(
        path.extension()
            .and_then(|x| x.to_str())
            .unwrap_or_default()
            .to_lowercase()
            .as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "bmp"
    ) {
        let (width, height) = image::image_dimensions(path).map_err(|e| e.to_string())?;
        if width as u64 * height as u64 > 64_000_000 {
            return Err("Image exceeds 64 megapixels".into());
        }
        return Ok(Info {
            width,
            height,
            still: true,
            ..Info::default()
        });
    }
    platform::inspect(path)
}
pub struct FrameSurface<'a> {
    pub bytes: &'a [u8],
    pub width: u32,
    pub height: u32,
    // 0 RGBA, 1 limited 601, 2 limited 709, -1 BGRA.
    // 3 P010 709, 4 P010 BT.2020 PQ, 5 P010 601.
    pub format: f32,
}
impl<'a> FrameSurface<'a> {
    pub fn rgba(image: &'a image::RgbaImage) -> Self {
        Self {
            bytes: image.as_raw(),
            width: image.width(),
            height: image.height(),
            format: 0.,
        }
    }
}
pub struct Reader {
    data: Option<platform::Reader>,
    still: Option<image::RgbaImage>,
}
impl Reader {
    /// Request a high precision video surface. Never upgrade a decoded
    /// eight-bit HEVC image to a nominal ten-bit surface.
    pub fn high_precision(path: &Path) -> Result<Self> {
        if inspect(path)?.still {
            return Self::open(path);
        }
        Ok(Self {
            data: Some(platform::Reader::high_precision(path)?),
            still: None,
        })
    }
    pub fn surface(path: &Path) -> Result<Self> {
        #[cfg(windows)]
        if !inspect(path)?.still {
            if let Ok(r) = platform::Reader::format(path, true) {
                return Ok(Self {
                    data: Some(r),
                    still: None,
                });
            }
        }
        Self::open(path)
    }
    #[cfg(windows)]
    pub fn frame_clock(&self) -> Option<(f64, f64)> {
        self.data
            .as_ref()
            .filter(|r| r.yuv)
            .map(|r| r.frame_clock())
    }
    pub fn frame_period(&self) -> Option<f64> {
        #[cfg(windows)]
        {
            self.data
                .as_ref()
                .map(|r| r.frame_clock().1)
                .filter(|v| (1. / 241.0..=1.).contains(v))
        }
        #[cfg(not(windows))]
        {
            None
        }
    }
    pub fn frame_surface(&mut self, seconds: f64) -> Result<FrameSurface<'_>> {
        if !seconds.is_finite() || seconds < 0. {
            return Err("Invalid seek time".into());
        }
        #[cfg(windows)]
        if self.is_yuv() {
            let r = self.data.as_mut().unwrap();
            let (bytes, width, height, format) = r.at_nv12(seconds)?;
            return Ok(FrameSurface {
                bytes,
                width,
                height,
                format,
            });
        }
        #[cfg(not(windows))]
        if self.data.as_ref().is_some_and(|r| r.packed.is_some()) {
            return self.data.as_mut().unwrap().at_p010(seconds);
        }
        #[cfg(target_os = "macos")]
        if let Some(r) = &mut self.data {
            let mut frame = FrameSurface::rgba(r.native_at(seconds)?);
            frame.format = -1.;
            return Ok(frame);
        }
        #[cfg(target_os = "macos")]
        {
            Ok(FrameSurface::rgba(
                self.still.as_ref().ok_or("Missing still")?,
            ))
        }
        #[cfg(not(target_os = "macos"))]
        {
            Ok(FrameSurface::rgba(self.at(seconds)?))
        }
    }
    pub fn is_yuv(&self) -> bool {
        #[cfg(windows)]
        {
            self.data.as_ref().is_some_and(|r| r.yuv)
        }
        #[cfg(not(windows))]
        {
            false
        }
    }
    pub fn open(path: &Path) -> Result<Self> {
        let info = inspect(path)?;
        if info.still {
            return Ok(Self {
                data: None,
                still: Some(image::open(path).map_err(|e| e.to_string())?.into_rgba8()),
            });
        }
        Ok(Self {
            data: Some(platform::Reader::open(path)?),
            still: None,
        })
    }
    pub fn at(&mut self, seconds: f64) -> Result<&image::RgbaImage> {
        if !seconds.is_finite() || seconds < 0. {
            return Err("Invalid seek time".into());
        }
        if let Some(s) = &self.still {
            return Ok(s);
        }
        self.data.as_mut().ok_or("No video stream")?.at(seconds)
    }
}
#[cfg(windows)]
#[path = "windows.rs"]
mod platform;
#[cfg(not(windows))]
#[path = "system.rs"]
mod platform;
pub use platform::Writer;
pub use platform::{decode_pcm, pcm};
