fn main() {
    let mut files: Vec<_> = std::fs::read_dir("fonts")
        .unwrap()
        .flatten()
        .filter(|e| e.path().is_dir())
        .collect();
    files.sort_by_key(|e| e.file_name());
    let mut entries = String::from("&[");
    for entry in files {
        let dir = entry.path().canonicalize().unwrap();
        entries.push_str(&format!(
            "({:?},include_bytes!({:?}).as_slice(),include_bytes!({:?}).as_slice()),",
            entry.file_name().to_str().unwrap(),
            dir.join("font.ttf"),
            dir.join("OFL.txt")
        ));
    }
    entries.push(']');
    std::fs::write(
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("font_pack.rs"),
        entries,
    )
    .unwrap();
    println!("cargo:rerun-if-changed=fonts");
    // Tauri generates PE resources from the merged platform config.
    println!("cargo:rerun-if-changed=tauri.windows.conf.json");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
