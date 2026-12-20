pub mod subject;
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
        blur: Option<(BindGroup, u32, u32)>,
        params: Buffer,
        bind: BindGroup,
    }
    struct Pool {
        surfaces: [Buffer; 2],
        cpu: Option<Buffer>,
        groups: Vec<Group>,
        linear: Option<[TextureView; 2]>,
        dimensions: (u32, u32),
    }
    pub struct Compositor {
        owner: u64,
        pool: std::sync::Mutex<Option<Pool>>,
        device: Device,
        queue: Queue,
        pipeline: ComputePipeline,
        layer: ComputePipeline,
        blur: ComputePipeline,
        normal: ComputePipeline,
        nv12: ComputePipeline,
        p010: ComputePipeline,
        flow: ComputePipeline,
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
            // On unified memory, map the finished storage buffer directly.
            // Discrete devices keep their local buffers and a staging copy.
            let mut descriptor = DeviceDescriptor::default();
            if adapter.get_info().device_type == DeviceType::IntegratedGpu {
                descriptor.required_features =
                    adapter.features() & Features::MAPPABLE_PRIMARY_BUFFERS;
            }
            let (device, queue) = adapter
                .request_device(&descriptor, None)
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
                source: ShaderSource::Wgsl(
                    concat!(
                        include_str!("layer.wgsl"),
                        "\n",
                        include_str!("blur.wgsl"),
                        "\n",
                        include_str!("film.wgsl")
                    )
                    .into(),
                ),
            });
            let blur = device.create_compute_pipeline(&ComputePipelineDescriptor {
                label: Some("Horizontal Gaussian"),
                layout: None,
                module: &module,
                entry_point: "blurX",
                compilation_options: Default::default(),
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
            let flow = device.create_compute_pipeline(&ComputePipelineDescriptor {
                label: Some("Optical flow"),
                layout: None,
                module: &device.create_shader_module(ShaderModuleDescriptor {
                    label: Some("Flow"),
                    source: ShaderSource::Wgsl(include_str!("flow.wgsl").into()),
                }),
                entry_point: "warp",
                compilation_options: Default::default(),
            });
            let p010 = device.create_compute_pipeline(&ComputePipelineDescriptor {
                label: Some("P010 from linear composite"),
                layout: None,
                module: &device.create_shader_module(ShaderModuleDescriptor {
                    label: Some("P010"),
                    source: ShaderSource::Wgsl(include_str!("p010_out.wgsl").into()),
                }),
                entry_point: "pack10",
                compilation_options: Default::default(),
            });
            Ok(Self {
                flow,
                p010,
                nv12,
                blur,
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
            self.read_frame(bg, inputs, 0, consume)
        }

        /// Emit packed, limited-range NV12 from the last batch on the device.
        /// Four columns and two rows form one aligned block in the output.
        pub fn layers_nv12(
            &self,
            bg: Option<&[u8]>,
            inputs: &[(&SurfaceHandle, &[f32])],
        ) -> Result<Vec<u8>, String> {
            self.read_frame(bg, inputs, 1, <[u8]>::to_vec)
        }

        pub fn interpolate(
            &self,
            a: &[u8],
            b: &[u8],
            w: u32,
            h: u32,
            t: f32,
            flow: bool,
        ) -> Result<Vec<u8>, String> {
            if w == 0
                || h == 0
                || w.max(h) > 8192
                || ![4, 8]
                    .iter()
                    .any(|n| a.len() == w as usize * h as usize * n)
                || a.len() != b.len()
                || !(0.0..=1.).contains(&t)
                || a.len() > self.device.limits().max_storage_buffer_binding_size as usize
            {
                return Err("Invalid interpolation input".into());
            }
            let d = &self.device;
            let data = |contents: &[u8]| {
                d.create_buffer_init(&util::BufferInitDescriptor {
                    label: None,
                    contents,
                    usage: BufferUsages::STORAGE,
                })
            };
            let new = |usage| {
                d.create_buffer(&BufferDescriptor {
                    label: None,
                    size: a.len() as u64,
                    usage,
                    mapped_at_creation: false,
                })
            };
            let buffers = [
                data(a),
                data(b),
                new(BufferUsages::STORAGE | BufferUsages::COPY_SRC),
                data(bytemuck::cast_slice(&[
                    w,
                    h,
                    (t * 65536.).round() as u32,
                    flow as u32,
                    (a.len() == w as usize * h as usize * 8) as u32,
                ])),
            ];
            let cpu = new(BufferUsages::COPY_DST | BufferUsages::MAP_READ);
            let entries = std::array::from_fn::<_, 4, _>(|i| BindGroupEntry {
                binding: i as u32,
                resource: buffers[i].as_entire_binding(),
            });
            let bind = d.create_bind_group(&BindGroupDescriptor {
                label: None,
                layout: &self.flow.get_bind_group_layout(0),
                entries: &entries,
            });
            let mut cmd = d.create_command_encoder(&Default::default());
            {
                let mut pass = cmd.begin_compute_pass(&Default::default());
                pass.set_pipeline(&self.flow);
                pass.set_bind_group(0, &bind, &[]);
                pass.dispatch_workgroups(w.div_ceil(8), h.div_ceil(8), 1);
            }
            cmd.copy_buffer_to_buffer(&buffers[2], 0, &cpu, 0, a.len() as u64);
            self.queue.submit([cmd.finish()]);
            let (tx, rx) = std::sync::mpsc::channel();
            cpu.slice(..).map_async(MapMode::Read, move |v| {
                let _ = tx.send(v);
            });
            d.poll(Maintain::Wait);
            rx.recv()
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            let out = cpu.slice(..).get_mapped_range().to_vec();
            cpu.unmap();
            Ok(out)
        }
        /// Retain scene-linear half floats when a nested sequence, motion pass
        /// or adjustment needs to become another layer's input.
        pub fn layers_linear(
            &self,
            bg: Option<&[u8]>,
            inputs: &[(&SurfaceHandle, &[f32])],
        ) -> Result<Vec<u8>, String> {
            self.read_frame(bg, inputs, 5, <[u8]>::to_vec)
        }
        pub fn linear_source(
            &self,
            src: &[u8],
            w: u32,
            h: u32,
            format: f32,
        ) -> Result<Vec<u8>, String> {
            let handle = self.upload_surface(src)?;
            let p = [
                w as f32, h as f32, w as f32, h as f32, 0.5, 0.5, 1., 0., 1., 0., 0., 0., 0., 0.,
                format, 0.,
            ];
            self.layers_linear(None, &[(&handle, &p)])
        }
        pub fn layers_p010(
            &self,
            bg: Option<&[u8]>,
            inputs: &[(&SurfaceHandle, &[f32])],
            color: u8,
        ) -> Result<Vec<u8>, String> {
            if !matches!(color, 2..=4) {
                return Err("Unknown color profile".into());
            }
            self.read_frame(bg, inputs, color, <[u8]>::to_vec)
        }
        fn read_frame<T>(
            &self,
            bg: Option<&[u8]>,
            inputs: &[(&SurfaceHandle, &[f32])],
            packing: u8,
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
                let consistent = if p[14] == 7. {
                    src.len == 48
                } else if p[14] == 6. {
                    src.len == w * h * 8
                } else if p[14] >= 3. {
                    matches!(p[14], 3. | 4. | 5.) && (w | h) & 1 == 0 && src.len == w * h * 3
                } else {
                    src.len == w * h * 4
                        || p[14] > 0. && (w | h) & 1 == 0 && src.len == w * h * 3 / 2
                };
                if !consistent {
                    return Err("Inconsistent input dimensions".into());
                }
            }
            let nv12 = packing == 1;
            if matches!(packing, 2..=4) && (first[0] as u32 % 2 != 0 || first[1] as u32 % 2 != 0) {
                return Err("P010 requires even dimensions".into());
            }
            if nv12 && (first[0] as u32 % 4 != 0 || first[1] as u32 % 2 != 0) {
                return Err("NV12 packing requires 4 by 2 pixel blocks".into());
            }
            let bytes = first[0] as u64 * first[1] as u64 * 4;
            let wide = bg.is_some_and(|b| b.len() as u64 == bytes * 2);
            let capacity = if wide || packing == 5 {
                bytes * 2
            } else {
                bytes
            };
            if bytes > 65535 * 1024
                || capacity > self.device.limits().max_storage_buffer_binding_size as u64
                || (!wide && bg.is_some_and(|b| b.len() as u64 != bytes))
            {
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
            let dimensions = (first[0] as u32, first[1] as u32);
            let make_texture = |w: u32, h: u32| {
                d.create_texture(&TextureDescriptor {
                    label: Some("Linear 16-bit layer"),
                    size: Extent3d {
                        width: w,
                        height: h,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: TextureDimension::D2,
                    format: TextureFormat::Rgba16Float,
                    usage: TextureUsages::TEXTURE_BINDING | TextureUsages::STORAGE_BINDING,
                    view_formats: &[],
                })
                .create_view(&Default::default())
            };
            if dimensions.0.max(dimensions.1) > d.limits().max_texture_dimension_2d
                || inputs.iter().any(|(_, p)| {
                    p[15] > 0. && p[2].max(p[3]) > d.limits().max_texture_dimension_2d as f32
                })
            {
                return Err("Exceeds GPU surface limit".into());
            }
            if cache.as_ref().is_none_or(|pool| {
                pool.dimensions != dimensions || pool.surfaces[0].size() != capacity
            }) {
                let direct = d.features().contains(Features::MAPPABLE_PRIMARY_BUFFERS);
                let readback = if direct {
                    BufferUsages::MAP_READ
                } else {
                    BufferUsages::COPY_SRC
                };
                *cache = Some(Pool {
                    surfaces: std::array::from_fn(|_| make(capacity, storage | readback)),
                    cpu: (!direct)
                        .then(|| make(capacity, BufferUsages::COPY_DST | BufferUsages::MAP_READ)),
                    groups: vec![],
                    linear: None,
                    dimensions,
                })
            }
            let pool = cache.as_mut().unwrap();
            if let Some(bg) = bg {
                self.queue.write_buffer(&pool.surfaces[0], 0, bg)
            }
            let mut encoder = d.create_command_encoder(&Default::default());
            let batch_size = if inputs.iter().any(|(_, p)| p[15] > 0.) {
                1
            } else {
                4
            };
            let batches = inputs.len().div_ceil(batch_size);
            pool.groups.truncate(batches);
            for (i, batch) in inputs.chunks(batch_size).enumerate() {
                let mut meta = vec![0f32; 16];
                meta[0] = batch.len() as f32;
                meta[1] = if i > 0 {
                    2.
                } else if wide {
                    3.
                } else {
                    bg.is_none() as u8 as f32
                };
                meta[2] = (batches == 1 && !wide) as u8 as f32;
                meta[3] = (i + 1 == batches) as u8 as f32;
                let needs_blur = batch[0].1[15] > 0.;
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
                if packing >= 2 {
                    meta[2] = packing as f32;
                    meta[3] = if packing == 5 && i + 1 == batches {
                        2.
                    } else {
                        0.
                    };
                }
                let fast = packing < 2 && meta[2] != 0.;
                let pipeline = if fast { &self.normal } else { &self.layer };
                let size = meta.len() as u64 * 4;
                if pool.groups.get(i).is_none_or(|g| {
                    g.fast != fast
                        || g.ids != ids
                        || g.params.size() != size
                        || g.blur.is_some() != needs_blur
                }) {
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
                    let mut entries = std::array::from_fn::<_, 7, _>(|k| BindGroupEntry {
                        binding: k as u32,
                        resource: bindings[k].as_entire_binding(),
                    })
                    .to_vec();
                    let mut blur = None;
                    let temp;
                    if !fast {
                        let linear = pool.linear.get_or_insert_with(|| {
                            std::array::from_fn(|_| make_texture(dimensions.0, dimensions.1))
                        });
                        let (sw, sh) = if needs_blur {
                            (batch[0].1[2] as u32, batch[0].1[3] as u32)
                        } else {
                            (1, 1)
                        };
                        temp = make_texture(sw, sh);
                        if needs_blur {
                            let mut bind = entries
                                .iter()
                                .filter(|e| matches!(e.binding, 1 | 2 | 4 | 5 | 6))
                                .cloned()
                                .collect::<Vec<_>>();
                            bind.push(BindGroupEntry {
                                binding: 10,
                                resource: BindingResource::TextureView(&temp),
                            });
                            blur = Some((
                                d.create_bind_group(&BindGroupDescriptor {
                                    label: Some("Gaussian source"),
                                    layout: &self.blur.get_bind_group_layout(0),
                                    entries: &bind,
                                }),
                                sw,
                                sh,
                            ));
                        }
                        for (binding, view) in
                            [(7, &linear[i % 2]), (8, &linear[1 - i % 2]), (9, &temp)]
                        {
                            entries.push(BindGroupEntry {
                                binding,
                                resource: BindingResource::TextureView(view),
                            });
                        }
                    }
                    let bind = d.create_bind_group(&BindGroupDescriptor {
                        label: None,
                        layout: &pipeline.get_bind_group_layout(0),
                        entries: &entries,
                    });
                    let group = Group {
                        fast,
                        blur,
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
                if let Some((bind, w, h)) = &group.blur {
                    let mut pass = encoder.begin_compute_pass(&Default::default());
                    pass.set_pipeline(&self.blur);
                    pass.set_bind_group(0, bind, &[]);
                    pass.dispatch_workgroups(w.div_ceil(16), h.div_ceil(16), 1);
                }
                let mut pass = encoder.begin_compute_pass(&Default::default());
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, &group.bind, &[]);
                pass.dispatch_workgroups((bytes as u32 / 4).div_ceil(1024), 1, 1)
            }
            let last = pool.groups.len() % 2;
            let (source, size) = if packing == 5 {
                (last, bytes * 2)
            } else if packing >= 2 {
                let bind = d.create_bind_group(&BindGroupDescriptor {
                    label: Some("P010 output"),
                    layout: &self.p010.get_bind_group_layout(0),
                    entries: &[
                        BindGroupEntry {
                            binding: 0,
                            resource: BindingResource::TextureView(
                                &pool.linear.as_ref().unwrap()[last],
                            ),
                        },
                        BindGroupEntry {
                            binding: 1,
                            resource: pool.surfaces[last].as_entire_binding(),
                        },
                        BindGroupEntry {
                            binding: 2,
                            resource: pool.groups[0].params.as_entire_binding(),
                        },
                    ],
                });
                let mut pass = encoder.begin_compute_pass(&Default::default());
                pass.set_pipeline(&self.p010);
                pass.set_bind_group(0, &bind, &[]);
                pass.dispatch_workgroups(dimensions.0.div_ceil(16), dimensions.1.div_ceil(16), 1);
                (last, bytes * 3 / 4)
            } else if nv12 {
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
            let cpu = if let Some(staging) = &pool.cpu {
                encoder.copy_buffer_to_buffer(&pool.surfaces[source], 0, staging, 0, size);
                staging
            } else {
                &pool.surfaces[source]
            };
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
    fn motion_translation_parity() {
        let gpu = pollster::block_on(Compositor::new()).unwrap();
        let image = |shift: i32| {
            (0..32 * 16)
                .flat_map(|i| {
                    let x = (i % 32 - shift).max(0);
                    let v = (x * 7 + i / 32) as u8;
                    [v, v, v, 255]
                })
                .collect::<Vec<_>>()
        };
        let (a, b) = (image(0), image(4));
        for t in [0.25, 0.5, 0.75] {
            for flow in [false, true] {
                let x = crate::flow::interpolate(&a, &b, 32, 16, t, flow).unwrap();
                let y = gpu.interpolate(&a, &b, 32, 16, t, flow).unwrap();
                assert!(x.iter().zip(&y).all(|(u, v)| u.abs_diff(*v) <= 1));
                // A tracked point translates exactly. A stationary dissolve mixes
                // sRGB 112 and 84 in linear light before the final transfer.
                let expected = if flow {
                    ((16. - 4. * t) * 7.) as u8
                } else {
                    [106, 99, 92][(4. * t) as usize - 1]
                };
                assert_eq!(x[16 * 4], expected);
            }
        }
    }
    #[test]
    fn p010_ramp_preserves_ten_bit_luma() {
        let gpu = pollster::block_on(Compositor::new()).unwrap();
        let width = 878;
        let levels = (64u16..=940).chain([940]).collect::<Vec<_>>();
        let src = levels
            .iter()
            .copied()
            .cycle()
            .take(width * 2)
            .chain(std::iter::repeat_n(512, width))
            .flat_map(|v| (v << 6).to_le_bytes())
            .collect::<Vec<u8>>();
        let img = gpu.upload_surface(&src).unwrap();
        for (fmt, mode) in [(3., 4), (4., 2)] {
            let p = [
                width as f32,
                2.,
                width as f32,
                2.,
                0.5,
                0.5,
                1.,
                0.,
                1.,
                0.,
                0.,
                0.,
                0.,
                0.,
                fmt,
                0.,
                0.,
                0.,
                0.,
                0.,
                0.5,
                0.5,
                1.,
                1.,
                0.,
                0.,
                1.,
                1.,
            ];
            let out = gpu.layers_p010(None, &[(&img, &p)], mode).unwrap();
            let values = out
                .chunks_exact(2)
                .take(width)
                .map(|v| u16::from_le_bytes([v[0], v[1]]) >> 6)
                .collect::<Vec<_>>();
            let unique = values
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len();
            let difference = values
                .iter()
                .zip(&levels)
                .map(|(x, y)| x.abs_diff(*y))
                .max()
                .unwrap();
            println!("P010 {fmt}, {unique} distinct codes, max error {difference}");
            assert!(unique >= 850 && difference <= 1);
        }
    }
    #[test]
    fn half_float_adjustment_flow_blur_halation_grade() {
        let gpu = pollster::block_on(Compositor::new()).unwrap();
        let width = 878usize;
        let source = (64u16..=940)
            .chain([940])
            .cycle()
            .take(width * 2)
            .chain(std::iter::repeat_n(512, width))
            .flat_map(|n| (n << 6).to_le_bytes())
            .collect::<Vec<_>>();
        let base = gpu.linear_source(&source, width as u32, 2, 3.).unwrap();
        assert_eq!(base.len(), width * 16);
        let mid = gpu
            .interpolate(&base, &base, width as u32, 2, 0.5, true)
            .unwrap();
        let input = gpu.upload_surface(&mid).unwrap();
        let mut p = vec![
            878., 2., 878., 2., 0.5, 0.5, 1., 0., 0.8, 0., 0., 0., 0., 0., 6., 1., 0., 0., 0., 0.,
            0.5, 0.5, 1., 1., 0., 0., 1., 1., 1., 0.012, 0.96, 1., 0.,
        ];
        p.resize(97, 0.);
        p.extend([17., 4., 10., 0.10, 2., 0., 0., 0., 0., 0., 0.]);
        let effect = gpu.layers_linear(Some(&base), &[(&input, &p)]).unwrap();
        let nested = gpu.upload_surface(&effect).unwrap();
        p[8] = 1.;
        p[15] = 0.;
        let out = gpu.layers_p010(None, &[(&nested, &p[..28])], 4).unwrap();
        let codes = out
            .chunks_exact(2)
            .take(width)
            .map(|x| u16::from_le_bytes([x[0], x[1]]) >> 6)
            .collect::<Vec<_>>();
        let levels = codes
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len();
        println!("Adjusted 10-bit ramp {levels} levels");
        assert!(levels > 730);
        assert!(codes.windows(2).all(|p| p[0] <= p[1] + 1));
    }
    #[test]
    fn p010_linear_pq_and_p3() {
        let gpu = pollster::block_on(Compositor::new()).unwrap();
        let img = gpu.upload_surface(&[255, 255, 255, 255].repeat(8)).unwrap();
        let p = [
            4., 2., 4., 2., 0.5, 0.5, 1., 0., 1., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0.5,
            0.5, 1., 1., 0., 0., 1., 1.,
        ];
        for (mode, expected) in [(2, 573i32), (3, 940), (4, 940)] {
            let out = gpu.layers_p010(None, &[(&img, &p)], mode).unwrap();
            assert_eq!(out.len(), 24);
            for (i, b) in out.chunks_exact(2).enumerate() {
                let x = u16::from_le_bytes([b[0], b[1]]);
                assert_eq!(x & 63, 0);
                assert!(
                    ((x >> 6) as i32 - if i < 8 { expected } else { 512 }).abs() < 3,
                    "{mode} {i} {}",
                    x >> 6
                )
            }
        }
    }
    #[test]
    fn spline_gradient_and_animated_mask() {
        let gpu = pollster::block_on(Compositor::new()).unwrap();
        let bg = [0, 0, 0, 255].repeat(256);
        let ramp = (0..=255u8).flat_map(|v| [v, v, v, 255]).collect::<Vec<_>>();
        let mut p = vec![
            256., 1., 256., 1., 0.5, 0.5, 1., 0., 1., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0.,
            0.5, 0.5, 1., 1., 0., 0., 1., 1., 1., 0., 1., 1., 0.,
        ];
        p.resize(97, 0.);
        p[48..55].copy_from_slice(&[0., 0.01, 0.025, 0.04, 0.025, 0.01, 0.]);
        let pixels = gpu.layer(&bg, &ramp, &p).unwrap();
        let expected = reference::layer(&bg, &ramp, &p).unwrap();
        assert!(pixels.iter().zip(expected).all(|(a, b)| a.abs_diff(b) <= 1));
        let curve = pixels.chunks_exact(4).map(|x| x[0]).collect::<Vec<_>>();
        assert!(curve[128] > 135 && curve.windows(2).all(|w| w[1] >= w[0] && w[1] - w[0] <= 2));
        assert!(curve.iter().collect::<std::collections::HashSet<_>>().len() > 230);
        let rgb = (0..=255u8)
            .flat_map(|x| [x, 90, 40, 255])
            .collect::<Vec<_>>();
        p[42..48].copy_from_slice(&[1., 0.08, 0.32, 0.2, 0.1, 0.8]);
        p[76..83].fill(0.125);
        let expected = reference::layer(&bg, &rgb, &p).unwrap();
        let pixels = gpu.layer(&bg, &rgb, &p).unwrap();
        assert!(pixels.iter().zip(expected).all(|(a, b)| a.abs_diff(b) <= 2));
        assert_ne!(pixels, rgb);
        p[17] = 1.;
        p[22] = 0.35;
        let white = [255, 255, 255, 255].repeat(256);
        for i in 0..=4 {
            let t = i as f32 / 4.;
            p[19] = 0.05 + t * 0.65;
            p[20] = 0.25 + 0.5 * t;
            let pixels = gpu.layer(&bg, &white, &p).unwrap();
            let cpu = reference::layer(&bg, &white, &p).unwrap();
            assert!(pixels.iter().zip(cpu).all(|(a, b)| a.abs_diff(b) <= 2));
            assert_eq!(pixels[(64 + i * 32) * 4], 255);
            assert_eq!(pixels[0], 0);
            assert!(
                pixels
                    .chunks_exact(4)
                    .filter(|v| v[0] > 0 && v[0] < 255)
                    .count()
                    >= 3
            );
        }
    }
    #[test]
    fn effect_rack_parity() {
        let gpu = pollster::block_on(Compositor::new()).unwrap();
        let bg = [32, 50, 98, 255].repeat(256);
        let src = (0..256)
            .flat_map(|i| {
                [
                    i as u8,
                    255 - i as u8,
                    (i % 17 * 14) as u8,
                    if i % 5 == 0 { 0 } else { 255 },
                ]
            })
            .collect::<Vec<_>>();
        for kind in 1..=12 {
            let mut p = vec![
                16., 16., 16., 16., 0.5, 0.5, 1., 0., 1., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0.,
                0., 0.5, 0.5, 1., 1., 0., 0., 1., 1., 1.,
            ];
            p.resize(97, 0.);
            p.extend([
                13.,
                3.,
                kind as f32,
                0.37,
                3.25,
                0.,
                1.,
                0.,
                0.17,
                0.6,
                0.02,
            ]);
            if kind == 12 {
                p[102..105].copy_from_slice(&[0.4, 0.6, 0.3]);
            }
            if kind == 11 {
                p.truncate(99);
                for edge in [
                    [0.1, 0.1, 0.8, 0.2, 0.],
                    [0.8, 0.2, 0.4, 0.9, 0.],
                    [0.4, 0.9, 0.1, 0.1, 1.],
                ] {
                    p.extend([
                        11., edge[0], edge[1], edge[2], edge[3], 0.02, -0.01, 1., edge[4],
                    ]);
                }
            }
            let cpu = reference::layer(&bg, &src, &p).unwrap();
            let actual = gpu.layer(&bg, &src, &p).unwrap();
            let error = cpu
                .iter()
                .zip(&actual)
                .map(|(a, b)| a.abs_diff(*b))
                .max()
                .unwrap();
            assert!(
                error <= 3,
                "effect {kind} maximum channel difference {error}"
            );
        }
    }
    #[test]
    fn vector_parity() {
        let gpu = pollster::block_on(Compositor::new()).unwrap();
        let bg = [20, 23, 34, 255].repeat(160 * 90);
        let p = [
            160., 90., 160., 90., 0.5, 0.5, 1., 0., 1., 0., 0., 0., 0., 0., 7., 0.,
        ];
        for kind in 0..6 {
            let src: Vec<_> = [kind as f32, 54., 22., 9., 2., 0.6, 1., 0.25, 0., 0., 1., 0.]
                .into_iter()
                .flat_map(f32::to_le_bytes)
                .collect();
            let out = gpu.layer(&bg, &src, &p).unwrap();
            let cpu = crate::reference::layer(&bg, &src, &p).unwrap();
            let worst = out
                .iter()
                .zip(&cpu)
                .map(|(a, b)| a.abs_diff(*b))
                .max()
                .unwrap();
            assert!(worst <= 3, "shape {kind} error {worst}");
            assert_ne!(out, bg);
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
        let mut blurred = params.to_vec();
        blurred[15] = 2.;
        let pix = (0..256 * 4)
            .map(|i| ((i * 37) % 256) as u8)
            .collect::<Vec<_>>();
        let base = [17, 23, 101, 255].repeat(256);
        let before = reference::layer(&base, &pix, &blurred).unwrap();
        let result = gpu.layer(&base, &pix, &blurred).unwrap();
        assert!(result.iter().zip(&before).all(|(x, y)| x.abs_diff(*y) <= 2));
        let mut stacked = params.to_vec();
        stacked[8] = 0.13;
        let out = gpu.layers(&base, &[(&pix[..], &stacked[..]); 7]).unwrap();
        let mut reference = base.clone();
        for _ in 0..7 {
            reference = reference::layer(&reference, &pix, &stacked).unwrap()
        }
        assert!(out.iter().zip(&reference).all(|(x, y)| x.abs_diff(*y) <= 4));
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

pub mod flow;
