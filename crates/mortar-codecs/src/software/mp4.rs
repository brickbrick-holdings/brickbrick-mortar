//! One sample per chunk, 64-bit offsets, bounded packet buffering.
use std::io::{Result, Seek, SeekFrom, Write};
fn atom(t: &[u8; 4], v: &[u8]) -> Vec<u8> {
    [&((v.len() + 8) as u32).to_be_bytes()[..], t, v].concat()
}
fn words(v: &[u32]) -> Vec<u8> {
    v.iter().flat_map(|v| v.to_be_bytes()).collect()
}
fn matrix() -> Vec<u8> {
    words(&[65536, 0, 0, 0, 65536, 0, 0, 0, 1 << 30])
}
#[derive(Default)]
struct Table {
    sizes: Vec<u32>,
    offsets: Vec<u8>,
    sync: Vec<u32>,
}
impl Table {
    fn push(&mut self, pos: u64, size: usize) {
        self.sizes.push(size as u32);
        self.offsets.extend(pos.to_be_bytes())
    }
    #[allow(clippy::too_many_arguments)]
    fn track(
        self,
        w: u32,
        h: u32,
        scale: u32,
        step: u32,
        duration: u32,
        config: Option<Vec<u8>>,
    ) -> Vec<u8> {
        let video = config.is_some();
        let id = if video { 1 } else { 2 };
        let count = self.sizes.len() as u32;
        let tkhd = atom(
            b"tkhd",
            &[
                words(&[
                    7,
                    0,
                    0,
                    id,
                    0,
                    duration,
                    0,
                    0,
                    0,
                    if video { 0 } else { 1 << 24 },
                ]),
                matrix(),
                words(&[w << 16, h << 16]),
            ]
            .concat(),
        );
        let edit = atom(
            b"edts",
            &atom(
                b"elst",
                &words(&[0, 1, duration, if video { 0 } else { 1024 }, 65536]),
            ),
        );
        let mdhd = atom(b"mdhd", &words(&[0, 0, 0, scale, count * step, 0x55c40000]));
        let handler = atom(
            b"hdlr",
            &[
                words(&[0, 0]),
                if video { b"vide" } else { b"soun" }.to_vec(),
                words(&[0; 3]),
                b"Mortar\0".to_vec(),
            ]
            .concat(),
        );
        let dinf = atom(
            b"dinf",
            &atom(
                b"dref",
                &[words(&[0, 1]), atom(b"url ", &words(&[1]))].concat(),
            ),
        );
        let header = if video {
            atom(b"vmhd", &words(&[1, 0, 0]))
        } else {
            atom(b"smhd", &words(&[0, 0]))
        };
        let sample = if let Some(c) = config {
            atom(
                b"avc1",
                &[
                    words(&[0, 1, 0, 0, 0, 0, w << 16 | h, 0x480000, 0x480000, 0]),
                    vec![0, 1],
                    vec![0; 32],
                    vec![0, 24, 255, 255],
                    atom(b"avcC", &c),
                ]
                .concat(),
            )
        } else {
            let esds = atom(
                b"esds",
                &[
                    words(&[0]),
                    vec![3, 25, 0, 2, 0, 4, 17, 0x40, 0x15, 0, 8, 0],
                    words(&[256000, 212000]),
                    vec![5, 2, 0x11, 0x90, 6, 1, 2],
                ]
                .concat(),
            );
            atom(
                b"mp4a",
                &[words(&[0, 1, 0, 0, 2 << 16 | 16, 0, 48000 << 16]), esds].concat(),
            )
        };
        let stbl = atom(
            b"stbl",
            &[
                atom(b"stsd", &[words(&[0, 1]), sample].concat()),
                atom(b"stts", &words(&[0, 1, count, step])),
                if video {
                    atom(
                        b"stss",
                        &[words(&[0, self.sync.len() as u32]), words(&self.sync)].concat(),
                    )
                } else {
                    vec![]
                },
                atom(b"stsc", &words(&[0, 1, 1, 1, 1])),
                atom(
                    b"stsz",
                    &[words(&[0, 0, count]), words(&self.sizes)].concat(),
                ),
                atom(b"co64", &[words(&[0, count]), self.offsets].concat()),
            ]
            .concat(),
        );
        let minf = atom(b"minf", &[header, dinf, stbl].concat());
        atom(
            b"trak",
            &[tkhd, edit, atom(b"mdia", &[mdhd, handler, minf].concat())].concat(),
        )
    }
}
pub struct Index {
    v: Table,
    a: Table,
    w: u32,
    h: u32,
    rate: u32,
    config: Vec<u8>,
    base: u64,
    pos: u64,
}
impl Index {
    pub fn open(
        o: &mut (impl Seek + Write),
        w: u32,
        h: u32,
        fps: f64,
        config: Vec<u8>,
    ) -> Result<Self> {
        o.write_all(&atom(b"ftyp", b"isom\0\0\x02\0isomiso2avc1mp41"))?;
        let base = o.stream_position()?;
        o.write_all(b"\0\0\0\x01mdat")?;
        o.write_all(&[0; 8])?;
        Ok(Self {
            v: Table::default(),
            a: Table::default(),
            w,
            h,
            rate: (fps * 1000.).round() as u32,
            config,
            base,
            pos: base + 16,
        })
    }
    pub fn frames(&self) -> usize {
        self.v.sizes.len()
    }
    #[cfg(not(windows))]
    pub fn packet(
        &mut self,
        o: &mut impl Write,
        bytes: &[u8],
        config: &[u8],
        sync: bool,
    ) -> Result<()> {
        if self.frames() == 0 {
            if !sync || config.len() < 7 || config[0] != 1 {
                return Err(std::io::Error::other("Missing initial AVC configuration"));
            }
            self.config = config.to_vec()
        }
        self.v.push(self.pos, bytes.len());
        self.pos += bytes.len() as u64;
        if sync {
            self.v.sync.push(self.frames() as u32)
        }
        o.write_all(bytes)
    }
    pub fn video(&mut self, o: &mut impl Write, nal: &[u8], sync: bool) -> Result<()> {
        let size = nal.len() + 4;
        self.v.push(self.pos, size);
        self.pos += size as u64;
        if sync {
            self.v.sync.push(self.frames() as u32)
        }
        o.write_all(&(nal.len() as u32).to_be_bytes())?;
        o.write_all(nal)
    }
    pub fn audio(&mut self, o: &mut impl Write, a: &[u8]) -> Result<()> {
        self.a.push(self.pos, a.len());
        self.pos += a.len() as u64;
        o.write_all(a)
    }
    pub fn close(self, o: &mut (impl Seek + Write)) -> Result<()> {
        if self.frames() == 0 || self.frames() > 4294967 || self.a.sizes.len() > 4194303 {
            return Err(std::io::Error::other("Movie outside track duration bounds"));
        }
        o.seek(SeekFrom::Start(self.base + 8))?;
        o.write_all(&(self.pos - self.base).to_be_bytes())?;
        o.seek(SeekFrom::Start(self.pos))?;
        let ms = (self.frames() as f64 * 1_000_000. / self.rate as f64).round() as u32;
        let mvhd = atom(
            b"mvhd",
            &[
                words(&[0, 0, 0, 1000, ms, 65536, 0x01000000, 0, 0]),
                matrix(),
                words(&[0, 0, 0, 0, 0, 0, 3]),
            ]
            .concat(),
        );
        let video = self
            .v
            .track(self.w, self.h, self.rate, 1000, ms, Some(self.config));
        let audio = if self.a.sizes.len() > 1 {
            self.a.track(0, 0, 48000, 1024, ms, None)
        } else {
            vec![]
        };
        o.write_all(&atom(b"moov", &[mvhd, video, audio].concat()))
    }
}
