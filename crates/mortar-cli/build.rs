fn main() {
    #[cfg(windows)]
    tauri_winres::WindowsResource::new()
        .set("CompanyName", "BrickBrick LLC")
        .set("ProductName", "Mortar CLI by BrickBrick LLC")
        .set("FileDescription", "Mortar command line tools by BrickBrick LLC")
        .set("LegalCopyright", "Copyright 2026 BrickBrick LLC")
        .compile()
        .expect("embed CLI version information");
}
