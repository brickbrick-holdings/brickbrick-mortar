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
    use std::sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    };
    use wgpu::{util::DeviceExt, *};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    #[derive(Clone)]
    pub struct SurfaceHandle {
        buffer: Arc<Buffer>,
        id: u64,
        len: usize,
        owner: u64,
    }
    struct Group {
        ids: [u64; 4],
        fast: bool,
        params: Buffer,
        bind: BindGroup,
    }
    struct Pool {
        surfaces: [Buffer; 2],
        cpu: Buffer,
        groups: Vec<Group>,
    }
    pub struct Compositor {
        owner: u64,
        pool: std::sync::Mutex<Option<Pool>>,
        device: Device,
        queue: Queue,
        pipeline: ComputePipeline,
        layer: ComputePipeline,
        normal: ComputePipeline,
        nv12: ComputePipeline,
        pub adapter: String,
    }
    impl Compositor {
        pub async fn new() -> Result<Self, String> {
            let adapter = Instance::new(InstanceDescriptor {
                backends: util::backend_bits_from_env().unwrap_or(Backends::all()),
                ..Default::default()
            })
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
                entry_point: "layers4",
                compilation_options: Default::default(),
            });
            let normal = device.create_compute_pipeline(&ComputePipelineDescriptor {
                label: None,
                layout: None,
                module: &module,
                entry_point: "normal4",
                compilation_options: Default::default(),
            });
            let conversion = device.create_shader_module(ShaderModuleDescriptor {
                label: Some("Mortar NV12"),
                source: ShaderSource::Wgsl(include_str!("nv12_out.wgsl").into()),
            });
            let nv12 = device.create_compute_pipeline(&ComputePipelineDescriptor {
                label: None,
                layout: None,
                module: &conversion,
                entry_point: "pack_nv12",
                compilation_options: Default::default(),
            });
            Ok(Self {
                nv12,
                normal,
                pool: Default::default(),
                owner: NEXT.fetch_add(1, Ordering::Relaxed),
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
        pub fn upload_surface(&self, data: &[u8]) -> Result<SurfaceHandle, String> {
            if data.is_empty() || data.len() > 128 << 20 {
                return Err("Unsupported surface size".into());
            }
            let buffer = self.device.create_buffer_init(&util::BufferInitDescriptor {
                label: Some("Mortar source"),
                contents: data,
                usage: BufferUsages::STORAGE | BufferUsages::COPY_DST,
            });
            Ok(SurfaceHandle {
                buffer: Arc::new(buffer),
                len: data.len(),
                id: NEXT.fetch_add(1, Ordering::Relaxed),
                owner: self.owner,
            })
        }
        pub fn update_surface(&self, s: &mut SurfaceHandle, data: &[u8]) -> Result<(), String> {
            if s.owner != self.owner {
                return Err("Foreign device".into());
            }
            if data.len() != s.len || data.len() % 4 != 0 || Arc::strong_count(&s.buffer) > 1 {
                *s = self.upload_surface(data)?;
            } else {
                self.queue.write_buffer(&s.buffer, 0, data)
            }
            Ok(())
        }
        pub fn layers(&self, bg: &[u8], inputs: &[(&[u8], &[f32])]) -> Result<Vec<u8>, String> {
            if inputs.is_empty() {
                return Ok(bg.to_vec());
            }
            if inputs.len() > 64 {
                return Err("Too many layers".into());
            }
            let uploads = inputs
                .iter()
                .map(|(data, _)| self.upload_surface(data))
                .collect::<Result<Vec<_>, _>>()?;
            let layers = uploads
                .iter()
                .zip(inputs)
                .map(|(h, (_, p))| (h, *p))
                .collect::<Vec<_>>();
            self.compose_surfaces(Some(bg), &layers)
        }
        pub fn compose_surfaces(
            &self,
            bg: Option<&[u8]>,
            inputs: &[(&SurfaceHandle, &[f32])],
        ) -> Result<Vec<u8>, String> {
            let mut out = vec![];
            self.layers_into(bg, inputs, &mut out)?;
            Ok(out)
        }
        /// None starts from opaque black. One readback even for multiple batches.
        pub fn layers_into(
            &self,
            bg: Option<&[u8]>,
            inputs: &[(&SurfaceHandle, &[f32])],
            out: &mut Vec<u8>,
        ) -> Result<(), String> {
            self.layers_mapped(bg, inputs, |pixels| {
                out.clear();
                out.extend_from_slice(pixels);
            })
        }

        /// The whole RGBA frame is CPU-readable until the callback returns.
        /// The callback holds the staging pool, so it must not re-enter this compositor.
        pub fn layers_mapped<T>(
            &self,
            bg: Option<&[u8]>,
            inputs: &[(&SurfaceHandle, &[f32])],
            consume: impl FnOnce(&[u8]) -> T,
        ) -> Result<T, String> {
            self.read_frame(bg, inputs, false, consume)
        }

        /// Emit packed, limited-range NV12 from the last batch on the device.
        /// Four columns and two rows form one aligned block in the output.
        pub fn layers_nv12(
            &self,
            bg: Option<&[u8]>,
            inputs: &[(&SurfaceHandle, &[f32])],
        ) -> Result<Vec<u8>, String> {
            self.read_frame(bg, inputs, true, <[u8]>::to_vec)
        }

        fn read_frame<T>(
            &self,
            bg: Option<&[u8]>,
            inputs: &[(&SurfaceHandle, &[f32])],
            nv12: bool,
            consume: impl FnOnce(&[u8]) -> T,
        ) -> Result<T, String> {
            if inputs.is_empty() || inputs.len() > 64 {
                return Err("Expected one to 64 layers".into());
            }
            let first = inputs[0].1;
            for &(src, p) in inputs {
                if src.owner != self.owner
                    || p.len() < 16
                    || p.len() > 1 << 20
                    || p[..4]
                        .iter()
                        .any(|v| !(1.0..=65536.).contains(v) || v.fract() != 0.)
                    || p[..2] != first[..2]
                    || !(0.0..=64.).contains(&p[9])
                    || p.len() < 16 + 3 * (p[9] as usize).pow(3)
                {
                    return Err("Unsupported layer".into());
                }
                let (w, h) = (p[2] as usize, p[3] as usize);
                if src.len != w * h * 4
                    && !(p[14] > 0. && (w | h) & 1 == 0 && src.len == w * h * 3 / 2)
                {
                    return Err("Inconsistent input dimensions".into());
                }
            }
            if nv12 && (first[0] as u32 % 4 != 0 || first[1] as u32 % 2 != 0) {
                return Err("NV12 packing requires 4 by 2 pixel blocks".into());
            }
            let bytes = first[0] as u64 * first[1] as u64 * 4;
            if bytes > 65535 * 1024 || bg.is_some_and(|b| b.len() as u64 != bytes) {
                return Err("Unsupported output dimensions".into());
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
                    groups: vec![],
                })
            }
            let pool = cache.as_mut().unwrap();
            if let Some(bg) = bg {
                self.queue.write_buffer(&pool.surfaces[0], 0, bg)
            }
            let mut encoder = d.create_command_encoder(&Default::default());
            pool.groups.truncate(inputs.len().div_ceil(4));
            for (i, batch) in inputs.chunks(4).enumerate() {
                let mut meta = vec![0f32; 16];
                meta[0] = batch.len() as f32;
                meta[1] = (i == 0 && bg.is_none()) as u8 as f32;
                meta[2] = 1.;
                let mut ids = [0; 4];
                for (j, &(h, p)) in batch.iter().enumerate() {
                    ids[j] = h.id;
                    meta[4 + j * 3] = meta.len() as f32;
                    meta[5 + j * 3] = p.len() as f32;
                    meta[6 + j * 3] = (h.len != p[2] as usize * p[3] as usize * 4) as u8 as f32;
                    if p[..2] != p[2..4]
                        || p[4..8] != [0.5, 0.5, 1., 0.]
                        || p[9..16].iter().any(|&x| x != 0.)
                        || p.len() > 28
                        || (p.len() >= 28
                            && (p[16] != 0. || p[17] != 0. || p[24..28] != [0., 0., 1., 1.]))
                    {
                        meta[2] = 0.
                    }
                    meta.extend_from_slice(p);
                }
                let fast = meta[2] != 0.;
                let pipeline = if fast { &self.normal } else { &self.layer };
                let size = meta.len() as u64 * 4;
                if pool
                    .groups
                    .get(i)
                    .is_none_or(|g| g.fast != fast || g.ids != ids || g.params.size() != size)
                {
                    let params = make(size, storage);
                    let input = |n: usize| batch.get(n).unwrap_or(&batch[0]).0.buffer.as_ref();
                    let bindings = [
                        &pool.surfaces[i % 2],
                        input(0),
                        &params,
                        &pool.surfaces[1 - i % 2],
                        input(1),
                        input(2),
                        input(3),
                    ];
                    let entries = std::array::from_fn::<_, 7, _>(|k| BindGroupEntry {
                        binding: k as u32,
                        resource: bindings[k].as_entire_binding(),
                    });
                    let bind = d.create_bind_group(&BindGroupDescriptor {
                        label: None,
                        layout: &pipeline.get_bind_group_layout(0),
                        entries: &entries,
                    });
                    let group = Group {
                        fast,
                        ids,
                        params,
                        bind,
                    };
                    if i < pool.groups.len() {
                        pool.groups[i] = group
                    } else {
                        pool.groups.push(group)
                    }
                }
                let group = &pool.groups[i];
                self.queue
                    .write_buffer(&group.params, 0, bytemuck::cast_slice(&meta));
                let mut pass = encoder.begin_compute_pass(&Default::default());
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, &group.bind, &[]);
                pass.dispatch_workgroups((bytes as u32 / 4).div_ceil(1024), 1, 1)
            }
            let last = pool.groups.len() % 2;
            let (source, size) = if nv12 {
                // The other ping-pong surface is free after the last composite.
                let buffers = [
                    &pool.surfaces[last],
                    &pool.surfaces[1 - last],
                    &pool.groups[0].params,
                ];
                let entries = std::array::from_fn::<_, 3, _>(|i| BindGroupEntry {
                    binding: i as u32,
                    resource: buffers[i].as_entire_binding(),
                });
                let bind = d.create_bind_group(&BindGroupDescriptor {
                    label: Some("Pack MP4 frame"),
                    layout: &self.nv12.get_bind_group_layout(0),
                    entries: &entries,
                });
                let mut pass = encoder.begin_compute_pass(&Default::default());
                pass.set_pipeline(&self.nv12);
                pass.set_bind_group(0, &bind, &[]);
                pass.dispatch_workgroups((bytes as u32 / 32).div_ceil(256), 1, 1);
                (1 - last, bytes * 3 / 8)
            } else {
                (last, bytes)
            };
            let cpu = &pool.cpu;
            encoder.copy_buffer_to_buffer(&pool.surfaces[source], 0, cpu, 0, size);
            self.queue.submit([encoder.finish()]);
            let (tx, rx) = std::sync::mpsc::channel();
            cpu.slice(..size).map_async(MapMode::Read, move |v| {
                let _ = tx.send(v);
            });
            d.poll(Maintain::Wait);
            rx.recv()
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            let result = consume(&cpu.slice(..size).get_mapped_range());
            cpu.unmap();
            Ok(result)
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
        let gradient = (0..=255u8)
            .flat_map(|x| [x, 255 - x, x.wrapping_mul(17), 255])
            .collect::<Vec<_>>();
        let mut resident = gpu.upload_surface(&gradient).unwrap();
        let mut params = p;
        params[0] = 256.;
        params[2] = 256.;
        params[8] = 1.;
        let mut readback = vec![];
        gpu.layers_into(None, &[(&resident, &params[..]); 4], &mut readback)
            .unwrap();
        assert!(gradient
            .iter()
            .zip(&readback)
            .all(|(x, y)| x.abs_diff(*y) <= 1));
        gpu.layers_mapped(None, &[(&resident, &params[..]); 4], |frame| {
            assert_eq!(frame, readback);
        })
        .unwrap();
        assert!(gpu.layers_nv12(None, &[(&resident, &params)]).is_err());
        let storage = readback.as_ptr();
        gpu.update_surface(&mut resident, &[9, 43, 77, 255].repeat(256))
            .unwrap();
        gpu.layers_into(None, &[(&resident, &params[..]); 4], &mut readback)
            .unwrap();
        assert_eq!(readback.as_ptr(), storage);
        assert_eq!(&readback[..4], &[9, 43, 77, 255]);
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
