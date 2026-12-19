//! Four separately resident images, one dispatch and one CPU readback.
#[cfg(feature = "gpu")]
fn main() -> Result<(), String> {
    let gpu = pollster::block_on(mortar_render::gpu::Compositor::new())?;
    println!("{}", gpu.adapter);
    for (w, h) in [(1920, 1080), (3840, 2160)] {
        let pixels = w * h;

        let src = [139, 73, 57, 255u8].repeat(pixels);
        let p = [
            w as f32, h as f32, w as f32, h as f32, 0.5, 0.5, 1., 0., 0.4, 0., 0., 0., 0., 0., 0.,
            0.,
        ];
        let images = (0..4)
            .map(|_| gpu.upload_surface(&src))
            .collect::<Result<Vec<_>, _>>()?;
        let layers = images.iter().map(|s| (s, &p[..])).collect::<Vec<_>>();
        let mut rgba = Vec::new();
        let mut samples = vec![];
        for i in 0..13 {
            let now = std::time::Instant::now();
            gpu.layers_mapped(None, &layers, |frame| {
                assert_eq!(frame.len(), pixels * 4);
                for offset in [0, pixels / 2, pixels - 1] {
                    let color = &frame[offset * 4..offset * 4 + 4];
                    assert!(color[0] > 100 && color[1] > 50 && color[2] > 35 && color[3] == 255);
                }
            })?;
            if i >= 3 {
                samples.push(now.elapsed().as_secs_f64() * 1000.)
            }
        }
        samples.sort_by(f64::total_cmp);
        println!(
            "{w}x{h} four layers, mapped RGBA, 10 warm frames, median {:.2} ms, max {:.2} ms",
            (samples[4] + samples[5]) / 2.,
            samples[9]
        );
        let mut nv = vec![128u8; pixels * 3 / 2];
        let mut video = gpu.upload_surface(&nv)?;
        let mut yuv = p;
        yuv[14] = 2.;
        yuv[8] = 1.;
        for luma in [16, 235] {
            nv[..pixels].fill(luma);
            gpu.update_surface(&mut video, &nv)?;
            gpu.layers_into(None, &[(&video, &yuv)], &mut rgba)?;
            assert!(rgba[0].abs_diff(if luma == 16 { 0 } else { 255 }) <= 1);
        }
        println!("NV12 black and white stream passed");
        if h == 2160 {
            assert!(
                (samples[4] + samples[5]) / 2. <= 12.,
                "4K frame budget exceeded"
            )
        }
    }
    Ok(())
}
#[cfg(not(feature = "gpu"))]
fn main() {
    eprintln!("Enable --features gpu to run the composite test.")
}
