//! Stereo 48 kHz audio delivery. FLAC uses independent 24-bit verbatim
//! subframes as a fallback for noise, and first-order Rice prediction otherwise.
use std::io::{self, Seek, SeekFrom, Write};
const RATE: u32 = 48000;
fn crc8(b: &[u8]) -> u8 {
    let mut c = 0u8;
    for &v in b {
        c ^= v;
        for _ in 0..8 {
            c = (c << 1) ^ if c & 128 != 0 { 7 } else { 0 };
        }
    }
    c
}
fn crc16(b: &[u8]) -> u16 {
    let mut c = 0u16;
    for &v in b {
        c ^= (v as u16) << 8;
        for _ in 0..8 {
            c = (c << 1) ^ if c & 32768 != 0 { 0x8005 } else { 0 };
        }
    }
    c
}
fn number(v: u32, out: &mut Vec<u8>) {
    if v < 128 {
        out.push(v as u8);
        return;
    }
    let n = (2..=6).find(|&n| v < (1 << (5 * n + 1))).unwrap_or(6);
    out.push((0xffu8 << (8 - n)) | (v >> (6 * (n - 1))) as u8);
    for i in (0..n - 1).rev() {
        out.push(128 | ((v >> (6 * i)) & 63) as u8)
    }
}
struct Bits {
    bytes: Vec<u8>,
    pending: u64,
    len: u32,
}
impl Bits {
    fn put(&mut self, v: u32, n: u32) {
        self.pending = (self.pending << n) | (v as u64 & ((1 << n) - 1));
        self.len += n;
        while self.len >= 8 {
            self.len -= 8;
            self.bytes.push((self.pending >> self.len) as u8);
        }
    }
}
fn signed(v: f32) -> i32 {
    (v * 8388608.).round().clamp(-8388608., 8388607.) as i32
}
fn flac(pcm: &[f32], index: u32) -> Vec<u8> {
    let n = pcm.len() / 2;
    let mut head = vec![0xff, 0xf8, 0x7a, 0x1c];
    number(index, &mut head);
    head.extend(((n - 1) as u16).to_be_bytes());
    head.push(crc8(&head));
    let mut bits = Bits {
        bytes: head,
        pending: 0,
        len: 0,
    };
    for ch in 0..2 {
        let data = pcm[ch..]
            .iter()
            .step_by(2)
            .map(|&v| signed(v))
            .collect::<Vec<_>>();
        let residual = data
            .windows(2)
            .map(|v| {
                let d = v[1] - v[0];
                ((d << 1) ^ (d >> 31)) as u32
            })
            .collect::<Vec<_>>();
        let mean = residual.iter().map(|&x| x as u64).sum::<u64>() / residual.len().max(1) as u64;
        let k = mean.max(1).ilog2().min(14);
        let cost = 38
            + residual
                .iter()
                .map(|&x| (x >> k) as u64 + 1 + k as u64)
                .sum::<u64>();
        if cost >= 24 * n as u64 {
            bits.put(2, 8);
            for v in data {
                bits.put(v as u32, 24)
            }
        } else {
            bits.put(18, 8);
            bits.put(data[0] as u32, 24);
            bits.put(0, 6);
            bits.put(k, 4);
            for v in residual {
                let mut q = v >> k;
                while q > 0 {
                    let m = q.min(32);
                    bits.put(0, m);
                    q -= m;
                }
                bits.put(1, 1);
                bits.put(v, k)
            }
        }
    }
    if bits.len > 0 {
        bits.put(0, 8 - bits.len)
    }
    let checksum = crc16(&bits.bytes);
    bits.bytes.extend(checksum.to_be_bytes());
    bits.bytes
}
pub struct Sink<W: Write + Seek> {
    out: W,
    format: String,
    samples: u64,
    blocks: u32,
    pending: Vec<f32>,
    aac: Option<super::aac::Stream>,
}
impl<W: Write + Seek> Sink<W> {
    pub fn new(mut out: W, format: &str) -> io::Result<Self> {
        match format {
            "wav" => {
                out.write_all(b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x02\0")?;
                out.write_all(&RATE.to_le_bytes())?;
                out.write_all(&(RATE * 6).to_le_bytes())?;
                out.write_all(b"\x06\0\x18\0data\0\0\0\0")?;
            }
            "flac" => {
                out.write_all(b"fLaC\x80\0\0\x22\x10\0\x10\0")?;
                out.write_all(&[0; 30])?;
            }
            "aac" => (),
            _ => return Err(io::Error::other("Unknown audio format")),
        }
        Ok(Self {
            out,
            format: format.into(),
            samples: 0,
            blocks: 0,
            pending: Vec::new(),
            aac: (format == "aac").then(super::aac::Stream::new),
        })
    }
    pub fn send(&mut self, data: &[f32]) -> io::Result<()> {
        if data.len() % 2 != 0 {
            return Err(io::Error::other("Expected stereo audio"));
        }
        self.samples += (data.len() / 2) as u64;
        if self.format == "wav" {
            if self.samples * 6 + 36 > u32::MAX as u64 {
                return Err(io::Error::other("WAV exceeds 4 GB"));
            }
            for &v in data {
                self.out.write_all(&signed(v).to_le_bytes()[..3])?
            }
            return Ok(());
        }
        self.pending.extend_from_slice(data);
        let width = if self.aac.is_some() { 2048 } else { 8192 };
        for pcm in self.pending.chunks_exact(width) {
            if let Some(enc) = &mut self.aac {
                let packet = enc.packet(pcm);
                let len = packet.len() + 7;
                if len > 8191 {
                    return Err(io::Error::other("Oversize AAC frame"));
                }
                self.out.write_all(&[
                    0xff,
                    0xf1,
                    0x4c,
                    0x80 | (len >> 11) as u8,
                    (len >> 3) as u8,
                    ((len & 7) << 5) as u8 | 31,
                    0xfc,
                ])?;
                self.out.write_all(&packet)?;
            } else {
                self.out.write_all(&flac(pcm, self.blocks))?;
            }
            self.blocks += 1;
        }
        self.pending.drain(..self.pending.len() / width * width);
        Ok(())
    }
    pub fn finish(mut self) -> io::Result<()> {
        if self.aac.is_some() {
            let flush = 2048 + (2048 - self.pending.len()) % 2048;
            self.send(&vec![0.; flush])?
        } else if self.format == "wav" {
            let size = (self.samples * 6) as u32;
            self.out.seek(SeekFrom::Start(4))?;
            self.out.write_all(&(size + 36).to_le_bytes())?;
            self.out.seek(SeekFrom::Start(40))?;
            self.out.write_all(&size.to_le_bytes())?;
        } else {
            if !self.pending.is_empty() {
                self.out.write_all(&flac(&self.pending, self.blocks))?
            }
            if self.samples >= 1 << 36 {
                return Err(io::Error::other("FLAC exceeds sample limit"));
            }
            self.out.seek(SeekFrom::Start(18))?;
            self.out.write_all(
                &(((RATE as u64) << 44) | (1 << 41) | (23 << 36) | self.samples).to_be_bytes(),
            )?;
        }
        self.out.flush()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stereo_delivery() {
        let dir = std::env::temp_dir().join(format!("mortar-stems-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pcm = (0..100012)
            .map(|i| ((i / 2) as f32 * 0.027).sin() * 0.6)
            .collect::<Vec<_>>();
        for format in ["wav", "flac", "aac"] {
            let path = dir.join(format!("sample.{format}"));
            let mut sink = Sink::new(
                io::BufWriter::new(std::fs::File::create(&path).unwrap()),
                format,
            )
            .unwrap();
            for part in pcm.chunks(3200) {
                sink.send(part).unwrap()
            }
            sink.finish().unwrap();
            if let Ok(ff) = std::env::var("MORTAR_STRICT_DECODER") {
                let run = std::process::Command::new(ff)
                    .args(["-v", "error", "-xerror", "-i"])
                    .arg(&path)
                    .args(["-f", "s24le", "-"])
                    .output()
                    .unwrap();
                assert!(
                    run.status.success(),
                    "{format}: {}",
                    String::from_utf8_lossy(&run.stderr)
                );
                if format != "aac" {
                    let expected = pcm
                        .iter()
                        .flat_map(|&v| signed(v).to_le_bytes()[..3].to_vec())
                        .collect::<Vec<_>>();
                    assert_eq!(run.stdout.len(), expected.len());
                    assert!(run.stdout == expected)
                }
            }
            std::fs::remove_file(path).unwrap();
        }
        std::fs::remove_dir(dir).unwrap()
    }
}

#[test]
#[ignore = "requires an independent AAC decoder"]
fn transient_and_music_decode() {
    let ff = std::env::var("MORTAR_STRICT_DECODER").unwrap_or_else(|_| "ffmpeg".into());
    let path = std::env::temp_dir().join(format!("mortar-attack-{}.aac", std::process::id()));
    let onset = 8 * 1024 + 768;
    let mut pcm = vec![0.; 48000 * 2];
    for n in onset..48000 {
        let t = (n - onset) as f32 / 48000.;
        let transient = (-t * 240.).exp() * (t * 18332. + 1.2).sin() * 0.5;
        let note = |hz: f32| (t * std::f32::consts::TAU * hz).sin();
        pcm[n * 2] = transient + 0.24 * note(220.) + 0.18 * note(330.) + 0.12 * note(440.);
        pcm[n * 2 + 1] = transient + 0.24 * note(220.) + 0.18 * note(330.) + 0.12 * note(550.);
    }
    let mut sink = Sink::new(std::fs::File::create(&path).unwrap(), "aac").unwrap();
    sink.send(&pcm).unwrap();
    sink.finish().unwrap();
    let output = std::process::Command::new(ff)
        .args(["-v", "error", "-xerror", "-i"])
        .arg(&path)
        .args(["-f", "f32le", "-"])
        .output()
        .unwrap();
    std::fs::remove_file(path).unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let decoded = output
        .stdout
        .chunks_exact(4)
        .skip(2048)
        .map(|v| f32::from_le_bytes(v.try_into().unwrap()))
        .collect::<Vec<_>>();
    let power = |s: &[f32]| s.iter().map(|v| v * v).sum::<f32>() / s.len() as f32;
    let pre = 10. * (power(&decoded[(onset - 400) * 2..onset * 2]) + 1e-12).log10();
    let error = pcm[onset * 2..]
        .iter()
        .zip(&decoded[onset * 2..])
        .map(|(a, b)| a - b)
        .collect::<Vec<_>>();
    let snr = 10. * (power(&pcm[onset * 2..]) / power(&error)).log10();
    println!("Attack pre-echo {pre:.2} dBFS, stereo SNR {snr:.2} dB");
    assert!(pre < -40. && snr > 20.);
}
