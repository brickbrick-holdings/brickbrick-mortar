use crate::lifecycle::MediaChild;
use crate::media::{atomic, msg, Studio, R};
use fontdb::{Database, Source};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::{AppHandle, Manager, State};
const PACK: &[(&str, &[u8], &[u8])] = include!(concat!(env!("OUT_DIR"), "/font_pack.rs"));
const MAX: usize = 32 << 20;
#[derive(Clone, Serialize)]
pub struct Face {
    pub id: String,
    pub family: String,
    pub style: String,
    pub weight: u16,
    pub group: &'static str,
    pub path: PathBuf,
    pub index: u32,
}
fn list(db: &Database, group: &'static str) -> Vec<Face> {
    db.faces()
        .filter_map(|f| {
            let path = match &f.source {
                Source::File(p) | Source::SharedFile(p, _) => p.clone(),
                _ => return None,
            };
            let stem = path.file_stem()?.to_str()?;
            let id = match group {
                "Imported" => format!("import-{stem}"),
                "Built-in" => format!("builtin-{stem}"),
                _ => format!(
                    "system-{}",
                    hex::encode(Sha256::digest(format!(
                        "{}:{}",
                        f.post_script_name, f.index
                    )))
                ),
            };
            Some(Face {
                id,
                family: f.families.first()?.0.clone(),
                style: format!("{:?}", f.style),
                weight: f.weight.0,
                group,
                path,
                index: f.index,
            })
        })
        .collect()
}
pub fn catalog(root: &Path) -> R<Vec<Face>> {
    static SYSTEM: OnceLock<Vec<Face>> = OnceLock::new();
    let pack = root.join("font-pack-v1");
    fs::create_dir_all(&pack).map_err(msg)?;
    for (name, bytes, license) in PACK {
        let path = pack.join(format!("{name}.ttf"));
        if !path.exists() {
            atomic(&path, bytes)?;
        }
        let terms = pack.join(format!("{name}-OFL.txt"));
        if !terms.exists() {
            atomic(&terms, license)?;
        }
    }
    let mut db = Database::new();
    db.load_fonts_dir(&pack);
    let mut out = list(&db, "Built-in");
    let mut db = Database::new();
    db.load_fonts_dir(root.join("fonts"));
    out.extend(list(&db, "Imported"));
    out.extend(
        SYSTEM
            .get_or_init(|| {
                let mut db = Database::new();
                db.load_system_fonts();
                list(&db, "System")
            })
            .iter()
            .cloned(),
    );
    Ok(out)
}
pub fn import(root: &Path, mut bytes: Vec<u8>) -> R<String> {
    if bytes.len() > MAX {
        return Err("Font exceeds 32 MB".into());
    }
    if bytes.starts_with(b"wOF2") {
        let len = bytes.get(16..20).ok_or("Incomplete WOFF2")?;
        if u32::from_be_bytes(len.try_into().unwrap()) as usize > MAX {
            return Err("Font exceeds 32 MB".into());
        }
        bytes = woff2_patched::convert_woff2_to_ttf(&mut bytes.as_slice()).map_err(msg)?;
    }
    if bytes.len() > MAX || !(bytes.starts_with(b"OTTO") || bytes.starts_with(&[0, 1, 0, 0])) {
        return Err("Choose a valid single-face TTF, OTF or WOFF2".into());
    }
    let id = hex::encode(Sha256::digest(&bytes));
    let mut db = Database::new();
    db.load_font_data(bytes.clone());
    if db.faces().count() != 1 {
        return Err("Unreadable font".into());
    }
    let dir = root.join("fonts");
    fs::create_dir_all(&dir).map_err(msg)?;
    atomic(&dir.join(format!("{id}.ttf")), &bytes)?;
    Ok(format!("import-{id}"))
}
fn standalone(bytes: &[u8], index: u32) -> R<Vec<u8>> {
    // A collection uses absolute table offsets. Rebuild one sfnt and its head checksum.
    let word = |o: usize| -> R<usize> {
        Ok(u32::from_be_bytes(
            bytes
                .get(o..o + 4)
                .ok_or("Invalid collection")?
                .try_into()
                .unwrap(),
        ) as usize)
    };
    let base = word(12 + 4 * index as usize)?;
    let n = u16::from_be_bytes(
        bytes
            .get(base + 4..base + 6)
            .ok_or("Invalid face")?
            .try_into()
            .unwrap(),
    ) as usize;
    let mut out = bytes
        .get(base..base + 12 + n * 16)
        .ok_or("Invalid table directory")?
        .to_vec();
    let mut head = None;
    for i in 0..n {
        let d = 12 + 16 * i;
        let offs = word(base + d + 8)?;
        let len = word(base + d + 12)?;
        let start = out.len();
        let data = bytes
            .get(offs..offs.checked_add(len).ok_or("Invalid table")?)
            .ok_or("Invalid table")?;
        out[d + 8..d + 12].copy_from_slice(&(start as u32).to_be_bytes());
        out.extend_from_slice(data);
        while out.len() % 4 != 0 {
            out.push(0);
        }
        if &out[d..d + 4] == b"head" && len >= 12 {
            head = Some(start + 8);
            out[start + 8..start + 12].fill(0);
        }
    }
    let h = head.ok_or("Missing head table")?;
    let sum = out.chunks_exact(4).fold(0u32, |s, c| {
        s.wrapping_add(u32::from_be_bytes(c.try_into().unwrap()))
    });
    out[h..h + 4].copy_from_slice(&0xB1B0AFBAu32.wrapping_sub(sum).to_be_bytes());
    Ok(out)
}
pub fn resolve(root: &Path, id: &str) -> R<PathBuf> {
    let faces = catalog(root)?;
    let face = if id.is_empty() {
        faces
            .iter()
            .find(|f| f.family == "Arial" && f.style == "Normal" && f.weight == 400)
            .or_else(|| faces.iter().find(|f| f.id == "builtin-inter"))
    } else {
        faces.iter().find(|f| f.id == id)
    }
    .ok_or("Selected font is unavailable on this device")?;
    if matches!(
        face.path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "ttc" | "otc"
    ) {
        let dir = root.join("font-faces");
        fs::create_dir_all(&dir).map_err(msg)?;
        let path = dir.join(format!("{}.ttf", face.id));
        if !path.exists() {
            atomic(
                &path,
                &standalone(&fs::read(&face.path).map_err(msg)?, face.index)?,
            )?
        }
        return Ok(path);
    }
    Ok(face.path.clone())
}
#[tauri::command]
pub async fn title_image(
    st: State<'_, Studio>,
    app: AppHandle,
    id: String,
    text: String,
    color: String,
    size: f64,
    width: u32,
    height: u32,
    style: Option<crate::model::TitleStyle>,
) -> R<PathBuf> {
    let dest = raster(
        &st,
        id,
        text,
        color,
        size,
        width,
        height,
        &style.unwrap_or_default(),
    )
    .await?;
    app.asset_protocol_scope().allow_file(&dest).map_err(msg)?;
    Ok(dest)
}
pub async fn raster(
    st: &Studio,
    id: String,
    text: String,
    color: String,
    size: f64,
    width: u32,
    height: u32,
    style: &crate::model::TitleStyle,
) -> R<PathBuf> {
    if !style.valid() {
        return Err("Invalid title format".into());
    }
    if text.chars().count() > 2000
        || !crate::model::color(&color)
        || !(1.0..=1200.0).contains(&size)
        || width > 8192
        || height > 8192
        || width < 2
        || height < 2
    {
        return Err("Invalid title preview".into());
    }
    let key = hex::encode(Sha256::digest(
        serde_json::to_vec(&(&id, &text, &color, size, width, height, style)).map_err(msg)?,
    ));
    let dir = st.root.join("title-cache");
    fs::create_dir_all(&dir).map_err(msg)?;
    let dest = dir.join(format!("{key}.png"));
    if !dest.is_file() && !st.legacy() {
        let image = glyphs(
            &st.root,
            &id,
            &text,
            &color,
            size as f32,
            width,
            height,
            style,
        )?;
        image.save(&dest).map_err(msg)?;
    }
    if !dest.is_file() {
        let wd = tempfile::tempdir_in(&dir).map_err(msg)?;
        fs::copy(resolve(&st.root, &id)?, wd.path().join("font.ttf")).map_err(msg)?;
        fs::write(wd.path().join("title.txt"), text).map_err(msg)?;
        let ratio = height as f64 / 1080.;
        let border = style
            .outline
            .as_ref()
            .map(|x| {
                format!(
                    ":borderw={}:bordercolor=0x{}",
                    (style.stroke * ratio).round(),
                    &x[1..]
                )
            })
            .unwrap_or_default();
        let filter=format!("color=black@0:s={width}x{height}:d=1,format=rgba,drawtext=fontfile=font.ttf:textfile=title.txt:expansion=none:fontsize={size}:fontcolor=0x{}{border}:x=(w-tw)/2:y=(h-th)/2",&color[1..]);
        let status = crate::media::cmd(&st.tools().await?.0)
            .args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                &filter,
                "-frames:v",
                "1",
                "out.png",
            ])
            .current_dir(wd.path())
            .tracked_output()
            .await
            .map_err(msg)?;
        if !status.status.success() {
            return Err("Could not draw the selected font".into());
        }
        let path = wd.path().join("out.png");
        if let Some(bg) = &style.background {
            let mut img = image::open(&path).map_err(msg)?.into_rgba8();
            let (mut l, mut t, mut r, mut b) = (width, height, 0, 0);
            for (x, y, p) in img.enumerate_pixels() {
                if p[3] > 0 {
                    l = l.min(x);
                    r = r.max(x + 1);
                    t = t.min(y);
                    b = b.max(y + 1)
                }
            }
            if r > l && b > t {
                use image::Pixel;
                let rgb = hex::decode(&bg[1..]).map_err(msg)?;
                let pad = (ratio * style.padding).round() as u32;
                let (cx, cy) = ((l + r) as f64 / 2., (t + b) as f64 / 2.);
                let (hw, hh) = (
                    (r - l) as f64 / 2. + pad as f64,
                    (b - t) as f64 / 2. + pad as f64,
                );
                let rad = (ratio * style.radius).min(hw).min(hh);
                for y in t.saturating_sub(pad)..(b + pad).min(height) {
                    for x in l.saturating_sub(pad)..(r + pad).min(width) {
                        let dx = ((x as f64 + 0.5 - cx).abs() - hw + rad).max(0.);
                        let dy = ((y as f64 + 0.5 - cy).abs() - hh + rad).max(0.);
                        let coverage = (rad + 0.5 - dx.hypot(dy)).clamp(0., 1.);
                        let mut px = image::Rgba([
                            rgb[0],
                            rgb[1],
                            rgb[2],
                            (255. * style.alpha * if rad == 0. { 1. } else { coverage }).round()
                                as u8,
                        ]);
                        let front = img.get_pixel_mut(x, y);
                        px.blend(front);
                        *front = px;
                    }
                }
                img.save(&path).map_err(msg)?;
            }
        }
        atomic(&dest, &fs::read(path).map_err(msg)?)?;
    }
    Ok(dest)
}
#[tauri::command]
pub async fn font_catalog(st: State<'_, Studio>) -> R<Vec<Face>> {
    let root = st.root.clone();
    tokio::task::spawn_blocking(move || catalog(&root))
        .await
        .map_err(msg)?
}
#[tauri::command]
pub async fn import_font(st: State<'_, Studio>) -> R<Option<String>> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .add_filter("Font", &["ttf", "otf", "woff2"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    if file.path().metadata().map_err(msg)?.len() > MAX as u64 {
        return Err("Font exceeds 32 MB".into());
    }
    import(&st.root, file.read().await).map(Some)
}
#[tauri::command]
pub async fn font_file(st: State<'_, Studio>, app: AppHandle, id: String) -> R<PathBuf> {
    let root = st.root.clone();
    let path = tokio::task::spawn_blocking(move || resolve(&root, &id))
        .await
        .map_err(msg)??;
    app.asset_protocol_scope().allow_file(&path).map_err(msg)?;
    Ok(path)
}

