#![cfg(feature = "system-media")]
#[test]
#[ignore = "requires a Main 10 hardware encoder and independent decoder"]
fn main10_delivery() {
    let path = std::env::temp_dir().join(format!("mortar-main10-{}.mp4", std::process::id()));
    let mut writer = mortar_codecs::Writer::main10(&path, 1280, 720, 30.).unwrap();
    for k in 0..30 {
        let pixels = [k * 8, 25, 140, 255].repeat(1280 * 720);
        let yuv = mortar_codecs::p010(&pixels, 1280, 720).unwrap();
        writer.frame_p010(&yuv, &vec![0.; 3200]).unwrap();
    }
    writer.finish().unwrap();
    let probe = std::process::Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name,profile,pix_fmt,nb_frames",
            "-of",
            "csv=p=0",
        ])
        .arg(&path)
        .output()
        .unwrap();
    let info = String::from_utf8_lossy(&probe.stdout);
    println!("{info}");
    assert!(
        info.contains("hevc,Main 10")
            && info.contains("yuv420p10le")
            && info.trim().ends_with(",30")
    );
    assert!(std::process::Command::new("ffmpeg")
        .args(["-v", "error", "-xerror", "-i"])
        .arg(&path)
        .args(["-f", "null", "-"])
        .status()
        .unwrap()
        .success());
    std::fs::remove_file(path).unwrap()
}
