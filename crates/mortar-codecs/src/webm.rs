//! Streaming WebM with one-millisecond timestamps and seekable video cues.
use std::io::{self, Result, Seek, SeekFrom, Write};
fn integer(x: u64) -> Vec<u8> {
    let n = ((64 - x.leading_zeros()) as usize).div_ceil(8).max(1);
    x.to_be_bytes()[8 - n..].to_vec()
}
fn tag(id: u32, bytes: &[u8]) -> Vec<u8> {
    let n = bytes.len() as u64;
    let len = (1..=8).find(|k| n < ((1u64 << (7 * k)) - 1)).unwrap();
    [
        integer(id as u64),
        integer(n | (1u64 << (7 * len))),
        bytes.to_vec(),
    ]
    .concat()
}
fn num(id: u32, x: u64) -> Vec<u8> {
    tag(id, &integer(x))
}
pub struct Webm<W: Write + Seek> {
    out: W,
    start: u64,
    cues: Vec<u8>,
    base: u64,
    cluster: Vec<u8>,
    last: u64,
}
impl<W: Write + Seek> Webm<W> {
    pub fn new(mut out: W, w: u32, h: u32, rate: f64, frames: usize) -> Result<Self> {
        if w == 0 || h == 0 || !(1.0..=240.).contains(&rate) || frames == 0 {
            return Err(io::Error::other("Invalid WebM dimensions or rate"));
        }
        out.write_all(&tag(
            0x1a45dfa3,
            &[
                num(0x4286, 1),
                num(0x42f7, 1),
                num(0x42f2, 4),
                num(0x42f3, 8),
                tag(0x4282, b"webm"),
                num(0x4287, 4),
                num(0x4285, 2),
            ]
            .concat(),
        ))?;
        out.write_all(&[0x18, 0x53, 0x80, 0x67, 1, 255, 255, 255, 255, 255, 255, 255])?;
        let start = out.stream_position()?;
        out.write_all(&tag(
            0x1549a966,
            &[
                num(0x2ad7b1, 1_000_000),
                tag(0x4489, &(frames as f64 * 1000. / rate).to_be_bytes()),
                tag(0x4d80, b"Mortar"),
                tag(0x5741, b"Mortar"),
            ]
            .concat(),
        ))?;
        let v = tag(
            0xae,
            &[
                num(0xd7, 1),
                num(0x73c5, 1),
                num(0x83, 1),
                tag(0x86, b"V_VP8"),
                num(0x23e383, (1e9 / rate).round() as u64),
                tag(0xe0, &[num(0xb0, w as u64), num(0xba, h as u64)].concat()),
            ]
            .concat(),
        );
        let a = tag(
            0xae,
            &[
                num(0xd7, 2),
                num(0x73c5, 2),
                num(0x83, 2),
                tag(0x86, b"A_OPUS"),
                tag(0x63a2, b"OpusHead\x01\x02\x38\x01\x80\xbb\0\0\0\0\0"),
                num(0x56aa, 6500000),
                num(0x56bb, 80000000),
                tag(
                    0xe1,
                    &[tag(0xb5, &48000f64.to_be_bytes()), num(0x9f, 2)].concat(),
                ),
            ]
            .concat(),
        );
        out.write_all(&tag(0x1654ae6b, &[v, a].concat()))?;
        Ok(Self {
            out,
            start,
            cues: vec![],
            base: 0,
            cluster: vec![],
            last: 0,
        })
    }
    fn flush(&mut self) -> Result<()> {
        if !self.cluster.is_empty() {
            self.out.write_all(&tag(0x1f43b675, &self.cluster))?;
            self.cluster.clear()
        }
        Ok(())
    }
    pub fn packet(&mut self, ms: u64, video: bool, key: bool, payload: &[u8]) -> Result<()> {
        if ms < self.last || payload.is_empty() {
            return Err(io::Error::other("Out-of-order WebM packet"));
        }
        self.last = ms;
        if self.cluster.is_empty()
            || ms - self.base > 30000
            || self.cluster.len() > 8388608
            || video && key
        {
            self.flush()?;
            self.base = ms;
            self.cluster = num(0xe7, ms);
            if video && key {
                let offset = self.out.stream_position()? - self.start;
                self.cues.extend(tag(
                    0xbb,
                    &[
                        num(0xb3, ms),
                        tag(0xb7, &[num(0xf7, 1), num(0xf1, offset)].concat()),
                    ]
                    .concat(),
                ));
            }
        }
        let mut data = vec![if video { 0x81 } else { 0x82 }];
        data.extend(((ms - self.base) as i16).to_be_bytes());
        data.push(if key || !video { 128 } else { 0 });
        data.extend(payload);
        self.cluster.extend(tag(0xa3, &data));
        Ok(())
    }
    pub fn finish(mut self) -> Result<()> {
        if self.cues.is_empty() {
            return Err(io::Error::other("Missing WebM keyframe"));
        }
        self.flush()?;
        self.out.write_all(&tag(0x1c53bb6b, &self.cues))?;
        let size = self.out.stream_position()? - self.start;
        self.out.seek(SeekFrom::Start(self.start - 8))?;
        self.out.write_all(&(size | (1 << 56)).to_be_bytes())?;
        self.out.seek(SeekFrom::End(0))?;
        self.out.flush()
    }
}
