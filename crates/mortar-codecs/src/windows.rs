//! Windows codec driver. All COM handles stay on the thread that opened them.
use super::{Info, Result};
use std::{os::windows::ffi::OsStrExt, path::Path, sync::OnceLock};
use windows::{
    core::{Result as Win, GUID, PCWSTR},
    Win32::{
        Media::MediaFoundation::*,
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
    },
};
const V: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
const A: u32 = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;
const CLOCK: f64 = 10_000_000.;
fn msg(e: windows::core::Error) -> String {
    format!("Windows media: {e}")
}
// Each guard must be released on its originating thread, after the COM
// interfaces it protects. Never uninitialize COM from a TLS destructor.
struct Apartment(bool, std::marker::PhantomData<*mut ()>);
impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() }
        }
    }
}
fn apartment() -> Result<Apartment> {
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if hr != windows::Win32::Foundation::RPC_E_CHANGED_MODE {
        hr.ok().map_err(msg)?;
    }
    let guard = Apartment(hr.is_ok(), std::marker::PhantomData);
    static INIT: OnceLock<Result<()>> = OnceLock::new();
    INIT.get_or_init(|| unsafe { MFStartup(MF_VERSION, MFSTARTUP_FULL).map_err(msg) })
        .clone()?;
    Ok(guard)
}
fn wide(p: &Path) -> Vec<u16> {
    // MF treats verbatim drive paths from canonicalize as network URLs.
    let p = p
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .filter(|s| s.as_bytes().get(1) == Some(&b':'))
        .map(Path::new)
        .unwrap_or(p);
    p.as_os_str().encode_wide().chain([0]).collect()
}
unsafe fn attributes(hardware: bool) -> Win<IMFAttributes> {
    let mut a = None;
    MFCreateAttributes(&mut a, 3)?;
    let a = a.unwrap();
    a.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, hardware as u32)?;
    Ok(a)
}
fn source(p: &Path) -> Result<IMFSourceReader> {
    let path = wide(p);
    unsafe {
        let a = attributes(true).map_err(msg)?;
        a.SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1)
            .map_err(msg)?;
        MFCreateSourceReaderFromURL(PCWSTR(path.as_ptr()), &a).map_err(msg)
    }
}
pub fn inspect(p: &Path) -> Result<Info> {
    let _apartment = apartment()?;
    let reader = source(p)?;
    unsafe {
        let t = reader
            .GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE.0 as u32, &MF_PD_DURATION)
            .map_err(msg)?;
        let seconds = u64::try_from(&t).map_err(msg)? as f64 / CLOCK;
        let size = reader
            .GetNativeMediaType(V, 0)
            .and_then(|v| v.GetUINT64(&MF_MT_FRAME_SIZE))
            .unwrap_or(0);
        let audio = reader.GetNativeMediaType(A, 0).is_ok();
        let (width, height) = ((size >> 32) as u32, size as u32);
        if width as u64 * height as u64 > 64_000_000
            || seconds > 86400.
            || seconds <= 0.
            || (!audio && size == 0)
        {
            return Err("Unsupported streams or duration".into());
        }
        Ok(Info {
            seconds,
            width,
            height,
            audio,
            still: false,
        })
    }
}
unsafe fn media(major: GUID, sub: GUID) -> Win<IMFMediaType> {
    let t = MFCreateMediaType()?;
    t.SetGUID(&MF_MT_MAJOR_TYPE, &major)?;
    t.SetGUID(&MF_MT_SUBTYPE, &sub)?;
    Ok(t)
}
unsafe fn audio(aac: bool) -> Win<IMFMediaType> {
    let t = media(
        MFMediaType_Audio,
        if aac {
            MFAudioFormat_AAC
        } else {
            MFAudioFormat_PCM
        },
    )?;
    t.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 2)?;
    t.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
    t.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, 48000)?;
    t.SetUINT32(
        &MF_MT_AUDIO_AVG_BYTES_PER_SECOND,
        if aac { 20000 } else { 192000 },
    )?;
    if !aac {
        t.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 4)?;
    }
    Ok(t)
}
unsafe fn select(reader: &IMFSourceReader, stream: u32, t: IMFMediaType) -> Win<()> {
    reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
    reader.SetStreamSelection(stream, true)?;
    reader.SetCurrentMediaType(stream, None, &t)
}
fn next(reader: &IMFSourceReader, stream: u32) -> Result<Option<(i64, Vec<u8>)>> {
    for _ in 0..64 {
        let (mut flags, mut at, mut sample) = (0, 0, None);
        unsafe {
            reader
                .ReadSample(
                    stream,
                    0,
                    None,
                    Some(&mut flags),
                    Some(&mut at),
                    Some(&mut sample),
                )
                .map_err(msg)?;
            if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 {
                return Err("Media decode failed".into());
            }
            if let Some(s) = sample {
                let buf = s.ConvertToContiguousBuffer().map_err(msg)?;
                let (mut ptr, mut n) = (std::ptr::null_mut(), 0);
                buf.Lock(&mut ptr, None, Some(&mut n)).map_err(msg)?;
                let bytes = if n > 0 && !ptr.is_null() {
                    std::slice::from_raw_parts(ptr, n as usize).to_vec()
                } else {
                    vec![]
                };
                buf.Unlock().map_err(msg)?;
                return Ok(Some((at, bytes)));
            }
            if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                return Ok(None);
            }
        }
    }
    Err("No decodable packets".into())
}
fn seek(reader: &IMFSourceReader, t: i64) -> Result<()> {
    unsafe {
        reader
            .SetCurrentPosition(&GUID::zeroed(), &t.into())
            .map_err(msg)
    }
}
pub fn pcm(path: &Path, start: f64, seconds: f64) -> Result<Vec<f32>> {
    if !start.is_finite() || start < 0. || !(0.0..=600.).contains(&seconds) {
        return Err("Invalid PCM block".into());
    }
    let mut out = vec![];
    decode_pcm(path, start, seconds, |_, block| {
        out.extend_from_slice(block);
        Ok(())
    })?;
    Ok(out)
}
pub fn decode_pcm(
    path: &Path,
    start: f64,
    seconds: f64,
    mut visit: impl FnMut(usize, &[f32]) -> Result<()>,
) -> Result<()> {
    let _apartment = apartment()?;
    let r = source(path)?;
    unsafe {
        select(&r, A, audio(false).map_err(msg)?).map_err(msg)?;
    }
    // MF exposes the priming packet even though our MP4 audio edit
    // list starts at 1024. Apply the shift once for this writer only.
    let mut head = [0; 36];
    let own = std::fs::File::open(path).is_ok_and(|mut f| {
        std::io::Read::read_exact(&mut f, &mut head).is_ok()
            && &head[4..8] == b"ftyp"
            && &head[32..36] == b"mtr9"
    });
    let start = if own { start + 1024. / 48000. } else { start };
    if start > 0. {
        seek(&r, (start * CLOCK) as i64)?
    }
    let mut count = 0;
    let limit = (seconds * 48000.).round() as usize * 2;
    while count < limit {
        let Some((ts, data)) = next(&r, A)? else {
            break;
        };
        let skip = ((start - ts as f64 / CLOCK).max(0.) * 48000.).round() as usize * 2;
        let block: Vec<_> = data
            .chunks_exact(2)
            .skip(skip)
            .take(limit - count)
            .map(|x| i16::from_le_bytes([x[0], x[1]]) as f32 / 32768.)
            .collect();
        if !block.is_empty() {
            visit(count / 2, &block)?;
            count += block.len()
        }
    }
    Ok(())
}
pub struct Reader {
    r: IMFSourceReader,
    image: image::RgbaImage,
    ts: i64,
    origin: Option<i64>,
    period: i64,
    stride: i32,
    pub yuv: bool,
    _apartment: Apartment,
}
impl Reader {
    pub fn open(path: &Path) -> Result<Self> {
        Self::format(path, false)
    }
    pub fn format(path: &Path, yuv: bool) -> Result<Self> {
        let _apartment = apartment()?;
        let r = source(path)?;
        unsafe {
            select(
                &r,
                V,
                media(
                    MFMediaType_Video,
                    if yuv {
                        MFVideoFormat_NV12
                    } else {
                        MFVideoFormat_RGB32
                    },
                )
                .map_err(msg)?,
            )
            .map_err(msg)?;
            let t = r.GetCurrentMediaType(V).map_err(msg)?;
            let size = t.GetUINT64(&MF_MT_FRAME_SIZE).map_err(msg)?;
            let (w, h) = ((size >> 32) as u32, size as u32);
            if w == 0 || h == 0 || w as u64 * h as u64 > 64_000_000 {
                return Err("Invalid frame size".into());
            }
            let stride = t
                .GetUINT32(&MF_MT_DEFAULT_STRIDE)
                .map(|s| s as i32)
                .unwrap_or(-(w as i32) * 4);
            let rate = t.GetUINT64(&MF_MT_FRAME_RATE).unwrap_or(30 << 32 | 1);
            let period =
                (CLOCK * (rate as u32) as f64 / ((rate >> 32).max(1) as f64)).round() as i64;
            Ok(Self {
                r,
                image: image::RgbaImage::new(w, h),
                ts: -1,
                origin: None,
                period,
                stride,
                yuv,
                _apartment,
            })
        }
    }
    pub fn at(&mut self, t: f64) -> Result<&image::RgbaImage> {
        let goal = (t * CLOCK).round() as i64;
        // Media Foundation can present H.264 frame zero with a positive
        // timestamp equal to the B-frame reorder delay. Anchor only once,
        // before any seek, so repeated or reverse reads keep the same grid.
        if self.origin.is_none() && goal > 10_000_000 {
            self.at(0.)?;
        }
        if self.ts >= 0 && (goal + self.period / 2 < self.ts || goal - self.ts > 10_000_000) {
            seek(&self.r, goal)?;
            self.ts = -1;
        }
        for _ in 0..4096 {
            if self.ts >= 0 && goal < self.ts + self.period / 2 {
                break;
            }
            let Some((ts, data)) = next(&self.r, V)? else {
                break;
            };
            let ts = ts.saturating_sub(*self.origin.get_or_insert(ts));
            let (w, h) = (self.image.width() as usize, self.image.height() as usize);
            if self.yuv {
                let media = unsafe { self.r.GetCurrentMediaType(V).map_err(msg)? };
                let size = unsafe { media.GetUINT64(&MF_MT_FRAME_SIZE).map_err(msg)? };
                let stride = unsafe {
                    media
                        .GetUINT32(&MF_MT_DEFAULT_STRIDE)
                        .unwrap_or((size >> 32) as u32)
                } as usize;
                let rows = (size as u32) as usize;
                if rows < h
                    || stride < w.next_multiple_of(2)
                    || stride > 65536
                    || rows > 65536
                    || data.len() < stride * (rows + h.div_ceil(2))
                {
                    return Err("Truncated NV12 surface".into());
                }
                for (y, row) in self.image.as_mut().chunks_exact_mut(w * 4).enumerate() {
                    let uv = (rows + y / 2) * stride;
                    for (x, pixel) in row.chunks_exact_mut(4).enumerate() {
                        pixel.copy_from_slice(&[
                            data[y * stride + x],
                            data[uv + (x & !1)],
                            data[uv + (x & !1) + 1],
                            255,
                        ]);
                    }
                }
                self.ts = ts.max(0);
                continue;
            }
            // Some hardware decoders report macroblock-aligned storage only after the first sample.
            if data.len() != self.stride.unsigned_abs() as usize * h {
                let current = unsafe { self.r.GetCurrentMediaType(V).map_err(msg)? };
                self.stride =
                    unsafe { current.GetUINT32(&MF_MT_DEFAULT_STRIDE).map_err(msg)? } as i32;
            }
            let stride = self.stride.unsigned_abs() as usize;
            if stride < w * 4 || data.len() < stride * h {
                return Err("Truncated video surface".into());
            }
            for (y, row) in self.image.as_mut().chunks_exact_mut(4 * w).enumerate() {
                let offset = if self.stride < 0 { h - 1 - y } else { y } * stride;
                for (dst, src) in row.chunks_exact_mut(4).zip(data[offset..].chunks_exact(4)) {
                    dst.copy_from_slice(&[src[2], src[1], src[0], 255]);
                }
            }
            self.ts = ts.max(0);
        }
        if self.ts < 0 {
            return Err("No decoded frame at this timestamp".into());
        }
        Ok(&self.image)
    }
}

