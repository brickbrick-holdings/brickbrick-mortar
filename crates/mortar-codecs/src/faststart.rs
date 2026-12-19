//! Relocate a final Media Foundation movie box without buffering the media.
use std::{
    fs::OpenOptions,
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};
fn bad() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid MP4 layout")
}
fn adjust(mut data: &mut [u8], offset: u64) -> io::Result<()> {
    while data.len() >= 8 {
        let size = u32::from_be_bytes(data[..4].try_into().unwrap()) as usize;
        if size < 8 || size > data.len() {
            return Err(bad());
        }
        let (atom, rest) = data.split_at_mut(size);
        let tag: [u8; 4] = atom[4..8].try_into().unwrap();
        match &tag {
            b"trak" | b"mdia" | b"minf" | b"stbl" => adjust(&mut atom[8..], offset)?,
            b"stco" | b"co64" => {
                let n = u32::from_be_bytes(atom.get(12..16).ok_or_else(bad)?.try_into().unwrap())
                    as usize;
                let step = if &tag == b"stco" { 4 } else { 8 };
                if n > (size - 16) / step {
                    return Err(bad());
                }
                for field in atom[16..].chunks_exact_mut(step).take(n) {
                    let mut word = [0u8; 8];
                    word[8 - step..].copy_from_slice(field);
                    let value = u64::from_be_bytes(word)
                        .checked_add(offset)
                        .ok_or_else(bad)?;
                    if step == 4 && value > u32::MAX as u64 {
                        return Err(bad());
                    }
                    field.copy_from_slice(&value.to_be_bytes()[8 - step..]);
                }
            }
            _ => {}
        }
        data = rest;
    }
    Ok(())
}
pub fn move_index(path: &Path) -> io::Result<()> {
    let mut file = OpenOptions::new().read(true).write(true).open(path)?;
    let len = file.metadata()?.len();
    let mut at = 0;
    let mut insert = None;
    while at + 8 <= len {
        file.seek(SeekFrom::Start(at))?;
        let mut head = [0u8; 8];
        file.read_exact(&mut head)?;
        let mut size = u32::from_be_bytes(head[..4].try_into().unwrap()) as u64;
        let tag = [head[4], head[5], head[6], head[7]];
        if size == 1 {
            file.read_exact(&mut head)?;
            size = u64::from_be_bytes(head)
        }
        if size < 8 || size > len - at {
            return Err(bad());
        }
        if &tag == b"mdat" && insert.is_none() {
            insert = Some(at)
        }
        if &tag == b"moov" {
            let Some(start) = insert else { return Ok(()) };
            if at + size != len || size > 256 * 1024 * 1024 {
                return Err(bad());
            }
            let mut info = vec![0; size as usize];
            file.seek(SeekFrom::Start(at))?;
            file.read_exact(&mut info)?;
            adjust(&mut info[8..], size)?;
            let mut buf = vec![0; 1024 * 1024];
            while at > start {
                let n = (at - start).min(buf.len() as u64);
                at -= n;
                file.seek(SeekFrom::Start(at))?;
                file.read_exact(&mut buf[..n as usize])?;
                file.seek(SeekFrom::Start(at + size))?;
                file.write_all(&buf[..n as usize])?;
            }
            file.seek(SeekFrom::Start(start))?;
            file.write_all(&info)?;
            return file.flush();
        }
        at += size;
    }
    Err(bad())
}
