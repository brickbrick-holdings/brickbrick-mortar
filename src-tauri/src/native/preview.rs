use super::*;
pub mod idle;
use std::{collections::VecDeque, sync::Mutex};
use tauri::{ipc::Response, Manager};

#[derive(Copy, Clone, Eq, PartialEq)]
struct View {
    w: u32,
    h: u32,
    nv: bool,
}
#[derive(Default)]
struct Timeline {
    idle: idle::Index,
    revision: String,
    view: Option<View>,
    edits: Option<Arc<Project>>,
    raw: Option<Arc<Project>>,
    ring: VecDeque<(i64, bool, Arc<Vec<u8>>)>,
    requests: [u64; 2],
}
static ACTIVE: OnceLock<Mutex<Timeline>> = OnceLock::new();
fn lock() -> std::sync::MutexGuard<'static, Timeline> {
    ACTIVE
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}
impl Timeline {
    fn hit(&mut self, f: i64, raw: bool) -> Option<Arc<Vec<u8>>> {
        let i = self.ring.iter().position(|v| (v.0, v.1) == (f, raw))?;
        let entry = self.ring.remove(i)?;
        let result = entry.2.clone();
        self.ring.push_back(entry);
        Some(result)
    }
}
fn bypass(tracks: &mut [mortar_engine::model::Track]) {
    for c in tracks.iter_mut().flat_map(|t| &mut t.clips) {
        c.exposure = 0.;
        c.saturation = 1.;
        c.temperature = 0.;
        c.contrast = 1.;
        c.look.clear();
        c.wheels = None;
        c.color_curves = None;
        c.curves.retain(|k, _| {
            !matches!(
                k.as_str(),
                "exposure"
                    | "contrast"
                    | "temperature"
                    | "saturation"
                    | "intensity"
                    | "liftY"
                    | "gainY"
                    | "gammaY"
            )
        });
        if let Some(group) = &mut c.compound {
            bypass(&mut group.tracks)
        }
    }
}
#[tauri::command]
pub async fn sync_preview_project(app: AppHandle, revision: String, project: Project) -> R<()> {
    if revision.is_empty() || revision.len() > 96 {
        return Err("Invalid revision".into());
    }
    idle::cancel_idle();
    project.validate()?;
    // Warming the decoder at frame zero after every pointer movement
    // displaces the playhead and can saturate the render queue. Only warm
    // when the project or source set actually changes.
    let warm_sources = lock().edits.as_ref().is_none_or(|old| {
        old.project_id != project.project_id
            || !old
                .assets
                .iter()
                .map(|a| &a.id)
                .eq(project.assets.iter().map(|a| &a.id))
    });
    if warm_sources {
        let warm = app.clone();
        let initial = Arc::new(project.clone());
        preview_queue()?
            .try_send(Box::new(move |scene| {
                scene.metrics = Default::default();
                scene.paths.clear();
                scene.opaque.clear();
                #[cfg(windows)]
                {
                    let st = warm.state::<Studio>();
                    let (w, h) = super::dimensions(&initial, 0).unwrap_or((1920, 1080));
                    let (active, _) =
                        super::stack::visible(&st, &initial, 0, w, h, true, &mut scene.opaque);
                    let visual: Vec<_> = active
                        .iter()
                        .filter_map(|(c, _)| {
                            initial
                                .assets
                                .iter()
                                .find(|a| Some(&a.id) == c.asset_id.as_ref() && a.kind == "video")
                                .map(|a| (*c, a))
                        })
                        .collect();
                    for (c, a) in visual.iter().take(2) {
                        if let Ok(path) = st.source(&a.id) {
                            super::scrub::schedule(a, path.clone(), c.source_in);
                            if visual.len() == 1 {
                                let key = format!("{}:surface:{}", c.id, path.display());
                                if let Ok(r) = scene.readers.local(&key, &path, false, false) {
                                    *scene.metrics.decodes.entry(c.id.clone()).or_default() += 1;
                                    if let Ok(pic) = r.frame_surface(c.source_in) {
                                        if let Ok(handle) =
                                            gpu().and_then(|g| g.upload_surface(pic.bytes))
                                        {
                                            scene.resident.insert(
                                                c.id.clone(),
                                                (
                                                    format!(
                                                        "asset:{key}:{}",
                                                        c.source_in.to_bits()
                                                    ),
                                                    handle,
                                                    pic.bytes.len(),
                                                ),
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                #[cfg(not(windows))]
                let _ = (warm, initial);
            }))
            .map_err(|_| "Preview queue busy".to_string())?;
    }
    *lock() = Timeline {
        revision,
        edits: Some(Arc::new(project)),
        ..Default::default()
    };
    Ok(())
}
#[tauri::command]
pub async fn preview_metrics() -> R<serde_json::Value> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    preview_queue()?
        .try_send(Box::new(move |scene| {
            let _ = tx.send(serde_json::to_value(&scene.metrics).map_err(msg));
        }))
        .map_err(|_| "Preview queue busy".to_string())?;
    rx.await.map_err(msg)?
}
async fn render(
    app: AppHandle,
    revision: String,
    frame: i64,
    view: View,
    raw: bool,
    shuttle: i64,
) -> R<Arc<Vec<u8>>> {
    if view.w == 0
        || view.h == 0
        || view.w.max(view.h) > 1920
        || frame < 0
        || frame > 648000
        || (view.nv && (view.w % 4 != 0 || view.h % 2 != 0))
        || !(-8..=8).contains(&shuttle)
    {
        return Err("Invalid preview request".into());
    }
    idle::cancel_idle();
    let lane = raw as usize;
    let (project, ticket, hit, changed) = {
        let mut active = lock();
        if active.revision != revision || active.edits.is_none() {
            return Err("Preview changed".into());
        }
        let changed = active.view != Some(view);
        if changed {
            active.idle = Default::default();
            active.ring.clear();
            active.view = Some(view);
        }
        if raw && active.raw.is_none() {
            let mut project = active.edits.as_deref().unwrap().clone();
            bypass(&mut project.tracks);
            active.raw = Some(Arc::new(project))
        }
        let project = if raw { &active.raw } else { &active.edits }
            .as_ref()
            .unwrap()
            .clone();
        active.requests[lane] = active.requests[lane].wrapping_add(1);
        (
            project,
            active.requests[lane],
            active.hit(frame, raw),
            changed,
        )
    };
    let (tx, rx) = tokio::sync::oneshot::channel::<R<Arc<Vec<u8>>>>();
    if changed && view.w.max(view.h) <= 960 {
        let st = app.state::<Studio>();
        let (visible, _) = super::stack::visible(
            &st,
            &project,
            frame,
            view.w,
            view.h,
            true,
            &mut HashMap::new(),
        );
        let mut seen = std::collections::HashSet::new();
        for (c, t) in visible {
            let Some(a) = project
                .assets
                .iter()
                .find(|a| Some(&a.id) == c.asset_id.as_ref() && a.kind == "video")
            else {
                continue;
            };
            let z = pose(c, t.frame)[2];
            let s = z
                * (view.w as f64 / a.width.max(1) as f64)
                    .min(view.h as f64 / a.height.max(1) as f64);
            let mode = if s <= 0.25 {
                "quarter"
            } else if s <= 0.5 {
                "half"
            } else {
                continue;
            };
            let id = a.id.clone();
            if !seen.insert((id.clone(), mode)) {
                continue;
            }
            // Do not compete with playback to transcode a source that already
            // fits in the in-memory NV12 index. Long or partial indexes still
            // benefit from a durable on-disk proxy.
            #[cfg(windows)]
            let span = (
                c.source_in,
                c.source_in + c.duration as f64 * c.speed / project.fps,
                (s * a.width as f64).ceil() as u32,
                (s * a.height as f64 * value(c, "stretchY", t.frame, 1.).clamp(0.05, 8.)).ceil()
                    as u32,
            );
            let app = app.clone();
            let rev = revision.clone();
            let fps = project.fps;
            tauri::async_runtime::spawn(async move {
                // Avoid starting a transcode for a transient quality change.
                tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                {
                    let a = lock();
                    if a.revision != rev || a.view != Some(view) {
                        return;
                    }
                }
                #[cfg(windows)]
                if super::scrub::covers(&id, span) {
                    return;
                }
                let _ = crate::build_proxy(app.state::<Studio>(), id, mode.into(), fps).await;
            });
        }
    }
    let cached = hit.is_some();
    let job = move |scene: &mut Scene| {
        let st = app.state::<Studio>();
        let mut reply = Some(tx);
        scene.preview = true;
        for i in if cached { 1 } else { 0 }..=if shuttle == 0 {
            0
        } else if shuttle.abs() == 1 {
            4
        } else {
            2
        } {
            let f = frame + i * shuttle;
            if !(0..=648000).contains(&f) {
                break;
            }
            {
                let mut a = lock();
                if a.revision != revision
                    || a.view != Some(view)
                    || (i > 0 && a.requests[lane] != ticket)
                {
                    break;
                }
                if let Some(bytes) = a.hit(f, raw) {
                    if i == 0 {
                        let _ = reply.take().unwrap().send(Ok(bytes));
                    }
                    continue;
                }
            }
            let result =
                if let Some(data) = (!raw).then(|| idle::lookup(&revision, f, view)).flatten() {
                    Ok(data)
                } else {
                    scene
                        .render(
                            &st,
                            &project,
                            f,
                            view.w,
                            view.h,
                            true,
                            if view.nv { Output::Nv12 } else { Output::Rgba },
                        )
                        .map(Arc::new)
                };
            if let Ok(pixels) = &result {
                let mut a = lock();
                if a.revision != revision || a.view != Some(view) {
                    break;
                }
                if a.ring.len() >= if view.w <= 960 { 32 } else { 12 } {
                    a.ring.pop_front();
                }
                a.ring.push_back((f, raw, pixels.clone()));
            }
            if i == 0 {
                let _ = reply.take().unwrap().send(result);
            }
        }
    };
    if !cached || shuttle != 0 {
        if preview_queue()?.try_send(Box::new(job)).is_err() && !cached {
            return Err("Preview worker is busy".into());
        }
    }
    let pixels = match hit {
        Some(x) => x,
        None => rx.await.map_err(|_| "Preview changed")??,
    };
    Ok(pixels)
}

// All WebView2 interfaces, including buffer mapping and release, stay on the UI apartment.
// Slots are leased by JS until its completion IPC resolves and the view has been copied.
#[cfg(windows)]
pub(crate) mod shared {
    use super::*;
    use std::cell::RefCell;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows_core::{Interface, HSTRING};
    pub(crate) async fn send_binary(
        window: &tauri::WebviewWindow,
        meta: serde_json::Value,
        pictures: Vec<Arc<[u8]>>,
    ) -> R<()> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        window
            .with_webview(move |v| {
                let result = (|| -> R<()> {
                    let len = pictures.iter().map(|p| p.len()).sum::<usize>();
                    if len == 0 || len > 8 * 1024 * 1024 {
                        return Err("Invalid shared buffer size".into());
                    }
                    // Map and publish on the WebView apartment. Once posted, neither
                    // side mutates these buffers. The view owns their last reference.
                    unsafe {
                        let env = v
                            .environment()
                            .cast::<ICoreWebView2Environment12>()
                            .map_err(msg)?;
                        let w = v
                            .controller()
                            .CoreWebView2()
                            .map_err(msg)?
                            .cast::<ICoreWebView2_17>()
                            .map_err(msg)?;
                        let buf = env.CreateSharedBuffer(len as u64).map_err(msg)?;
                        let mut dst = std::ptr::null_mut();
                        buf.Buffer(&mut dst).map_err(msg)?;
                        if dst.is_null() {
                            return Err("Scrub buffer closed".into());
                        }
                        for p in pictures {
                            std::ptr::copy_nonoverlapping(p.as_ptr(), dst, p.len());
                            dst = dst.add(p.len());
                        }
                        w.PostSharedBufferToScript(
                            &buf,
                            COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                            &HSTRING::from(meta.to_string()),
                        )
                        .map_err(msg)?;
                    }
                    Ok(())
                })();
                let _ = tx.send(result);
            })
            .map_err(msg)?;
        rx.await.map_err(msg)?
    }
    const SLOT: usize = 1920 * 1080 * 3 / 2;
    const COUNT: usize = 6;
    thread_local! {static POOL:RefCell<Option<(String,ICoreWebView2SharedBuffer)>>=const{RefCell::new(None)};}
    pub(super) async fn start(window: tauri::WebviewWindow, id: String) -> R<()> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        window
            .with_webview(move |v| {
                let init = || -> R<()> {
                    let info = HSTRING::from(
                        serde_json::json!({"mortarPreview":id,"size":SLOT,"count":COUNT})
                            .to_string(),
                    );
                    unsafe {
                        let env = v
                            .environment()
                            .cast::<ICoreWebView2Environment12>()
                            .map_err(msg)?;
                        let w = v
                            .controller()
                            .CoreWebView2()
                            .map_err(msg)?
                            .cast::<ICoreWebView2_17>()
                            .map_err(msg)?;
                        let buf = env.CreateSharedBuffer((SLOT * COUNT) as u64).map_err(msg)?;
                        w.PostSharedBufferToScript(
                            &buf,
                            COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                            &info,
                        )
                        .map_err(msg)?;
                        POOL.with(|p| *p.borrow_mut() = Some((id, buf)));
                    }
                    Ok(())
                };
                let _ = tx.send(init());
            })
            .map_err(msg)?;
        rx.await.map_err(msg)?
    }
    pub(super) async fn deliver(
        window: tauri::WebviewWindow,
        id: String,
        slot: usize,
        pixels: Arc<Vec<u8>>,
    ) -> R<Response> {
        if slot >= COUNT || pixels.len() > SLOT {
            return Err("Invalid frame slot".into());
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        window
            .with_webview(move |_| {
                let result = POOL.with(|p| -> R<()> {
                    let pool = p.borrow();
                    let (_, b) = pool
                        .as_ref()
                        .filter(|(k, _)| *k == id)
                        .ok_or("Preview changed")?;
                    unsafe {
                        let mut ptr = std::ptr::null_mut();
                        b.Buffer(&mut ptr).map_err(msg)?;
                        if ptr.is_null() {
                            return Err("Preview buffer closed".into());
                        }
                        // Checked slot index and length above keep writes within the mapped buffer.
                        std::ptr::copy_nonoverlapping(
                            pixels.as_ptr(),
                            ptr.add(slot * SLOT),
                            pixels.len(),
                        );
                    }
                    Ok(())
                });
                let _ = tx.send(result);
            })
            .map_err(msg)?;
        rx.await.map_err(msg)??;
        Ok(Response::new(vec![1u8]))
    }
}
#[tauri::command]
pub async fn preview_pool(window: tauri::WebviewWindow, id: String) -> R<()> {
    if id.len() > 64 {
        return Err("Invalid view".into());
    }
    #[cfg(windows)]
    {
        shared::start(window, id).await
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        Err("Shared preview is unavailable".into())
    }
}
#[tauri::command]
pub async fn preview_frame_nv12(
    window: tauri::WebviewWindow,
    app: AppHandle,
    revision: String,
    frame: i64,
    width: u32,
    height: u32,
    raw_grade: bool,
    shuttle: i64,
    pool: Option<String>,
    slot: Option<usize>,
) -> R<Response> {
    let pixels = render(
        app,
        revision,
        frame,
        View {
            w: width,
            h: height,
            nv: true,
        },
        raw_grade,
        shuttle,
    )
    .await?;
    #[cfg(windows)]
    if let (Some(id), Some(index)) = (pool, slot) {
        return shared::deliver(window, id, index, pixels).await;
    }
    #[cfg(not(windows))]
    let _ = (window, pool, slot);
    Ok(Response::new(Arc::unwrap_or_clone(pixels)))
}
#[tauri::command]
pub async fn preview_frame(
    app: AppHandle,
    revision: String,
    frame: i64,
    width: u32,
    height: u32,
    raw_grade: bool,
    shuttle: i64,
) -> R<Response> {
    Ok(Response::new(Arc::unwrap_or_clone(
        render(
            app,
            revision,
            frame,
            View {
                w: width,
                h: height,
                nv: false,
            },
            raw_grade,
            shuttle,
        )
        .await?,
    )))
}

#[tauri::command]
pub async fn scrub_source(window: tauri::WebviewWindow, revision: String, id: String) -> R<()> {
    #[cfg(windows)]
    {
        let mut cursor = 0;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
        while std::time::Instant::now() < deadline {
            {
                let t = lock();
                if t.revision != revision
                    || !t
                        .edits
                        .as_ref()
                        .is_some_and(|p| p.assets.iter().any(|a| a.id == id))
                {
                    break;
                }
            }
            match super::scrub::strip(&id, &revision, cursor) {
                None => break,
                Some(None) => tokio::time::sleep(std::time::Duration::from_millis(16)).await,
                Some(Some(strip)) => {
                    cursor += strip.pictures.len();
                    shared::send_binary(&window, strip.meta, strip.pictures).await?;
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = (window, revision, id);
    Ok(())
}
#[tauri::command]
pub async fn scrub_glyphs(
    app: AppHandle,
    revision: String,
    id: String,
    width: u32,
    height: u32,
) -> R<Response> {
    if !(4..=960).contains(&width) || !(2..=960).contains(&height) {
        return Err("Invalid title bounds".into());
    }
    let p = {
        let t = lock();
        if t.revision != revision {
            return Err("Preview changed".into());
        }
        t.edits.clone().ok_or("No project")?
    };
    tokio::task::spawn_blocking(move || {
        let c = p
            .tracks
            .iter()
            .flat_map(|t| &t.clips)
            .find(|c| c.id == id)
            .ok_or("Missing title")?;
        let bitmap = fonts::glyphs(
            &app.state::<Studio>().root,
            &c.font_id,
            c.text.as_deref().ok_or("Missing text")?,
            &c.color,
            c.font_size as f32 * height as f32 / 1080.,
            width,
            height,
            &c.title_style,
        )?;
        let mut bytes = Vec::with_capacity(bitmap.as_raw().len() + 8);
        bytes.extend(bitmap.width().to_le_bytes());
        bytes.extend(bitmap.height().to_le_bytes());
        bytes.extend(bitmap.as_raw());
        Ok(Response::new(bytes))
    })
    .await
    .map_err(msg)?
}
