use std::{env, path::PathBuf, process::Command};
fn main() {
    let os = env::var("CARGO_CFG_TARGET_OS").unwrap();
    if os == "windows" || env::var_os("CARGO_FEATURE_SYSTEM_MEDIA").is_none() {
        return;
    }
    let dir = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let obj = dir.join("system.o");
    let mut cc = Command::new("cc");
    cc.args(["-O2", "-fPIC", "-c", "-o"]).arg(&obj);
    if os == "macos" {
        let arch = if env::var("CARGO_CFG_TARGET_ARCH").unwrap() == "aarch64" {
            "arm64"
        } else {
            "x86_64"
        };
        cc.args(["-arch", arch, "-fobjc-arc", "src/apple.m"]);
        for f in [
            "Foundation",
            "CoreFoundation",
            "AVFoundation",
            "VideoToolbox",
            "CoreMedia",
            "CoreVideo",
            "AudioToolbox",
        ] {
            println!("cargo:rustc-link-lib=framework={f}")
        }
        println!("cargo:rustc-link-lib=objc");
        println!("cargo:rerun-if-changed=src/apple.m");
    } else {
        let flags = Command::new("pkg-config")
            .args(["--cflags", "gstreamer-app-1.0", "gstreamer-video-1.0"])
            .output()
            .expect("pkg-config");
        assert!(flags.status.success(), "Install GStreamer app headers");
        cc.args(String::from_utf8(flags.stdout).unwrap().split_whitespace())
            .arg("src/linux.c");
        for l in [
            "gstvideo-1.0",
            "gstapp-1.0",
            "gstreamer-1.0",
            "gobject-2.0",
            "glib-2.0",
        ] {
            println!("cargo:rustc-link-lib={l}")
        }
        println!("cargo:rerun-if-changed=src/linux.c");
    }
    assert!(cc.status().unwrap().success());
    let lib = dir.join("libmortar_system.a");
    assert!(Command::new("ar")
        .arg("rcs")
        .arg(&lib)
        .arg(&obj)
        .status()
        .unwrap()
        .success());
    println!("cargo:rustc-link-search=native={}", dir.display());
    println!("cargo:rustc-link-lib=static=mortar_system");
}
