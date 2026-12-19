//! Measure packed-surface decode separately from composition and presentation.
use std::{env, path::PathBuf, time::Instant};
fn main() {
    let path = PathBuf::from(env::args_os().nth(1).expect("supply a 10 s 30 fps clip"));
    let mut reader = mortar_codecs::Reader::surface(&path).unwrap();
    for f in [
        0, 1, 2, 3, 4, 5, 127, 162, 139, 254, 221, 279, 1, 8, 126, 282, 119,
    ] {
        let start = Instant::now();
        let frame = reader.frame_surface(f as f64 / 30.).unwrap();
        println!(
            "{f} {:.2} ms {} bytes",
            start.elapsed().as_secs_f64() * 1000.,
            frame.bytes.len()
        );
    }
}
