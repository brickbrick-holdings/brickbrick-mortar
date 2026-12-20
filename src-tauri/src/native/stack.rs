//! Plan a frame before touching a decoder. Each parallel reader stays on its
//! creating thread for its entire lifetime, including COM teardown.
use super::*;
use mortar_engine::model::Asset;
use std::{
    collections::VecDeque,
    sync::mpsc::{sync_channel, Receiver, SyncSender},
};
#[derive(Default, Clone, serde::Serialize)]
pub(super) struct Metrics {
    pub(super) size: [u32; 2],
    pub(super) draws: HashMap<String, u64>,
    pub(super) decodes: HashMap<String, u64>,
    pub(super) parallel: u64,
    pub(super) proxies: u64,
    pub(super) culled: u64,
}
fn covers(c: &Clip, t: &Timing, a: &Asset, w: u32, h: u32) -> bool {
    if a.width == 0
        || a.height == 0
        || !t.effect.is_empty()
        || c.adjustment
        || c.caption
        || c.subject.is_some()
        || c.matte.is_some()
        || c.pen.is_some()
        || !c.effects.is_empty()
        || value(c, "opacity", t.frame, c.opacity) < 0.999
        || fade(c, t.frame) < 0.999
    {
        return false;
    }
    let [x, y, z, rotation] = pose(c, t.frame);
    let f = z * (w as f64 / a.width as f64).min(h as f64 / a.height as f64);
    let sy = value(c, "stretchY", t.frame, 1.).clamp(0.05, 8.);
    rotation == 0.
        && a.width as f64 * f >= (1. + 2. * (x - 0.5).abs()) * w as f64
        && a.height as f64 * f * sy >= (1. + 2. * (y - 0.5).abs()) * h as f64
}
pub(super) fn visible<'a>(
    st: &Studio,
    p: &'a Project,
    frame: i64,
    w: u32,
    h: u32,
    captions: bool,
    opaque: &mut HashMap<String, bool>,
) -> (Vec<(&'a Clip, Timing<'a>)>, usize) {
    let mut layers = Vec::new();
    for tr in p
        .tracks
        .iter()
        .filter(|tr| tr.kind == "visual" && !tr.muted)
    {
        let n = layers.len();
        layers.extend(
            tr.clips
                .iter()
                .filter(|c| !c.caption || captions)
                .filter_map(|c| timing(p, c, frame as f64).map(|t| (c, t))),
        );
        layers[n..].sort_by_key(|(c, _)| c.start);
    }
    let mut skip = 0;
    for (i, (c, t)) in layers.iter().enumerate().skip(1).rev() {
        let Some(a) = p.assets.iter().find(|a| Some(&a.id) == c.asset_id.as_ref()) else {
            continue;
        };
        if !covers(c, t, a, w, h) {
            continue;
        }
        if a.kind == "video"
            || (a.kind == "image"
                && *opaque.entry(a.id.clone()).or_insert_with(|| {
                    st.source(&a.id)
                        .ok()
                        .and_then(|p| image::open(p).ok())
                        .is_some_and(|im| {
                            !im.color().has_alpha() || im.to_rgba8().pixels().all(|p| p[3] == 255)
                        })
                }))
        {
            skip = i;
            break;
        }
    }
    layers.drain(..skip);
    (layers, skip)
}
pub(super) struct Picture {
    data: Vec<u8>,
    w: u32,
    h: u32,
    format: f32,
}
impl Picture {
    pub fn surface(&self) -> FrameSurface<'_> {
        FrameSurface {
            bytes: &self.data,
            width: self.w,
            height: self.h,
            format: self.format,
        }
    }
}
type Reply = Receiver<R<Picture>>;
type Request = (f64, SyncSender<R<Picture>>);
enum Slot {
    Local(Box<mortar_codecs::Reader>),
    Lane(SyncSender<Request>),
}
#[derive(Default)]
pub(super) struct Bank(VecDeque<(String, Slot)>);
impl Bank {
    fn take(&mut self, key: &str) -> Option<Slot> {
        let i = self.0.iter().position(|(k, _)| k == key)?;
        Some(self.0.remove(i)?.1)
    }
    fn put(&mut self, key: String, value: Slot) {
        if self.0.len() >= 16 {
            self.0.pop_front();
        }
        self.0.push_back((key, value));
    }
    pub fn local(
        &mut self,
        key: &str,
        path: &Path,
        rgb: bool,
        high: bool,
    ) -> R<&mut mortar_codecs::Reader> {
        let reader = match self.take(key) {
            Some(Slot::Local(r)) => r,
            _ => Box::new(if rgb {
                mortar_codecs::Reader::open(path)?
            } else if high {
                mortar_codecs::Reader::high_precision(path)?
            } else {
                mortar_codecs::Reader::surface(path)?
            }),
        };
        self.put(key.to_owned(), Slot::Local(reader));
        match &mut self.0.back_mut().unwrap().1 {
            Slot::Local(r) => Ok(r),
            _ => unreachable!(),
        }
    }
    fn request(&mut self, key: String, path: PathBuf, at: f64, high: bool) -> R<Reply> {
        let sender = match self.take(&key) {
            Some(Slot::Lane(tx)) => tx,
            _ => {
                let (tx, rx) = sync_channel::<Request>(1);
                std::thread::Builder::new()
                    .name("mortar-layer".into())
                    .spawn(move || {
                        let mut reader = None;
                        while let Ok((at, done)) = rx.recv() {
                            let result = (|| {
                                if reader.is_none() {
                                    reader = Some(if high {
                                        mortar_codecs::Reader::high_precision(&path)?
                                    } else {
                                        mortar_codecs::Reader::surface(&path)?
                                    })
                                }
                                let f = reader.as_mut().unwrap().frame_surface(at)?;
                                Ok(Picture {
                                    data: f.bytes.to_vec(),
                                    w: f.width,
                                    h: f.height,
                                    format: f.format,
                                })
                            })();
                            if result.is_err() {
                                reader = None
                            }
                            let _ = done.send(result);
                        }
                    })
                    .map_err(msg)?;
                tx
            }
        };
        let (done, result) = sync_channel(1);
        sender.send((at, done)).map_err(msg)?;
        self.put(key, Slot::Lane(sender));
        Ok(result)
    }
}
pub(super) struct Source {
    pub path: PathBuf,
    pub key: String,
    pub at: f64,
    pub interpolate: bool,
    #[cfg(windows)]
    pub quick: Option<scrub::Picture>,
    pending: Option<Reply>,
}
impl Source {
    pub fn receive(&mut self) -> R<Option<Picture>> {
        match self.pending.take() {
            Some(rx) => rx
                .recv_timeout(std::time::Duration::from_secs(12))
                .map_err(msg)?
                .map(Some),
            None => Ok(None),
        }
    }
}
impl Scene {
    pub(super) fn plan(
        &mut self,
        st: &Studio,
        p: &Project,
        active: &[(&Clip, Timing)],
        w: u32,
        h: u32,
        high: bool,
    ) -> R<HashMap<String, Source>> {
        let mut plans = HashMap::new();
        let mut decode = Vec::new();
        for (c, t) in active {
            let Some(id) = &c.asset_id else { continue };
            let a = p
                .assets
                .iter()
                .find(|a| a.id == *id)
                .ok_or("Missing clip source")?;
            let at = self.bus.source(c, t.frame, p.fps);
            let interpolate = matches!(c.interpolation.as_deref(), Some("blend" | "flow"))
                && (c.speed < 1. || c.curves.contains_key("speed"))
                && a.kind == "video";
            let reduced = c.subject.is_none()
                && self.preview
                && w.max(h) <= 960
                && a.kind == "video"
                && !interpolate;
            let scale = pose(c, t.frame)[2].max(0.001);
            let factor =
                scale * (w as f64 / a.width.max(1) as f64).min(h as f64 / a.height.max(1) as f64);
            let need_w = (factor * a.width as f64).ceil() as u32;
            let need_h =
                (factor * a.height as f64 * value(c, "stretchY", t.frame, 1.).clamp(0.05, 8.))
                    .ceil() as u32;
            let mode = if c.subject.is_none() && self.preview && !interpolate && a.kind == "video" {
                match p.proxy_mode.as_deref() {
                    Some(m @ ("quarter" | "half")) => Some(m),
                    _ if reduced && need_w <= a.width / 4 && need_h <= a.height / 4 => {
                        Some("quarter")
                    }
                    _ if reduced && need_w <= a.width / 2 && need_h <= a.height / 2 => Some("half"),
                    _ => None,
                }
            } else {
                None
            };
            let proxy = mode
                .map(|m| {
                    st.root
                        .join("assets")
                        .join(id)
                        .join(format!("scrub-v2-{m}-{}.mp4", p.fps))
                })
                .filter(|x| x.is_file());
            let has_proxy = proxy.is_some();
            #[cfg(windows)]
            let quick = if reduced && !has_proxy {
                scrub::read(id, at, need_w, need_h)
            } else {
                None
            };
            #[cfg(windows)]
            let indexed = quick.is_some();
            #[cfg(not(windows))]
            let indexed = false;
            let path = if let Some(v) = proxy {
                v
            } else {
                if let Some(v) = self.paths.get(id) {
                    v.clone()
                } else {
                    let v = st.source(id)?;
                    self.paths.insert(id.clone(), v.clone());
                    v
                }
            };
            let key = format!(
                "{}:{}:{}",
                c.id,
                if c.subject.is_some() {
                    "subject"
                } else if interpolate {
                    if high {
                        "flow10"
                    } else {
                        "flow"
                    }
                } else if high {
                    "p010"
                } else {
                    "surface"
                },
                path.display()
            );
            if self.preview {
                *self.metrics.draws.entry(c.id.clone()).or_default() += 1;
                if !indexed {
                    *self.metrics.decodes.entry(c.id.clone()).or_default() += 1
                }
                if has_proxy {
                    self.metrics.proxies += 1
                }
            }
            if c.subject.is_none() && !indexed && !interpolate && a.kind == "video" {
                decode.push(c.id.clone());
            }
            plans.insert(
                c.id.clone(),
                Source {
                    key,
                    path,
                    at,
                    interpolate,
                    pending: None,
                    #[cfg(windows)]
                    quick,
                },
            );
        }
        if decode.len() > 1 {
            if self.preview {
                self.metrics.parallel += 1
            }
            for id in decode {
                let r = plans.get_mut(&id).unwrap();
                r.pending =
                    Some(
                        self.readers
                            .request(r.key.clone(), r.path.clone(), r.at, high)?,
                    );
            }
        }
        Ok(plans)
    }
}
