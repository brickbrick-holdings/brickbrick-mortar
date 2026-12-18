pub mod dsp;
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
