#[test]
fn silent_scrub_proxy() {
    let p = std::env::temp_dir().join(format!("mortar-{}-silent-proxy.mp4", std::process::id()));
    let mut writer = match mortar_codecs::Writer::proxy(&p, 320, 180, 30.) {
        Ok(v) => Ok(v),
        Err(e) => {
            println!("Using portable encoder: {e}");
            Err(mortar_codecs::software::Writer::new(&p, 320, 180, 30.)
                .unwrap()
                .key_interval(8))
        }
    };
    for f in 0..120 {
        let rgb = vec![(f / 30 % 2) * 255; 320 * 180 * 3];
        match &mut writer {
            Ok(w) => w.frame(&rgb, &[]),
            Err(w) => w.frame(&rgb, &[]),
        }
        .unwrap();
    }
    match writer {
        Ok(w) => w.finish(),
        Err(w) => w.finish(),
    }
    .unwrap();
    let probe = mortar_codecs::inspect(&p).unwrap();
    assert_eq!(probe.width, 320);
    assert!((probe.seconds - 4.).abs() < 0.05);
    if let Some(bin) = std::env::var_os("MORTAR_PROBE") {
        let out = std::process::Command::new(bin)
            .args([
                "-v",
                "error",
                "-select_streams",
                "v",
                "-show_entries",
                "frame=key_frame",
                "-of",
                "csv=p=0",
            ])
            .arg(&p)
            .output()
            .unwrap();
        assert!(out.status.success());
        let frames = String::from_utf8(out.stdout).unwrap();
        let mut last = -8;
        let mut count = 0;
        for row in frames.lines().filter(|v| v.starts_with(['0', '1'])) {
            if row.starts_with('1') {
                last = count
            }
            assert!(count - last < 8, "Keyframe gap at {count}");
            count += 1;
        }
        assert_eq!(count, 120);
    }
    std::fs::remove_file(p).unwrap();
}
