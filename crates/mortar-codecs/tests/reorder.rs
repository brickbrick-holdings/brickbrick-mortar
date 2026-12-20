use mortar_codecs::software::{Quality, Writer};
#[test]
fn fractional_rate_b_frames() {
    let path = std::env::temp_dir().join(format!("mortar-{}-bframes.mp4", std::process::id()));
    let mut out = Writer::new(&path, 174, 98, 30000. / 1001.)
        .unwrap()
        .quality(Quality::High)
        .key_interval(13);
    for i in 0..38 {
        let mut rgb = vec![0; 174 * 98 * 3];
        for (j, p) in rgb.chunks_exact_mut(3).enumerate() {
            let x = j % 174;
            let y = j / 174;
            let base = if i < 20 { 38 } else { 158 };
            p.fill(if (4 * i..4 * i + 16).contains(&x) {
                240
            } else if y > 60 && x > 110 {
                base + (x + y + i) % 30
            } else {
                base
            } as u8);
        }
        out.frame(&rgb, &[0.; 3204]).unwrap();
    }
    out.finish().unwrap();
    let data = std::fs::read(&path).unwrap();
    let ctts = data.windows(4).position(|tag| tag == b"ctts").unwrap();
    assert_eq!(data[ctts + 4], 1);
    let count = u32::from_be_bytes(data[ctts + 8..ctts + 12].try_into().unwrap()) as usize;
    let mut order = Vec::new();
    for chunk in data[ctts + 12..].chunks_exact(8).take(count) {
        let n = u32::from_be_bytes(chunk[..4].try_into().unwrap());
        let c = i32::from_be_bytes(chunk[4..].try_into().unwrap());
        assert!(matches!(c, -1001 | 0 | 1001));
        for _ in 0..n {
            order.push(order.len() as i32 + c / 1001);
        }
    }
    assert_eq!(&order[..3], &[0, 2, 1]);
    order.sort();
    assert_eq!(order, (0..38).collect::<Vec<_>>());
    if let Some(ffmpeg) = std::env::var_os("MORTAR_STRICT_DECODER") {
        let result = std::process::Command::new(ffmpeg)
            .args(["-v", "warning", "-xerror", "-i"])
            .arg(&path)
            .args([
                "-an",
                "-fps_mode",
                "passthrough",
                "-pix_fmt",
                "gray",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()
            .unwrap();
        assert!(
            result.status.success() && result.stderr.is_empty(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        assert_eq!(result.stdout.len(), 38 * 174 * 98);
        for (i, im) in result.stdout.chunks_exact(174 * 98).enumerate() {
            let row = &im[174 * 32..174 * 33];
            let start = row.iter().position(|&p| p > 210).unwrap();
            assert!(start.abs_diff(4 * i) <= 1, "{i} starts at {start}");
        }
    }
    #[cfg(windows)]
    {
        let mut r = mortar_codecs::Reader::open(&path).unwrap();
        for i in [1, 2, 14, 20, 32, 37, 5] {
            let im = r.at(i as f64 * 1001. / 30000.).unwrap();
            let start = (0..174).find(|&x| im.get_pixel(x, 32)[0] > 210).unwrap();
            assert!(start.abs_diff(i * 4) <= 1, "frame {i} starts at {start}");
        }
    }
    std::fs::remove_file(&path).unwrap();
}

#[test]
fn entropy_modes_and_profiles() {
    for (quality, profile, cabac) in [
        (Quality::Draft, 77, false),
        (Quality::Balanced, 77, true),
        (Quality::High, 100, true),
        (Quality::Archival, 100, true),
        (Quality::Custom { crf: 18, kbps: 0 }, 77, true),
    ] {
        let file = std::env::temp_dir().join(format!("mortar-profile-{}.mp4", std::process::id()));
        let mut writer = Writer::new(&file, 256, 144, 30.).unwrap().quality(quality);
        for frame in 0usize..19 {
            let mut rgb = vec![0u8; 256 * 144 * 3];
            for (p, px) in rgb.chunks_exact_mut(3).enumerate() {
                let x = p % 256;
                let y = p / 256;
                let phase = if x < 128 { y / 8 % 2 } else { x / 8 % 2 };
                let u = (x + 192 + frame * (if phase == 1 { 7 } else { 1 })) % 256;
                let l = ((u * 23 + y * 13 + (u / 19 + y / 21) * 57) % 128 + 40) as u8;
                if frame == 0 || x < 48 {
                    px.fill(63)
                } else if x > 220 && frame % 4 < 2 {
                    px.fill(187)
                } else {
                    px.copy_from_slice(&[l, l + 35, 210 - l]);
                }
            }
            writer.frame(&rgb, &[]).unwrap();
        }
        writer.finish().unwrap();
        let data = std::fs::read(&file).unwrap();
        let c = data.windows(4).position(|tag| tag == b"avcC").unwrap() + 4;
        assert_eq!(data[c + 1], profile);
        let pps = c + 11 + data[c + 7] as usize;
        assert_eq!(data[pps] & 31, 8);
        assert_eq!(data[pps + 1] & 0x20 != 0, cabac);
        if let Some(ffmpeg) = std::env::var_os("MORTAR_STRICT_DECODER") {
            let result = std::process::Command::new(ffmpeg)
                .args(["-v", "warning", "-xerror", "-i"])
                .arg(&file)
                .args(["-f", "null", "-"])
                .output()
                .unwrap();
            assert!(
                result.status.success() && result.stderr.is_empty(),
                "{quality:?}: {}",
                String::from_utf8_lossy(&result.stderr)
            );
        }
        std::fs::remove_file(file).unwrap();
    }
}
