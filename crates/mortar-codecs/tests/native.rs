#[test]
fn roundtrip() {
    for ext in ["mp4"] {
        let p = std::env::temp_dir().join(format!("mortar-{}-test.{ext}", std::process::id()));
        let now = std::time::Instant::now();
        let mut out = mortar_codecs::Writer::new(&p, 128, 96, 30.).unwrap();
        for i in 0..30 {
            out.frame(
                &vec![i * 6; 128 * 96 * 3],
                &(0..3200)
                    .map(|n| 0.2 * ((n / 2) as f32 * 0.05).sin())
                    .collect::<Vec<_>>(),
            )
            .unwrap()
        }
        out.finish().unwrap();
        strict(&p);
        println!("{} {:?}", p.display(), now.elapsed());
        let probe = mortar_codecs::inspect(&p).unwrap();
        assert_eq!((probe.width, probe.height), (128, 96));
        assert!(probe.audio && (probe.seconds - 1.).abs() < 0.07);
        let mut r = mortar_codecs::Reader::open(&p).unwrap();
        for i in [0, 6, 27, 1] {
            let shot = r.at(i as f64 / 30.).unwrap();
            let x = shot.get_pixel(45, 50)[0] as i32;
            assert!((x - i * 6).abs() < 12, "{ext} {i} {x}")
        }
        let samples = mortar_codecs::pcm(&p, 0., 1.).unwrap();
        assert!(samples.len() > 92000 && samples.iter().any(|x| x.abs() > 0.05));
        if std::env::var_os("MORTAR_KEEP_FIXTURES").is_none() {
            std::fs::remove_file(&p).unwrap()
        }
    }
}

#[test]
fn software() {
    let p = std::env::temp_dir().join(format!("mortar-{}-software.mp4", std::process::id()));
    let mut out = mortar_codecs::software::Writer::new(&p, 130, 98, 30.).unwrap();
    let now = std::time::Instant::now();
    for i in 0..30 {
        let mut rgb = vec![0; 130 * 98 * 3];
        for y in 0..98 {
            for x in 0..130 {
                rgb[3 * (y * 130 + x)..][..3].copy_from_slice(&[
                    if x < 20 + i * 3 { 220 } else { 40 },
                    y as u8,
                    12,
                ]);
            }
        }
        out.frame(
            &rgb,
            &(0..3200)
                .map(|n| {
                    0.20 * (((i * 1600 + n / 2) as f32) * std::f32::consts::TAU * 440. / 48000.)
                        .sin()
                })
                .collect::<Vec<_>>(),
        )
        .unwrap()
    }
    out.finish().unwrap();
    strict(&p);
    println!("{} {:?}", p.display(), now.elapsed());
    #[cfg(windows)]
    {
        let mut r = mortar_codecs::Reader::open(&p).unwrap();
        for i in [1, 22, 6] {
            let shot = r.at(i as f64 / 30.).unwrap();
            assert_eq!(shot.dimensions(), (130, 98));
            let x = shot.get_pixel(46, 48)[0] as i32;
            assert!((x - if i >= 9 { 220 } else { 40 }).abs() < 18, "{i} {x}");
            assert!(shot.get_pixel(0, 3)[1] < 13);
        }
        let a = mortar_codecs::pcm(&p, 0., 1.).unwrap();
        let rms = (a.iter().map(|x| x * x).sum::<f32>() / (a.len() as f32)).sqrt();
        let crossings = a
            .chunks_exact(2)
            .map(|p| p[0])
            .collect::<Vec<_>>()
            .windows(2)
            .filter(|p| p[0] < 0. && p[1] >= 0.)
            .count();
        println!("rms {rms} crossings {crossings}");
        assert!(a.len() > 92000 && (0.11..0.17).contains(&rms) && (415..465).contains(&crossings));
    }
    if std::env::var_os("MORTAR_KEEP_FIXTURES").is_none() {
        std::fs::remove_file(&p).unwrap()
    }
}

fn strict(path: &std::path::Path) {
    if let Some(ffmpeg) = std::env::var_os("MORTAR_STRICT_DECODER") {
        let result = std::process::Command::new(ffmpeg)
            .args(["-v", "warning", "-xerror", "-i"])
            .arg(path)
            .args(["-f", "null", "-"])
            .output()
            .expect("Start strict decoder");
        assert!(
            result.status.success() && result.stderr.is_empty(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        )
    }
}

// Exercise the same grey ramp that the Linux writer sees without hardware.
// Decode it independently so a seek error can be distinguished from rate control.
#[test]
#[ignore = "requires FFmpeg on PATH"]
fn portable_grey_ramp() {
    let path = std::env::temp_dir().join(format!("mortar-{}-ramp.mp4", std::process::id()));
    let mut writer = mortar_codecs::software::Writer::new(&path, 128, 96, 30.).unwrap();
    for i in 0..30 {
        writer
            .frame(&vec![i * 6; 128 * 96 * 3], &[0.; 3200])
            .unwrap();
    }
    writer.finish().unwrap();
    let result = std::process::Command::new("ffmpeg")
        .args(["-v", "warning", "-xerror", "-i"])
        .arg(&path)
        .args(["-pix_fmt", "rgb24", "-f", "rawvideo", "-"])
        .output()
        .unwrap();
    std::fs::remove_file(path).unwrap();
    assert!(result.status.success() && result.stderr.is_empty());
    assert_eq!(result.stdout.len(), 30 * 128 * 96 * 3);
    let ramp = result
        .stdout
        .chunks_exact(128 * 96 * 3)
        .map(|p| p[3 * (50 * 128 + 45)])
        .collect::<Vec<_>>();
    println!("Decoded ramp {ramp:?}");
    for (i, v) in ramp.into_iter().enumerate() {
        assert!(v.abs_diff((i * 6) as u8) < 12, "frame {i} decoded to {v}");
    }
}

#[test]
fn main10_when_available() {
    let file = std::env::temp_dir().join(format!("mortar-main10-{}.mp4", std::process::id()));
    let mut writer = match mortar_codecs::Writer::main10(&file, 640, 360, 30.) {
        Ok(v) => v,
        Err(e) => {
            println!("Main 10 hardware unavailable on this host: {e}");
            return;
        }
    };
    for i in 0..30 {
        let frame =
            mortar_codecs::p010(&[i * 6, 80, 150, 255].repeat(640 * 360), 640, 360).unwrap();
        writer.frame_p010(&frame, &vec![0.; 3200]).unwrap();
    }
    writer.finish().unwrap();
    strict(&file);
    if std::env::var_os("MORTAR_STRICT_DECODER").is_some() {
        let probe = std::process::Command::new("ffprobe")
            .args([
                "-v",
                "error",
                "-select_streams",
                "v",
                "-show_entries",
                "stream=codec_name,pix_fmt",
            ])
            .arg(&file)
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&probe.stdout);
        assert!(
            text.contains("hevc") && text.contains("yuv420p10le"),
            "{text}"
        );
    }
    std::fs::remove_file(file).unwrap();
}
