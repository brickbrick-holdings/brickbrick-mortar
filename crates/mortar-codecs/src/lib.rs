pub mod dsp;
#[cfg(all(windows, feature = "system-media"))]
mod faststart;
pub mod software;
pub mod webm;
#[cfg(feature = "system-media")]
pub fn float_wave(
    path: &std::path::Path,
    destination: &std::path::Path,
    at: f64,
    duration: f64,
    reverse: bool,
) -> Result<(), String> {
    let spec = hound::WavSpec {
        channels: 2,
        sample_rate: 48000,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut out = hound::WavWriter::create(destination, spec).map_err(|e| e.to_string())?;
    let mut write = |_: usize, samples: &[f32]| {
        for x in samples {
            out.write_sample(*x).map_err(|e| e.to_string())?
        }
        Ok(())
    };
    if reverse {
        let mut end = duration;
        while end > 0. {
            let first = (end - 8.).max(0.);
            let samples = pcm(path, at + first, end - first)?;
            for pair in samples.chunks_exact(2).rev() {
                write(0, pair)?
            }
            end = first;
        }
    } else {
        decode_pcm(path, at, duration, write)?
    }
    out.finalize().map_err(|e| e.to_string())
}
#[cfg(feature = "system-media")]
mod native;
#[cfg(feature = "system-media")]
pub use native::{decode_pcm, inspect, pcm, FrameSurface, Info, Reader, Writer};
#[cfg(not(feature = "system-media"))]
pub use software::Writer;

/// Library-only builds can mix the editor's 48 kHz stereo float PCM intermediates
/// without linking a desktop framework for compressed media.
#[cfg(not(feature = "system-media"))]
pub fn pcm(path: &std::path::Path, at: f64, duration: f64) -> Result<Vec<f32>, String> {
    if !at.is_finite() || at < 0. || !(0.0..=600.).contains(&duration) {
        return Err("Invalid audio block".into());
    }
    let mut reader = hound::WavReader::open(path).map_err(|e| e.to_string())?;
    let spec = reader.spec();
    if spec.channels != 2
        || spec.sample_rate != 48000
        || spec.sample_format != hound::SampleFormat::Float
        || spec.bits_per_sample != 32
    {
        return Err("Portable mix requires 48 kHz stereo float WAV".into());
    }
    let start = (at * 48000.).round() as u32;
    if start >= reader.duration() {
        return Ok(vec![]);
    }
    reader.seek(start).map_err(|e| e.to_string())?;
    reader
        .samples::<f32>()
        .take((duration * 48000.).round() as usize * 2)
        .map(|sample| sample.map_err(|e| e.to_string()))
        .collect()
}
pub const AVCS: &[&str] = if cfg!(target_os = "macos") {
    &["h264_videotoolbox"]
} else if cfg!(windows) {
    &["h264_nvenc", "h264_qsv", "h264_amf"]
} else {
    &["h264_nvenc", "h264_qsv"]
};
pub trait Encoder {
    fn encode(&self, rgb: &[u8], w: u16, h: u16) -> Result<Vec<u8>, String>;
}
pub struct Jpeg(pub u8);
impl Encoder for Jpeg {
    fn encode(&self, rgb: &[u8], w: u16, h: u16) -> Result<Vec<u8>, String> {
        if rgb.len() != w as usize * h as usize * 3 || w == 0 || h == 0 {
            return Err("Invalid RGB buffer".into());
        }
        let mut out = vec![];
        jpeg_encoder::Encoder::new(&mut out, self.0)
            .encode(rgb, w, h, jpeg_encoder::ColorType::Rgb)
            .map_err(|e| e.to_string())?;
        Ok(out)
    }
}

/// A self-contained, intra-frame Motion JPEG movie for high-quality RGB intermediates.
/// Each image is one chunk. Use 64-bit chunk offsets and an extended mdat.
pub mod movie {
    use super::Encoder;
    use std::io::{Error, Read, Result, Seek, SeekFrom, Write};
    fn atom(name: &[u8; 4], data: &[u8]) -> Vec<u8> {
        [&((data.len() + 8) as u32).to_be_bytes()[..], name, data].concat()
    }
    fn words(values: &[u32]) -> Vec<u8> {
        values.iter().flat_map(|n| n.to_be_bytes()).collect()
    }
    fn matrix() -> Vec<u8> {
        words(&[65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000])
    }
    pub fn encode(
        mut src: impl Read,
        mut out: impl Write + Seek,
        w: u16,
        h: u16,
        fps: u32,
        codec: impl Encoder,
    ) -> Result<u32> {
        if w == 0 || h == 0 || w > 8192 || h > 8192 || !(1..=240).contains(&fps) {
            return Err(Error::other("Invalid movie dimensions or rate"));
        }
        out.write_all(&atom(b"ftyp", b"qt  \0\0\0\0qt  "))?;
        let mdat = out.stream_position()?;
        out.write_all(b"\0\0\0\x01mdat")?;
        out.write_all(&[0; 8])?;
        let mut data = vec![0; w as usize * h as usize * 3];
        let mut sizes = vec![];
        let mut offsets = vec![];
        while src.read(&mut data[..1])? > 0 {
            src.read_exact(&mut data[1..])?;
            let frame = codec.encode(&data, w, h).map_err(Error::other)?;
            offsets.extend(out.stream_position()?.to_be_bytes());
            sizes.push(frame.len() as u32);
            out.write_all(&frame)?;
        }
        let n = sizes.len() as u32;
        if n == 0 {
            return Err(Error::other("No frames"));
        }
        let end = out.stream_position()?;
        out.seek(SeekFrom::Start(mdat + 8))?;
        out.write_all(&(end - mdat).to_be_bytes())?;
        out.seek(SeekFrom::Start(end))?;
        let mvhd = atom(
            b"mvhd",
            &[
                words(&[0, 0, 0, fps, n, 65536, 0x01000000, 0, 0]),
                matrix(),
                words(&[0, 0, 0, 0, 0, 0, 2]),
            ]
            .concat(),
        );
        let tkhd = atom(
            b"tkhd",
            &[
                words(&[7, 0, 0, 1, 0, n, 0, 0, 0, 0]),
                matrix(),
                words(&[(w as u32) << 16, (h as u32) << 16]),
            ]
            .concat(),
        );
        let mdhd = atom(b"mdhd", &words(&[0, 0, 0, fps, n, 0]));
        let hdlr = atom(
            b"hdlr",
            &[
                words(&[0, 0]),
                b"vide".to_vec(),
                words(&[0, 0, 0]),
                b"Mortar\0".to_vec(),
            ]
            .concat(),
        );
        let vmhd = atom(b"vmhd", &words(&[1, 0, 0]));
        let dinf = atom(
            b"dinf",
            &atom(
                b"dref",
                &[words(&[0, 1]), atom(b"url ", &words(&[1]))].concat(),
            ),
        );
        let sample = atom(
            b"jpeg",
            &[
                words(&[
                    0,
                    1,
                    0,
                    0,
                    0,
                    0,
                    ((w as u32) << 16) | h as u32,
                    0x480000,
                    0x480000,
                    0,
                ]),
                vec![0, 1],
                vec![0; 32],
                vec![0, 24, 255, 255],
            ]
            .concat(),
        );
        let stbl = atom(
            b"stbl",
            &[
                atom(b"stsd", &[words(&[0, 1]), sample].concat()),
                atom(b"stts", &words(&[0, 1, n, 1])),
                atom(b"stsc", &words(&[0, 1, 1, 1, 1])),
                atom(b"stsz", &[words(&[0, 0, n]), words(&sizes)].concat()),
                atom(b"co64", &[words(&[0, n]), offsets].concat()),
            ]
            .concat(),
        );
        let minf = atom(b"minf", &[vmhd, dinf, stbl].concat());
        let mdia = atom(b"mdia", &[mdhd, hdlr, minf].concat());
        out.write_all(&atom(
            b"moov",
            &[mvhd, atom(b"trak", &[tkhd, mdia].concat())].concat(),
        ))?;
        Ok(n)
    }
}
#[test]
fn mux() {
    let mut v = std::io::Cursor::new(vec![]);
    let frames = vec![180; 32 * 24 * 3 * 8];
    assert_eq!(
        movie::encode(frames.as_slice(), &mut v, 32, 24, 30, Jpeg(90)).unwrap(),
        8
    );
    assert!(v.into_inner().windows(4).any(|w| w == b"moov"))
}

#[derive(Clone, Copy)]
pub enum ColorMatrix {
    Bt709,
    Bt601,
}
/// Limited-range luma with box-filtered, interleaved chroma.
pub fn nv12(rgb: &[u8], width: usize, height: usize) -> Result<Vec<u8>, String> {
    nv12_matrix(
        rgb,
        width,
        height,
        if height >= 720 {
            ColorMatrix::Bt709
        } else {
            ColorMatrix::Bt601
        },
    )
}
pub fn nv12_matrix(
    rgb: &[u8],
    width: usize,
    height: usize,
    matrix: ColorMatrix,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    nv12_into(rgb, width, height, matrix, &mut out)?;
    Ok(out)
}
pub(crate) fn nv12_into(
    rgb: &[u8],
    width: usize,
    height: usize,
    matrix: ColorMatrix,
    out: &mut Vec<u8>,
) -> Result<(), String> {
    let [yr, yg, yb, ur, ug, vgreen, vb] = match matrix {
        ColorMatrix::Bt709 => [47, 157, 16, -26, -87, -102, -10],
        ColorMatrix::Bt601 => [66, 129, 25, -38, -74, -94, -18],
    };
    if !(2..=8192).contains(&width)
        || !(2..=8192).contains(&height)
        || (width | height) & 1 != 0
        || rgb.len() != width * height * 3
    {
        return Err("Invalid RGB frame".into());
    }
    out.resize(width * height * 3 / 2, 0);
    let (y, uv) = out.split_at_mut(width * height);
    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(8)
        .min((height / 128).max(1));
    let band = height.div_ceil(workers).next_multiple_of(2) * width;
    let convert = |rgb: &[u8], y: &mut [u8], uv: &mut [u8]| {
        for row in (0..y.len() / width).step_by(2) {
            for x in (0..width).step_by(2) {
                let k = row * width + x;
                let (mut r, mut g, mut b) = (0, 0, 0);
                for i in [k, k + 1, k + width, k + width + 1] {
                    let (a, c, d) = (
                        rgb[i * 3] as i32,
                        rgb[i * 3 + 1] as i32,
                        rgb[i * 3 + 2] as i32,
                    );
                    y[i] = (16 + ((yr * a + yg * c + yb * d + 128) >> 8)) as u8;
                    r += a;
                    g += c;
                    b += d;
                }
                let j = row / 2 * width + x;
                uv[j] = (128 + ((ur * r + ug * g + 112 * b + 512) >> 10)) as u8;
                uv[j + 1] = (128 + ((112 * r + vgreen * g + vb * b + 512) >> 10)) as u8;
            }
        }
    };
    if workers == 1 {
        convert(rgb, y, uv)
    } else {
        std::thread::scope(|s| {
            for ((a, b), c) in y
                .chunks_mut(band)
                .zip(uv.chunks_mut(band / 2))
                .zip(rgb.chunks(3 * band))
            {
                s.spawn(move || convert(c, a, b));
            }
        });
    }
    Ok(())
}

#[cfg(not(feature = "system-media"))]
#[test]
fn portable_mix_reads_frame_range() {
    let path = std::env::temp_dir().join(format!("mortar-{}-pcm.wav", std::process::id()));
    let mut out = hound::WavWriter::create(
        &path,
        hound::WavSpec {
            channels: 2,
            sample_rate: 48000,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        },
    )
    .unwrap();
    for x in [0f32, 1., 0.5, -0.5, 0.25, -0.25] {
        out.write_sample(x).unwrap();
    }
    out.finalize().unwrap();
    assert_eq!(pcm(&path, 1. / 48000., 1. / 48000.).unwrap(), [0.5, -0.5]);
    assert!(pcm(&path, 5., 1.).unwrap().is_empty());
    assert!(pcm(&path, -1., 0.25).is_err());
    std::fs::remove_file(path).unwrap();
}

/// Convert an SDR program surface directly to limited-range 10-bit samples.
/// The UV plane is 2x2 box filtered before rounding. No 8-bit YUV intermediate.
pub fn p010(rgba: &[u8], w: usize, h: usize) -> Result<Vec<u8>, String> {
    if !(2..=8192).contains(&w)
        || !(2..=8192).contains(&h)
        || (w | h) & 1 != 0
        || rgba.len() != w * h * 4
    {
        return Err("Invalid P010 surface".into());
    }
    let (kr, kb) = if h >= 720 {
        (0.2126f32, 0.0722f32)
    } else {
        (0.299, 0.114)
    };
    let mut buf = vec![0; w * h * 3];
    let mut put = |i: usize, x: f32| {
        buf[2 * i..2 * i + 2].copy_from_slice(&((x.round() as u16) << 6).to_le_bytes())
    };
    for y in (0..h).step_by(2) {
        for x in (0..w).step_by(2) {
            let i = y * w + x;
            let (mut u, mut v) = (0., 0.);
            for k in [i, i + 1, i + w, i + w + 1] {
                let [r, g, b] = [0, 1, 2].map(|a| rgba[k * 4 + a] as f32 / 255.);
                let l = kr * r + (1. - kr - kb) * g + kb * b;
                put(k, 64. + 876. * l);
                u += b - l;
                v += r - l;
            }
            let uv = w * h + y / 2 * w + x;
            put(uv, 512. + 112. * u / (1. - kb));
            put(uv + 1, 512. + 112. * v / (1. - kr));
        }
    }
    Ok(buf)
}
#[test]
fn p010_levels() {
    let data = p010(
        &[
            0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255,
        ],
        2,
        2,
    )
    .unwrap();
    let samples = data
        .chunks_exact(2)
        .map(|v| u16::from_le_bytes([v[0], v[1]]) >> 6)
        .collect::<Vec<_>>();
    assert_eq!(samples, [64, 940, 64, 940, 512, 512]);
}

#[cfg(feature = "system-media")]
pub fn write_blocks(
    destination: &std::path::Path,
    count: i64,
    mut render: impl FnMut(i64) -> Result<Vec<f32>, String>,
) -> Result<(), String> {
    let mut out = hound::WavWriter::create(
        destination,
        hound::WavSpec {
            channels: 2,
            sample_rate: 48000,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        },
    )
    .map_err(|e| e.to_string())?;
    for f in 0..count {
        for x in render(f)? {
            out.write_sample(x).map_err(|e| e.to_string())?;
        }
    }
    out.finalize().map_err(|e| e.to_string())
}
