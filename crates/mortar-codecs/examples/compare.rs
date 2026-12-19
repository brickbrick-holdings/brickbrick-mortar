//! Compare in-process media backends on an identical synthetic 30 fps timeline.
use mortar_codecs::{software, Writer};
use std::{fs::File, io::Write, path::Path, time::Instant};
fn main() -> Result<(), String> {
    let dir = std::env::args()
        .nth(1)
        .ok_or("Provide a temporary output directory")?;
    if std::env::args().nth(2).as_deref() == Some("--real") {
        use std::io::Read;
        let path = Path::new(&dir).join("camera.mp4");
        let mut input = std::io::stdin().lock();
        let mut rgb = vec![0; 1920 * 1080 * 3];
        let mut out = software::Writer::new(&path, 1920, 1080, 30.)?;
        let now = Instant::now();
        for _ in 0..300 {
            input.read_exact(&mut rgb).map_err(|e| e.to_string())?;
            out.frame(&rgb, &[0.; 3200])?;
        }
        out.finish()?;
        println!(
            "camera {:.2} fps {} bytes",
            300. / now.elapsed().as_secs_f64(),
            path.metadata().unwrap().len()
        );
        return Ok(());
    }
    let mut log = vec![];
    for (w, h, n) in [(1920, 1080, 45), (3840, 2160, 12)] {
        let mut rgb = vec![0; (w * h * 3) as usize];
        for (i, pixel) in rgb.chunks_exact_mut(3).enumerate() {
            let (x, y) = (i % w as usize, i / w as usize);
            pixel.copy_from_slice(&[
                (255 * x / w as usize) as u8,
                (255 * y / h as usize) as u8,
                80,
            ]);
        }
        let tone = (0..3200)
            .map(|i| 0.2 * (std::f32::consts::TAU * 330. * (i / 2) as f32 / 48000.).sin())
            .collect::<Vec<_>>();
        for name in ["reference", "system", "portable"] {
            let path = Path::new(&dir).join(format!("{name}-{h}.mp4"));
            let mut raw = if name == "reference" {
                Some(File::create(path.with_extension("rgb")).unwrap())
            } else {
                None
            };
            let mut pcm = if name == "reference" {
                Some(File::create(path.with_extension("pcm")).unwrap())
            } else {
                None
            };
            let now = Instant::now();
            let mut accelerated = if name == "system" {
                Some(Writer::new(&path, w, h, 30.)?)
            } else {
                None
            };
            let mut fallback = if name == "portable" {
                Some(software::Writer::new(&path, w, h, 30.)?)
            } else {
                None
            };
            let mut frame = rgb.clone();
            for i in 0..n {
                frame.copy_from_slice(&rgb);
                for y in 0..h as usize {
                    let a = (y * w as usize + i * 12) * 3;
                    frame[a..a + 96 * 3].fill(210);
                }
                if let (Some(r), Some(p)) = (raw.as_mut(), pcm.as_mut()) {
                    r.write_all(&frame).unwrap();
                    p.write_all(
                        &tone
                            .iter()
                            .flat_map(|v| v.to_le_bytes())
                            .collect::<Vec<_>>(),
                    )
                    .unwrap();
                }
                if let Some(writer) = accelerated.as_mut() {
                    writer.frame(&frame, &tone)?
                }
                if let Some(writer) = fallback.as_mut() {
                    writer.frame(&frame, &tone)?
                }
            }
            if let Some(out) = accelerated {
                out.finish()?
            }
            if let Some(out) = fallback {
                out.finish()?
            }
            if name != "reference" {
                log.push(format!(
                    "{name} {h}p {n} frames {:.2} fps {} bytes",
                    n as f64 / now.elapsed().as_secs_f64(),
                    path.metadata().unwrap().len()
                ))
            }
        }
    }
    for row in log {
        println!("{row}")
    }
    Ok(())
}
