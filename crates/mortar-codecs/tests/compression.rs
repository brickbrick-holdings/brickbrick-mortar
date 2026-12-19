use mortar_codecs::software::Writer;
#[test]
fn seekable_low_motion() {
    let p = std::env::temp_dir().join(format!("mortar-{}-rate.mp4", std::process::id()));
    let mut enc = Writer::new(&p, 320, 180, 30000. / 1001.).unwrap();
    for f in 0..35 {
        let mut rgb = vec![0; 320 * 180 * 3];
        for (i, c) in rgb.chunks_exact_mut(3).enumerate() {
            let x = i % 320;
            let y = i / 320;
            c.copy_from_slice(if (f * 3..f * 3 + 20).contains(&x) {
                &[220; 3]
            } else {
                &[64; 3]
            });
            if x >= 224 {
                c[0] = y as u8;
            }
        }
        enc.frame(&rgb, &[0.; 3200]).unwrap()
    }
    enc.finish().unwrap();
    let bytes = std::fs::read(&p).unwrap();
    let loc = |tag: &[u8]| bytes.windows(4).position(|s| s == tag).unwrap();
    assert!(loc(b"moov") < loc(b"mdat"));
    assert!(bytes.len() < 40_000, "{}", bytes.len());
    let mut input = mortar_codecs::Reader::open(&p).unwrap();
    for f in [0, 3, 24, 33, 2] {
        let im = input.at(f as f64 * 1001. / 30000.).unwrap();
        assert!(im.get_pixel(3 * f + 8, 46)[0] > 185);
        assert!(im.get_pixel(157, 86)[0] < 90);
    }
    drop(input);
    if std::env::var_os("MORTAR_KEEP_FIXTURES").is_none() {
        std::fs::remove_file(p).unwrap();
    }
}