#[allow(clippy::too_many_arguments)]
pub fn glyphs(
    root: &Path,
    id: &str,
    text: &str,
    color: &str,
    px: f32,
    w: u32,
    h: u32,
    style: &crate::model::TitleStyle,
) -> R<image::RgbaImage> {
    use image::{Pixel, Rgba, RgbaImage};
    let font = fontdue::Font::from_bytes(
        fs::read(resolve(root, id)?).map_err(msg)?,
        Default::default(),
    )
    .map_err(msg)?;
    let paint = |s: &str, a: u8| -> R<Rgba<u8>> {
        if !crate::model::color(s) {
            return Err("Invalid text color".into());
        }
        let b = hex::decode(&s[1..]).map_err(msg)?;
        Ok(Rgba([b[0], b[1], b[2], a]))
    };
    let fg = paint(color, 255)?;
    let px = px.clamp(1., 1024.);
    let mut layout = fontdue::layout::Layout::new(fontdue::layout::CoordinateSystem::PositiveYDown);
    layout.reset(&fontdue::layout::LayoutSettings {
        max_width: Some(w as f32),
        max_height: Some(h as f32),
        horizontal_align: fontdue::layout::HorizontalAlign::Center,
        vertical_align: fontdue::layout::VerticalAlign::Middle,
        ..Default::default()
    });
    layout.append(&[&font], &fontdue::layout::TextStyle::new(text, px, 0));
    let mut im = RgbaImage::new(w, h);
    let (mut l, mut t, mut r, mut b) = (w as i32, h as i32, 0i32, 0i32);
    let mut mask = image::GrayImage::new(w, h);
    for g in layout.glyphs() {
        if g.width * g.height == 0 {
            continue;
        }
        let (m, v) = font.rasterize_config(g.key);
        let (x, y) = (g.x as i32, g.y as i32);
        l = l.min(x);
        t = t.min(y);
        r = r.max(x + m.width as i32);
        b = b.max(y + m.height as i32);
        for (i, &a) in v.iter().enumerate() {
            if let Some(p) = mask.get_pixel_mut_checked(
                (x + (i % m.width) as i32) as u32,
                (y + (i / m.width) as i32) as u32,
            ) {
                p[0] = p[0].max(a)
            }
        }
    }
    let ratio = h as f64 / 1080.;
    if style.shadow > 0. {
        // Blur the antialiased glyph coverage, keeping the ink edges crisp.
        let step = (ratio * 1.5).round().max(1.) as i32;
        let mut horizontal = image::GrayImage::new(w, h);
        let kernel = [1u32, 4, 6, 4, 1];
        let sample = |m: &image::GrayImage, x: i32, y: i32| {
            m.get_pixel_checked(x as u32, y as u32)
                .map_or(0, |p| p[0] as u32)
        };
        for y in (t - 2 * step).max(0)..(b + 7 * step).min(h as i32) {
            for x in (l - 3 * step).max(0)..(r + 6 * step).min(w as i32) {
                let sum = kernel
                    .iter()
                    .enumerate()
                    .map(|(j, v)| v * sample(&mask, x + (j as i32 - 3) * step, y - 2 * step))
                    .sum::<u32>();
                horizontal.put_pixel(x as u32, y as u32, image::Luma([(sum / 16) as u8]));
            }
        }
        for y in (t - 2 * step).max(0)..(b + 7 * step).min(h as i32) {
            for x in (l - 3 * step).max(0)..(r + 6 * step).min(w as i32) {
                let sum = kernel
                    .iter()
                    .enumerate()
                    .map(|(j, v)| v * sample(&horizontal, x, y + (j as i32 - 2) * step))
                    .sum::<u32>();
                im.put_pixel(
                    x as u32,
                    y as u32,
                    image::Rgba([0, 0, 0, (sum as f64 * style.shadow / 16.) as u8]),
                );
            }
        }
    }
    if let Some(bg) = &style.background {
        let bg = paint(bg, (style.alpha * 255.) as u8)?;
        let pad = (ratio * style.padding) as i32;
        let rad = ((ratio * style.radius) as i32)
            .min((r - l) / 2 + pad)
            .min((b - t) / 2 + pad)
            .max(0);
        for y in (t - pad).max(0)..(b + pad).min(h as i32) {
            for x in (l - pad).max(0)..(r + pad).min(w as i32) {
                let dx = (l - pad + rad - x).max(x - r - pad + rad).max(0);
                let dy = (t - pad + rad - y).max(y - b - pad + rad).max(0);
                if dx * dx + dy * dy <= rad * rad {
                    im.put_pixel(x as u32, y as u32, bg)
                }
            }
        }
    }
    if let Some(stroke) = &style.outline {
        let mut stroke = paint(stroke, 255)?;
        let radius = (ratio * style.stroke).round() as i32;
        if radius > 0 {
            for (x, y, p) in mask.enumerate_pixels().filter(|(_, _, p)| p[0] > 0) {
                stroke[3] = p[0];
                for j in -radius..=radius {
                    for i in -radius..=radius {
                        if i * i + j * j <= radius * radius {
                            if let Some(dst) = im
                                .get_pixel_mut_checked((x as i32 + i) as u32, (y as i32 + j) as u32)
                            {
                                dst.blend(&stroke)
                            }
                        }
                    }
                }
            }
        }
    }
    for (dst, alpha) in im.pixels_mut().zip(mask.pixels()) {
        let mut ink = fg;
        ink[3] = alpha[0];
        dst.blend(&ink)
    }
    Ok(im)
}
