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
    source_mode(p, false)
}
fn source_mode(p: &Path, packed: bool) -> Result<IMFSourceReader> {
    let path = wide(p);
    unsafe {
        let a = attributes(true).map_err(msg)?;
        if !packed {
            a.SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1)
                .map_err(msg)?;
        }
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
// New muxers omit the codec-specific compatible brand so the same
// container can carry AVC or HEVC. Respect the atom boundary either way.
fn has_mortar_brand(head: &[u8]) -> bool {
    if head.len() < 20 || &head[4..8] != b"ftyp" {
        return false;
    }
    let end = u32::from_be_bytes(head[..4].try_into().unwrap()) as usize;
    head.get(16..end)
        .is_some_and(|brands| brands.chunks_exact(4).any(|brand| brand == b"mtr9"))
}

#[test]
fn priming_marker_is_a_compatible_brand() {
    for ftyp in [
        &b"\0\0\0\x20ftypisom\0\0\x02\0isomiso2mp41mtr9"[..],
        &b"\0\0\0\x24ftypisom\0\0\x02\0isomiso2avc1mp41mtr9"[..],
    ] {
        assert!(has_mortar_brand(ftyp));
        assert!(!has_mortar_brand(&ftyp[..ftyp.len() - 1]));
    }
    assert!(!has_mortar_brand(
        b"\0\0\0\x1cftypisom\0\0\x02\0isomiso2mp41mtr9"
    ));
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
        std::io::Read::read_exact(&mut f, &mut head).is_ok() && has_mortar_brand(&head)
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
    scrub_interval: i64,
    stride: i32,
    pub yuv: bool,
    ten: bool,
    pq: bool,
    packed: Vec<u8>,
    rows: usize,
    pub matrix: f32,
    _apartment: Apartment,
}
impl Reader {
    pub fn open(path: &Path) -> Result<Self> {
        Self::format(path, false)
    }
    pub fn format(path: &Path, yuv: bool) -> Result<Self> {
        Self::create(path, yuv, false)
    }
    pub fn high_precision(path: &Path) -> Result<Self> {
        Self::create(path, true, true)
    }
    fn create(path: &Path, yuv: bool, mut ten: bool) -> Result<Self> {
        let _apartment = apartment()?;
        let r = source_mode(path, yuv).or_else(|_| source(path))?;
        unsafe {
            let native = r.GetNativeMediaType(V, 0).map_err(msg)?;
            // The built-in AVC decoder on Windows supports baseline, main and
            // high profiles at eight bits. Do not request an upconverted P010.
            if ten
                && native.GetGUID(&MF_MT_SUBTYPE).ok() == Some(MFVideoFormat_H264)
                && native
                    .GetUINT32(&MF_MT_MPEG2_PROFILE)
                    .is_ok_and(|p| matches!(p, 66 | 77 | 88 | 100))
            {
                ten = false;
            }
            let pq = native.GetUINT32(&MF_MT_TRANSFER_FUNCTION).ok()
                == Some(MFVideoTransFunc_2084.0 as u32);
            let selected = select(
                &r,
                V,
                media(
                    MFMediaType_Video,
                    if ten {
                        MFVideoFormat_P010
                    } else if yuv {
                        MFVideoFormat_NV12
                    } else {
                        MFVideoFormat_RGB32
                    },
                )
                .map_err(msg)?,
            );
            if selected.is_err()
                && ten
                && native.GetGUID(&MF_MT_SUBTYPE).ok() == Some(MFVideoFormat_H264)
                && !native
                    .GetUINT32(&MF_MT_MPEG2_PROFILE)
                    .is_ok_and(|p| p > 100)
            {
                return Self::format(path, true);
            }
            selected.map_err(msg)?;
            let t = r.GetCurrentMediaType(V).map_err(msg)?;
            let size = t.GetUINT64(&MF_MT_FRAME_SIZE).map_err(msg)?;
            let (w, h) = ((size >> 32) as u32, size as u32);
            if w == 0 || h == 0 || w as u64 * h as u64 > 64_000_000 {
                return Err("Invalid frame size".into());
            }
            if yuv && (w | h) & 1 != 0 {
                return Err("NV12 requires even dimensions".into());
            }
            let stride = t
                .GetUINT32(&MF_MT_DEFAULT_STRIDE)
                .map(|s| s as i32)
                .unwrap_or(if ten {
                    w as i32 * 2
                } else if yuv {
                    w as i32
                } else {
                    -(w as i32) * 4
                });
            let rate = t.GetUINT64(&MF_MT_FRAME_RATE).unwrap_or(30 << 32 | 1);
            let period =
                (CLOCK * (rate as u32) as f64 / ((rate >> 32).max(1) as f64)).round() as i64;
            Ok(Self {
                r,
                image: image::RgbaImage::new(w, h),
                ts: -1,
                origin: None,
                scrub_interval: match path.file_name().and_then(|v| v.to_str()) {
                    Some(v) if v.starts_with("scrub-v2-quarter-") => 1,
                    Some(v) if v.starts_with("scrub-v2-half-") => 3,
                    _ => 0,
                },
                period,
                stride,
                yuv,
                ten,
                pq,
                packed: Vec::new(),
                rows: h as usize,
                matrix: match t.GetUINT32(&MF_MT_YUV_MATRIX) {
                    Ok(1) => 2.,
                    Ok(2) => 1.,
                    _ if h >= 720 => 2.,
                    _ => 1.,
                },
                _apartment,
            })
        }
    }
    pub fn at(&mut self, t: f64) -> Result<&image::RgbaImage> {
        if self.ten {
            return Err("Use frame_surface to preserve P010 precision".into());
        }
        self.decode(t)?;
        if self.yuv {
            let w = self.image.width() as usize;
            let n = w * self.image.height() as usize;
            for (i, px) in self.image.as_mut().chunks_exact_mut(4).enumerate() {
                let uv = n + i / w / 2 * w + (i % w & !1);
                px.copy_from_slice(&[self.packed[i], self.packed[uv], self.packed[uv + 1], 255]);
            }
        }
        Ok(&self.image)
    }
    pub fn frame_clock(&self) -> (f64, f64) {
        (self.ts as f64 / CLOCK, self.period as f64 / CLOCK)
    }
    pub fn at_nv12(&mut self, t: f64) -> Result<(&[u8], u32, u32, f32)> {
        self.decode(t)?;
        Ok((
            &self.packed,
            self.image.width(),
            self.image.height(),
            if self.ten {
                if self.pq {
                    4.
                } else if self.matrix == 1. {
                    5.
                } else {
                    3.
                }
            } else {
                self.matrix
            },
        ))
    }
    fn decode(&mut self, t: f64) -> Result<()> {
        let goal = (t * CLOCK).round() as i64;
        if self.origin.is_none() && goal > 10_000_000 {
            self.decode(0.)?;
        }
        // Stay sequential for nearby cuts. Flushing the decoder for a small
        // forward hop costs more than discarding timestamps in the current GOP.
        let horizon = if self.scrub_interval > 0 {
            self.period * self.scrub_interval + self.period / 2
        } else {
            10_000_000
        };
        if self.ts >= 0 && (goal - self.ts < -self.period / 2 || goal - self.ts > horizon) {
            seek(&self.r, goal)?;
            self.ts = -1;
        }
        if self.ts >= 0 && goal - self.ts < self.period / 2 {
            return Ok(());
        }
        let (w, h) = (self.image.width() as usize, self.image.height() as usize);
        let mut last = None;
        for _ in 0..4096 {
            let (mut flags, mut stamp, mut sample) = (0, 0, None);
            unsafe {
                self.r
                    .ReadSample(
                        V,
                        0,
                        None,
                        Some(&mut flags),
                        Some(&mut stamp),
                        Some(&mut sample),
                    )
                    .map_err(msg)?;
                if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 {
                    return Err("Media decode failed".into());
                }
                if flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0 as u32 != 0
                    || (self.origin.is_none() && sample.is_some())
                {
                    let media = self.r.GetCurrentMediaType(V).map_err(msg)?;
                    let size = media.GetUINT64(&MF_MT_FRAME_SIZE).map_err(msg)?;
                    if self.ten {
                        if media.GetGUID(&MF_MT_SUBTYPE).map_err(msg)? != MFVideoFormat_P010 {
                            return Err("Decoder lost P010 precision".into());
                        }
                        self.pq |= media.GetUINT32(&MF_MT_TRANSFER_FUNCTION).ok()
                            == Some(MFVideoTransFunc_2084.0 as u32);
                    }
                    self.stride = media
                        .GetUINT32(&MF_MT_DEFAULT_STRIDE)
                        .map(|x| x as i32)
                        .unwrap_or(self.stride);
                    self.rows = size as u32 as usize;
                    match media.GetUINT32(&MF_MT_YUV_MATRIX) {
                        Ok(1) => self.matrix = 2.,
                        Ok(2) => self.matrix = 1.,
                        _ => {}
                    }
                }
            }
            let eos = flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0;
            if let Some(s) = sample {
                let ts = stamp.saturating_sub(*self.origin.get_or_insert(stamp));
                // Keep a COM reference for the last short frame at EOF. No skipped pixels are mapped.
                last = Some((ts.max(0), s));
                if ts >= goal - self.period / 2 {
                    break;
                }
            }
            if eos {
                break;
            }
        }
        let Some((ts, sample)) = last else {
            return if self.ts >= 0 {
                Ok(())
            } else {
                Err("No decoded frame at this timestamp".into())
            };
        };
        let stride = self.stride.unsigned_abs() as usize;
        unsafe {
            let buf = sample.ConvertToContiguousBuffer().map_err(msg)?;
            let (mut ptr, mut len) = (std::ptr::null_mut(), 0);
            buf.Lock(&mut ptr, None, Some(&mut len)).map_err(msg)?;
            let copied = (|| -> Result<()> {
                if ptr.is_null() || len == 0 {
                    return Err("Empty video surface".into());
                }
                let data = std::slice::from_raw_parts(ptr, len as usize);
                if self.yuv {
                    let w = if self.ten { 2 * w } else { w };
                    if self.rows < h
                        || stride < w
                        || stride > 65536
                        || self.rows > 65536
                        || data.len() < stride * (self.rows + h / 2)
                    {
                        return Err("Truncated YUV surface".into());
                    }
                    let n = w * h;
                    self.packed.resize(n * 3 / 2, 0);
                    if stride == w && self.rows == h {
                        self.packed.copy_from_slice(&data[..n * 3 / 2]);
                    } else {
                        for (y, row) in self.packed.chunks_exact_mut(w).enumerate() {
                            let start = if y < h { y } else { self.rows + y - h } * stride;
                            row.copy_from_slice(&data[start..start + w]);
                        }
                    }
                } else {
                    if stride < w * 4 || data.len() < stride * h {
                        return Err("Truncated video surface".into());
                    }
                    for (y, row) in self.image.as_mut().chunks_exact_mut(4 * w).enumerate() {
                        let off = if self.stride < 0 { h - 1 - y } else { y } * stride;
                        for (to, from) in row.chunks_exact_mut(4).zip(data[off..].chunks_exact(4)) {
                            to.copy_from_slice(&[from[2], from[1], from[0], 255]);
                        }
                    }
                }
                Ok(())
            })();
            buf.Unlock().map_err(msg)?;
            copied?;
        }
        self.ts = ts;
        Ok(())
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
    if gop <= 4 {
        set(CODECAPI_AVEncMPVDefaultBPictureCount, 0)?;
    }
    set(CODECAPI_AVEncMPVGOPSize, gop)?;
    Ok(())
}
unsafe fn video(w: u32, h: u32, fps: f64, avc: bool, main10: bool, color: u8) -> Win<IMFMediaType> {
    let t = media(
        MFMediaType_Video,
        if main10 {
            if avc {
                MFVideoFormat_HEVC
            } else {
                MFVideoFormat_P010
            }
        } else if avc {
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
    if color == 2 {
        t.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT2020.0 as u32)?;
        t.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_2084.0 as u32)?;
        t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT2020_10.0 as u32)?;
    } else if color == 3 {
        t.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_DCI_P3.0 as u32)?;
        t.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_sRGB.0 as u32)?;
        t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
    } else if h >= 720 || main10 {
        t.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
        t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
        t.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
    }
    if avc {
        t.SetUINT32(
            &MF_MT_MPEG2_PROFILE,
            if main10 {
                eAVEncH265VProfile_Main_420_10.0 as u32
            } else {
                eAVEncH264VProfile_High.0 as u32
            },
        )?;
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
    main10: bool,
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
        Self::open_gop(path, w, h, fps, None, false, 0)
    }
    pub fn main10(path: &Path, w: u32, h: u32, fps: f64) -> Result<Self> {
        Self::open_gop(path, w, h, fps, None, true, 4)
    }
    pub fn proxy(path: &Path, w: u32, h: u32, fps: f64) -> Result<Self> {
        Self::scrub(path, w, h, fps, 3)
    }
    pub fn scrub(path: &Path, w: u32, h: u32, fps: f64, interval: u32) -> Result<Self> {
        if !(1..=4).contains(&interval) {
            return Err("Invalid scrub interval".into());
        }
        Self::open_gop(path, w, h, fps, Some(interval), false, 0)
    }
    pub fn main10_color(path: &Path, w: u32, h: u32, fps: f64, color: u8) -> Result<Self> {
        Self::open_gop(path, w, h, fps, None, true, color)
    }
    fn open_gop(
        path: &Path,
        w: u32,
        h: u32,
        fps: f64,
        gop: Option<u32>,
        main10: bool,
        color: u8,
    ) -> Result<Self> {
        if !(2..=8192).contains(&w)
            || !(2..=8192).contains(&h)
            || (w | h) % 2 != 0
            || !(1.0..=240.).contains(&fps)
        {
            return Err("Invalid AVC dimensions or frame rate".into());
        }
        let _apartment = apartment()?;
        let p = wide(path);
        // Some Windows drivers crash inside mfx_media_merit_64 when the
        // H.264 and HEVC transforms negotiate simultaneously. Serialize
        // encoder selection only. Frame delivery stays independent.
        static NEGOTIATE: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _negotiation = NEGOTIATE.lock().unwrap_or_else(|e| e.into_inner());
        let open = |hardware| unsafe {
            let attr = attributes(hardware)?;
            let sink = MFCreateSinkWriterFromURL(PCWSTR(p.as_ptr()), None, &attr)?;
            let v = sink.AddStream(&video(w, h, fps, true, main10, color)?)?;
            // Video-only proxies must not register an empty audio stream. The
            // sink throttles video waiting for interleaving if audio never arrives.
            let a = if gop.is_none() {
                Some(sink.AddStream(&audio(true)?)?)
            } else {
                None
            };
            sink.SetInputMediaType(v, &video(w, h, fps, false, main10, color)?, None)?;
            if let Some(a) = a {
                sink.SetInputMediaType(a, &audio(false)?, None)?;
            }
            if !main10 {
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
            }
            sink.BeginWriting()?;
            Win::Ok((sink, v, a.unwrap_or(u32::MAX)))
        };
        let (sink, v, a) = if main10 {
            open(true).map_err(|e| {
                format!("HEVC Main 10 is unavailable through Media Foundation on this device ({e})")
            })?
        } else {
            open(true).or_else(|_| open(false)).map_err(msg)?
        };
        Ok(Self {
            path: path.to_owned(),
            sink,
            main10,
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
        if self.main10 {
            return Err("A Main 10 export requires P010 frames".into());
        }
        self.send(yuv, audio)
    }
    pub fn frame_p010(&mut self, yuv: &[u8], audio: &[f32]) -> Result<()> {
        if !self.main10 {
            return Err("Open a Main 10 stream first".into());
        }
        self.send(yuv, audio)
    }
    fn send(&mut self, yuv: &[u8], audio: &[f32]) -> Result<()> {
        if yuv.len() != self.w as usize * self.h as usize * 3 / if self.main10 { 1 } else { 2 } {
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