unsafe fn tune(sink: &IMFSinkWriter, stream: u32, w: u32, h: u32, fps: f64, gop: u32) -> Win<()> {
    use windows::{core::Interface, Win32::System::Variant::VARIANT};
    let mut raw = std::ptr::null_mut();
    sink.GetServiceForStream(stream, &GUID::zeroed(), &ICodecAPI::IID, &mut raw)?;
    let api = ICodecAPI::from_raw(raw);
    let set = |key: GUID, v: u32| api.SetValue(&key, &VARIANT::from(v));
    if set(
        CODECAPI_AVEncCommonRateControlMode,
        eAVEncCommonRateControlMode_Quality.0 as u32,
    )
    .and_then(|_| set(CODECAPI_AVEncCommonQuality, 78))
    .is_err()
    {
        let avg = (w as f64 * h as f64 * fps * 0.08) as u32;
        let _ = set(
            CODECAPI_AVEncCommonRateControlMode,
            eAVEncCommonRateControlMode_PeakConstrainedVBR.0 as u32,
        );
        let _ = set(CODECAPI_AVEncCommonMeanBitRate, avg);
        let _ = set(CODECAPI_AVEncCommonMaxBitRate, avg.saturating_mul(2));
    }
    let _ = api.SetValue(&CODECAPI_AVEncH264CABACEnable, &VARIANT::from(true));
    set(CODECAPI_AVEncMPVGOPSize, gop)?;
    Ok(())
}
unsafe fn video(w: u32, h: u32, fps: f64, avc: bool) -> Win<IMFMediaType> {
    let t = media(
        MFMediaType_Video,
        if avc {
            MFVideoFormat_H264
        } else {
            MFVideoFormat_NV12
        },
    )?;
    t.SetUINT64(&MF_MT_FRAME_SIZE, (w as u64) << 32 | h as u64)?;
    t.SetUINT64(
        &MF_MT_FRAME_RATE,
        (((fps * 1000.).round() as u64) << 32) | 1000,
    )?;
    t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, 1 << 32 | 1)?;
    t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
    t.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)?;
    if h >= 720 {
        t.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
        t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
        t.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
    }
    if avc {
        t.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
        t.SetUINT32(
            &MF_MT_AVG_BITRATE,
            ((w as f64 * h as f64 * fps * 0.019) as u32).clamp(500000, 100_000_000),
        )?;
    }
    Ok(t)
}
unsafe fn packet(writer: &IMFSinkWriter, track: u32, t: i64, d: i64, bytes: &[u8]) -> Win<()> {
    let buf = MFCreateMemoryBuffer(bytes.len() as u32)?;
    let mut ptr = std::ptr::null_mut();
    buf.Lock(&mut ptr, None, None)?;
    std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len());
    buf.Unlock()?;
    buf.SetCurrentLength(bytes.len() as u32)?;
    let s = MFCreateSample()?;
    s.SetSampleTime(t)?;
    s.SetSampleDuration(d)?;
    s.AddBuffer(&buf)?;
    writer.WriteSample(track, &s)
}
pub struct Writer {
    path: std::path::PathBuf,
    sink: IMFSinkWriter,
    v: u32,
    a: u32,
    w: u32,
    h: u32,
    fps: f64,
    n: u64,
    pcm: u64,
    _apartment: Apartment,
}
impl Writer {
    pub fn new(path: &Path, w: u32, h: u32, fps: f64) -> Result<Self> {
        Self::open_gop(path, w, h, fps, None)
    }
    pub fn proxy(path: &Path, w: u32, h: u32, fps: f64) -> Result<Self> {
        Self::open_gop(path, w, h, fps, Some(8))
    }
    fn open_gop(path: &Path, w: u32, h: u32, fps: f64, gop: Option<u32>) -> Result<Self> {
        if !(2..=8192).contains(&w)
            || !(2..=8192).contains(&h)
            || (w | h) % 2 != 0
            || !(1.0..=240.).contains(&fps)
        {
            return Err("Invalid AVC dimensions or frame rate".into());
        }
        let _apartment = apartment()?;
        let p = wide(path);
        let open = |hardware| unsafe {
            let attr = attributes(hardware)?;
            let sink = MFCreateSinkWriterFromURL(PCWSTR(p.as_ptr()), None, &attr)?;
            let v = sink.AddStream(&video(w, h, fps, true)?)?;
            // Video-only proxies must not register an empty audio stream. The
            // sink throttles video waiting for interleaving if audio never arrives.
            let a = if gop.is_none() {
                Some(sink.AddStream(&audio(true)?)?)
            } else {
                None
            };
            sink.SetInputMediaType(v, &video(w, h, fps, false)?, None)?;
            if let Some(a) = a {
                sink.SetInputMediaType(a, &audio(false)?, None)?;
            }
            let configured = tune(
                &sink,
                v,
                w,
                h,
                fps,
                gop.unwrap_or((fps * 2.).round() as u32),
            );
            if gop.is_some() {
                configured?;
            }
            sink.BeginWriting()?;
            Win::Ok((sink, v, a.unwrap_or(u32::MAX)))
        };
        let (sink, v, a) = open(true).or_else(|_| open(false)).map_err(msg)?;
        Ok(Self {
            path: path.to_owned(),
            sink,
            v,
            a,
            w,
            h,
            fps,
            n: 0,
            pcm: 0,
            _apartment,
        })
    }
    pub fn frame(&mut self, rgb: &[u8], audio: &[f32]) -> Result<()> {
        let yuv = crate::nv12(rgb, self.w as usize, self.h as usize)?;
        self.frame_nv12(&yuv, audio)
    }
    pub fn frame_nv12(&mut self, yuv: &[u8], audio: &[f32]) -> Result<()> {
        if yuv.len() != self.w as usize * self.h as usize * 3 / 2 {
            return Err("Invalid NV12 frame".into());
        }
        let vt = |i: u64| (i as f64 * CLOCK / self.fps).round() as i64;
        let at = |i: u64| (i as f64 * CLOCK / 48000.).round() as i64;
        if audio.len() % 2 != 0 {
            return Err("Expected interleaved stereo".into());
        }
        unsafe {
            packet(
                &self.sink,
                self.v,
                vt(self.n),
                vt(self.n + 1) - vt(self.n),
                yuv,
            )
            .map_err(msg)?;
            self.n += 1;
            if self.a != u32::MAX && !audio.is_empty() {
                let samples = audio
                    .iter()
                    .flat_map(|x| ((x.clamp(-1., 1.) * 32767.) as i16).to_le_bytes())
                    .collect::<Vec<_>>();
                let end = self.pcm + audio.len() as u64 / 2;
                packet(
                    &self.sink,
                    self.a,
                    at(self.pcm),
                    at(end) - at(self.pcm),
                    &samples,
                )
                .map_err(msg)?;
                self.pcm = end;
            }
        }
        Ok(())
    }
    pub fn finish(self) -> Result<()> {
        unsafe { self.sink.Finalize().map_err(msg)? }
        drop(self.sink);
        crate::faststart::move_index(&self.path).map_err(|e| format!("MP4 metadata: {e}"))
    }
}
