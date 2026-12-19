//! Measure upload, four layer dispatches and CPU readback in a single frame.
#[cfg(feature = "gpu")]
fn main() -> Result<(), String> {
    let gpu = pollster::block_on(mortar_render::gpu::Compositor::new())?;
    println!("{}", gpu.adapter);
    for (w, h) in [(1920, 1080), (3840, 2160)] {
        let pixels = w * h;
        let bg = [0, 0, 0, 255u8].repeat(pixels);
        let src = [139, 73, 57, 255u8].repeat(pixels);
        let p = [
            w as f32, h as f32, w as f32, h as f32, 0.5, 0.5, 1., 0., 0.4, 0., 0., 0., 0., 0., 0.,
            0.,
        ];
        let layers = [(&src[..], &p[..]); 4];
        let mut samples = vec![];
        for i in 0..13 {
            let now = std::time::Instant::now();
            let rgba = gpu.layers(&bg, &layers)?;
            if i >= 3 {
                samples.push(now.elapsed().as_secs_f64() * 1000.)
            }
            assert!(rgba[0] > 100);
        }
        samples.sort_by(f64::total_cmp);
        println!(
            "{w}x{h} four layers, 10 warm frames, median {:.2} ms, max {:.2} ms",
            (samples[4] + samples[5]) / 2.,
            samples[9]
        );
    }
    Ok(())
}
#[cfg(not(feature = "gpu"))]
fn main() {
    eprintln!("Enable --features gpu to run the composite test.")
}
