pub mod reference;
/// Straight-alpha linear-light pixels. Convert to sRGB only at the display boundary.
pub type Pixel = [f32; 4];
#[derive(Clone, Copy)]
pub enum Blend {
    Normal,
    Multiply,
    Screen,
}
pub fn over(bg: Pixel, fg: Pixel, mode: Blend) -> Pixel {
    let a = fg[3] + bg[3] * (1. - fg[3]);
    let mut p = [0., 0., 0., a];
    if a > 0. {
        for i in 0..3 {
            let mix = match mode {
                Blend::Normal => fg[i],
                Blend::Multiply => fg[i] * bg[i],
                Blend::Screen => fg[i] + bg[i] - fg[i] * bg[i],
            };
            p[i] =
                (fg[3] * ((1. - bg[3]) * fg[i] + bg[3] * mix) + (1. - fg[3]) * bg[3] * bg[i]) / a;
        }
    }
    p
}
pub fn bezier([a, b, c, d]: [f64; 4], t: f64) -> (f64, f64) {
    let u = 1. - t;
    (
        u * u * u * a + 3. * u * u * t * b + 3. * u * t * t * c + t * t * t * d,
        3. * (u * u * (b - a) + 2. * u * t * (c - b) + t * t * (d - c)),
    )
}
#[cfg(feature = "gpu")]
pub mod gpu {
    use super::*;
    use wgpu::{util::DeviceExt, *};
    struct Pool {
        surfaces: [Buffer; 2],
        cpu: Buffer,
        layers: Vec<(Buffer, Buffer)>,
    }
    pub struct Compositor {
        pool: std::sync::Mutex<Option<Pool>>,
        device: Device,
        queue: Queue,
        pipeline: ComputePipeline,
        layer: ComputePipeline,
        pub adapter: String,
    }
    impl Compositor {
        pub async fn new() -> Result<Self, String> {
            let adapter = Instance::default()
                .request_adapter(&RequestAdapterOptions::default())
                .await
                .ok_or("No GPU adapter")?;
            let (device, queue) = adapter
                .request_device(&DeviceDescriptor::default(), None)
                .await
                .map_err(|e| e.to_string())?;
            let shader = device.create_shader_module(ShaderModuleDescriptor {
                label: None,
                source: ShaderSource::Wgsl(include_str!("blend.wgsl").into()),
            });
            let pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
                label: None,
                layout: None,
                module: &shader,
                entry_point: "compose",
                compilation_options: Default::default(),
            });
            let module = device.create_shader_module(ShaderModuleDescriptor {
                label: Some("Mortar preview"),
                source: ShaderSource::Wgsl(include_str!("layer.wgsl").into()),
            });
            let layer = device.create_compute_pipeline(&ComputePipelineDescriptor {
                label: None,
                layout: None,
                module: &module,
                entry_point: "layer",
                compilation_options: Default::default(),
            });
            Ok(Self {
                pool: Default::default(),
                layer,
                adapter: format!(
                    "{:?} {}",
                    adapter.get_info().backend,
                    adapter.get_info().name
                ),
                device,
                queue,
                pipeline,
            })
        }
        pub fn layer(&self, bg: &[u8], src: &[u8], params: &[f32]) -> Result<Vec<u8>, String> {
            self.layers(bg, &[(src, params)])
        }
        /// Alternate surfaces between dispatches. There is one submit and one readback.
        pub fn layers(&self, bg: &[u8], inputs: &[(&[u8], &[f32])]) -> Result<Vec<u8>, String> {
            if inputs.is_empty() {
                return Ok(bg.to_vec());
            }
            let bytes = bg.len() as u64;
            if bg.is_empty() || bytes > 65535 * 1024 || inputs.len() > 64 {
                return Err("Unsupported surface".into());
            }
            for &(src, p) in inputs {
                if p.len() < 16
                    || p[..4].iter().any(|v| !(1.0..=65536.).contains(v))
                    || bg.len() != p[0] as usize * p[1] as usize * 4
                    || src.len() != p[2] as usize * p[3] as usize * 4
                    || src.len() > 128 << 20
                    || p.len() > 1 << 20
                {
                    return Err("Unsupported layer surface".into());
                }
            }
            let d = &self.device;
            let mut cache = self.pool.lock().map_err(|_| "Compositor unavailable")?;
            let make = |size, usage| {
                d.create_buffer(&BufferDescriptor {
                    label: None,
                    size,
                    usage,
                    mapped_at_creation: false,
                })
            };
            let storage = BufferUsages::STORAGE | BufferUsages::COPY_DST;
            if cache.as_ref().is_none_or(|pool| pool.cpu.size() != bytes) {
                *cache = Some(Pool {
                    surfaces: std::array::from_fn(|_| {
                        make(bytes, storage | BufferUsages::COPY_SRC)
                    }),
                    cpu: make(bytes, BufferUsages::COPY_DST | BufferUsages::MAP_READ),
                    layers: vec![],
                });
            }
            let pool = cache.as_mut().unwrap();
            self.queue.write_buffer(&pool.surfaces[0], 0, bg);
            let mut encoder = d.create_command_encoder(&Default::default());
            pool.layers.truncate(inputs.len());
            for (i, &(image, params)) in inputs.iter().enumerate() {
                let size = image.len() as u64;
                let len = std::mem::size_of_val(params) as u64;
                if pool.layers.len() == i {
                    pool.layers.push((make(size, storage), make(len, storage)))
                }
                let (top, mode) = &mut pool.layers[i];
                if top.size() != size {
                    *top = make(size, storage)
                }
                if mode.size() != len {
                    *mode = make(len, storage)
                }
                self.queue.write_buffer(top, 0, image);
                self.queue
                    .write_buffer(mode, 0, bytemuck::cast_slice(params));
                let bindings = [
                    &pool.surfaces[i % 2],
                    &*top,
                    &*mode,
                    &pool.surfaces[1 - i % 2],
                ];
                let entries = std::array::from_fn::<_, 4, _>(|k| BindGroupEntry {
                    binding: k as u32,
                    resource: bindings[k].as_entire_binding(),
                });
                let group = d.create_bind_group(&BindGroupDescriptor {
                    label: None,
                    layout: &self.layer.get_bind_group_layout(0),
                    entries: &entries,
                });
                let mut pass = encoder.begin_compute_pass(&Default::default());
                pass.set_pipeline(&self.layer);
                pass.set_bind_group(0, &group, &[]);
                pass.dispatch_workgroups((bytes as u32 / 4).div_ceil(256), 1, 1)
            }
            let cpu = &pool.cpu;
            encoder.copy_buffer_to_buffer(&pool.surfaces[inputs.len() % 2], 0, cpu, 0, bytes);
            self.queue.submit([encoder.finish()]);
            let (tx, rx) = std::sync::mpsc::channel();
            cpu.slice(..).map_async(MapMode::Read, move |v| {
                let _ = tx.send(v);
            });
            d.poll(Maintain::Wait);
            rx.recv()
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;

            let rgba = cpu.slice(..).get_mapped_range().to_vec();
            cpu.unmap();
            Ok(rgba)
        }
        pub fn compose(
            &self,
            bg: &[Pixel],
            fg: &[Pixel],
            mode: Blend,
        ) -> Result<Vec<Pixel>, String> {
            if bg.len() != fg.len() || bg.is_empty() {
                return Err("Input dimensions differ or are empty".into());
            }
            let mut result = Vec::with_capacity(bg.len());
            for (bg, fg) in bg.chunks(1 << 20).zip(fg.chunks(1 << 20)) {
                let d = &self.device;
                let bytes = std::mem::size_of_val(bg) as u64;
                let upload = |data: &[u8]| {
                    d.create_buffer_init(&util::BufferInitDescriptor {
                        label: None,
                        contents: data,
                        usage: BufferUsages::STORAGE,
                    })
                };
                let bottom = upload(bytemuck::cast_slice(bg));
                let top = upload(bytemuck::cast_slice(fg));
                let mode = upload(&(mode as u32).to_le_bytes());
                let buffer = |usage| {
                    d.create_buffer(&BufferDescriptor {
                        label: None,
                        size: bytes,
                        usage,
                        mapped_at_creation: false,
                    })
                };
                let dst = buffer(BufferUsages::STORAGE | BufferUsages::COPY_SRC);
                let cpu = buffer(BufferUsages::COPY_DST | BufferUsages::MAP_READ);
                let group = d.create_bind_group(&BindGroupDescriptor {
                    label: None,
                    layout: &self.pipeline.get_bind_group_layout(0),
                    entries: &[&bottom, &top, &mode, &dst]
                        .iter()
                        .enumerate()
                        .map(|(i, b)| BindGroupEntry {
                            binding: i as u32,
                            resource: b.as_entire_binding(),
                        })
                        .collect::<Vec<_>>(),
                });
                let mut encoder = d.create_command_encoder(&Default::default());
                {
                    let mut pass = encoder.begin_compute_pass(&Default::default());
                    pass.set_pipeline(&self.pipeline);
                    pass.set_bind_group(0, &group, &[]);
                    pass.dispatch_workgroups((bg.len() as u32).div_ceil(64), 1, 1)
                }
                encoder.copy_buffer_to_buffer(&dst, 0, &cpu, 0, bytes);
                self.queue.submit([encoder.finish()]);
                let (tx, rx) = std::sync::mpsc::channel();
                cpu.slice(..).map_async(MapMode::Read, move |v| {
                    let _ = tx.send(v);
                });
                d.poll(Maintain::Wait);
                rx.recv()
                    .map_err(|e| e.to_string())?
                    .map_err(|e| e.to_string())?;
                result.extend_from_slice(bytemuck::cast_slice(&cpu.slice(..).get_mapped_range()));
                cpu.unmap();
            }
            Ok(result)
        }
    }
    #[test]
    fn parity() {
        let gpu = pollster::block_on(Compositor::new()).unwrap();
        let bg = [0, 0, 0, 255].repeat(177);
        let src = [255, 255, 255, 255].repeat(177);
        let p = [
            177., 1., 177., 1., 0.5, 0.5, 1., 0., 0.5, 0., 0., 0., 0., 0., 0., 0.,
        ];
        let result = gpu.layer(&bg, &src, &p).unwrap();
        assert!(result
            .chunks_exact(4)
            .all(|x| (x[0] as i32 - 188).abs() <= 1));
        println!("{}", gpu.adapter);
        let stack = gpu.layers(&bg, &[(&src[..], &p[..]); 4]).unwrap();
        let mut expected = bg.clone();
        for _ in 0..4 {
            expected = reference::layer(&expected, &src, &p).unwrap()
        }
        assert!(stack.iter().zip(expected).all(|(a, b)| a.abs_diff(b) <= 2));
        let bg = [25, 13, 201, 255].repeat(48 * 36);
        let fg = (0..32 * 18 * 4)
            .map(|x| ((x * 37 + 9) % 251) as u8)
            .collect::<Vec<_>>();
        for yuv in [0., 1., 2.] {
            for mask in 0..6 {
                let mut params = vec![
                    48.,
                    36.,
                    32.,
                    18.,
                    0.47,
                    0.53,
                    1.43,
                    0.21,
                    0.78,
                    2.,
                    mask as f32,
                    0.37,
                    0.04,
                    1.,
                    yuv,
                    0.,
                ];
                for k in 0..8 {
                    params.extend([
                        (k % 2) as f32 * 0.7,
                        (k / 2 % 2) as f32,
                        (k / 4) as f32 * 0.85,
                    ])
                }
                for blend in 0..12 {
                    params.truncate(40);
                    if blend > 0 || mask > 0 {
                        params.extend([
                            blend as f32,
                            (mask % 3) as f32,
                            (blend % 2) as f32,
                            0.27,
                            0.45,
                            0.55,
                            0.83,
                            0.62,
                            0.05,
                            0.03,
                            0.94,
                            0.85,
                        ]);
                    }
                    let expected = reference::layer(&bg, &fg, &params).unwrap();
                    let actual = gpu.layer(&bg, &fg, &params).unwrap();
                    assert!(
                        expected.iter().zip(actual).all(|(a, b)| a.abs_diff(b) <= 2),
                        "mode {blend} mask {mask} yuv {yuv}"
                    );
                }
            }
        }
        let a = vec![[0.3, 0.4, 0.5, 0.8]; 4097];
        let b = vec![[0.2, 0.7, 0.9, 0.4]; 4097];
        for mode in [Blend::Normal, Blend::Screen, Blend::Multiply] {
            let actual = gpu.compose(&a, &b, mode).unwrap();
            assert!(actual.iter().all(|p| p
                .iter()
                .zip(over(a[0], b[0], mode))
                .all(|(l, r)| (l - r).abs() < 0.00001)))
        }
    }
}
#[test]
fn linear() {
    assert_eq!(
        over([0., 0., 0., 1.], [1., 1., 1., 0.5], Blend::Normal),
        [0.5, 0.5, 0.5, 1.]
    );
    assert_eq!(bezier([0., 0., 1., 1.], 0.5), (0.5, 1.5))
}
