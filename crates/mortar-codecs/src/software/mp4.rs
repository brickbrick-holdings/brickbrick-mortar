//! Streaming ISO BMFF writer with signed composition offsets and fast start.
use std::io::{BufWriter, Read, Result, Seek, SeekFrom, Write};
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
    offsets: Vec<u64>,
    counts: Vec<u32>,
    end: u64,
    hevc: bool,
    cts: Vec<i32>,
    sync: Vec<u32>,
}
impl Table {
    fn push(&mut self, pos: u64, size: usize) {
        self.sizes.push(size as u32);
        if self.end == pos && !self.counts.is_empty() {
            *self.counts.last_mut().unwrap() += 1;
        } else {
            self.offsets.push(pos);
            self.counts.push(1);
        }
        self.end = pos + size as u64;
    }
    #[allow(clippy::too_many_arguments)]
    fn track(
        &self,
        w: u32,
        h: u32,
        scale: u32,
        step: u32,
        duration: u32,
        config: Option<Vec<u8>>,
        shift: u64,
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
                &words(&[
                    0,
                    1,
                    duration,
                    if video {
                        self.cts.first().copied().unwrap_or(0).max(0) as u32
                    } else {
                        1024
                    },
                    65536,
                ]),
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
                if self.hevc { b"hvc1" } else { b"avc1" },
                &[
                    words(&[0, 1, 0, 0, 0, 0, w << 16 | h, 0x480000, 0x480000, 0]),
                    vec![0, 1],
                    vec![0; 32],
                    vec![0, 24, 255, 255],
                    atom(if self.hevc { b"hvcC" } else { b"avcC" }, &c),
                    atom(
                        b"colr",
                        if h >= 720 {
                            b"nclx\x00\x01\x00\x01\x00\x01\x00"
                        } else {
                            b"nclx\x00\x06\x00\x06\x00\x06\x00"
                        },
                    ),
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
        let mut stsc = vec![0, 0];
        let mut last = 0;
        for (i, &n) in self.counts.iter().enumerate() {
            if n != last {
                stsc.extend([i as u32 + 1, n, 1]);
                last = n;
                stsc[1] += 1
            }
        }
        let mut ctts = vec![1 << 24, 0];
        for &value in &self.cts {
            let n = ctts.len();
            if n > 2 && ctts[n - 1] == value as u32 {
                ctts[n - 2] += 1
            } else {
                ctts.extend([1, value as u32]);
                ctts[1] += 1
            }
        }
        let mut offsets = words(&[0, self.offsets.len() as u32]);
        let wide = self.offsets.last().copied().unwrap_or(0) + shift > u32::MAX as u64;
        for off in &self.offsets {
            let pos = off + shift;
            if wide {
                offsets.extend(pos.to_be_bytes())
            } else {
                offsets.extend((pos as u32).to_be_bytes())
            }
        }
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
                atom(b"stsc", &words(&stsc)),
                if self.cts.iter().any(|&v| v != 0) {
                    atom(b"ctts", &words(&ctts))
                } else {
                    vec![]
                },
                atom(
                    b"stsz",
                    &[words(&[0, 0, count]), words(&self.sizes)].concat(),
                ),
                atom(if wide { b"co64" } else { b"stco" }, &offsets),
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
    step: u32,
    pub(super) config: Vec<u8>,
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
        o.write_all(&atom(b"ftyp", b"isom\0\0\x02\0isomiso2mp41mtr9"))?;
        let base = o.stream_position()?;
        o.write_all(b"\0\0\0\x01mdat")?;
        o.write_all(&[0; 8])?;
        let (rate, step) = [24000, 30000, 60000, 120000]
            .into_iter()
            .find(|&r| (fps - r as f64 / 1001.).abs() < 0.0002)
            .map(|r| (r, 1001))
            .unwrap_or(((fps * 1000.).round() as u32, 1000));
        Ok(Self {
            v: Table::default(),
            a: Table::default(),
            w,
            h,
            rate,
            step,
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
        main10: bool,
    ) -> Result<()> {
        if self.frames() == 0 {
            if !sync || config.len() < 7 || config[0] != 1 {
                return Err(std::io::Error::other("Missing initial AVC configuration"));
            }
            self.v.hevc = main10;
            self.config = config.to_vec()
        }
        self.v.cts.push(0);
        self.v.push(self.pos, bytes.len());
        self.pos += bytes.len() as u64;
        if sync {
            self.v.sync.push(self.frames() as u32)
        }
        o.write_all(bytes)
    }
    pub fn video(
        &mut self,
        o: &mut impl Write,
        nal: &[u8],
        sync: bool,
        offset_frames: i32,
    ) -> Result<()> {
        let size = nal.len();
        self.v.cts.push(offset_frames * self.step as i32);
        self.v.push(self.pos, size);
        self.pos += size as u64;
        if sync {
            self.v.sync.push(self.frames() as u32)
        }

        o.write_all(nal)
    }
    pub fn audio(&mut self, o: &mut impl Write, a: &[u8]) -> Result<()> {
        self.a.push(self.pos, a.len());
        self.pos += a.len() as u64;
        o.write_all(a)
    }
    pub fn close(self, o: &mut BufWriter<std::fs::File>) -> Result<()> {
        if self.frames() == 0 || self.frames() > 4294967 || self.a.sizes.len() > 4194303 {
            return Err(std::io::Error::other("Movie outside track duration bounds"));
        }
        o.seek(SeekFrom::Start(self.base + 8))?;
        o.write_all(&(self.pos - self.base).to_be_bytes())?;
        o.seek(SeekFrom::Start(self.pos))?;
        let ms =
            (self.frames() as f64 * self.step as f64 * 1000. / self.rate as f64).round() as u32;
        let mvhd = atom(
            b"mvhd",
            &[
                words(&[0, 0, 0, 1000, ms, 65536, 0x01000000, 0, 0]),
                matrix(),
                words(&[0, 0, 0, 0, 0, 0, 3]),
            ]
            .concat(),
        );
        let build = |shift| {
            let video = self.v.track(
                self.w,
                self.h,
                self.rate,
                self.step,
                ms,
                Some(self.config.clone()),
                shift,
            );
            let audio = if self.a.sizes.len() > 1 {
                self.a.track(0, 0, 48000, 1024, ms, None, shift)
            } else {
                vec![]
            };
            atom(b"moov", &[mvhd.clone(), video, audio].concat())
        };
        let mut moov = build(0);
        loop {
            let len = moov.len();
            moov = build(len as u64);
            if moov.len() == len {
                break;
            }
        }
        o.flush()?;
        let f = o.get_mut();
        let mut buf = vec![0; ((self.pos - self.base) as usize).min(4 * 1024 * 1024)];
        let mut end = self.pos;
        while end > self.base {
            let n = ((end - self.base) as usize).min(buf.len());
            end -= n as u64;
            f.seek(SeekFrom::Start(end))?;
            f.read_exact(&mut buf[..n])?;
            f.seek(SeekFrom::Start(end + moov.len() as u64))?;
            f.write_all(&buf[..n])?;
        }
        f.seek(SeekFrom::Start(self.base))?;
        f.write_all(&moov)
    }
}
