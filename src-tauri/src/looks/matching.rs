use super::*;
use crate::model::Clip;
use image::RgbaImage;
use mortar_codecs::Encoder;

#[derive(Serialize, Debug)]
pub struct ColorGrade {
    #[serde(skip_serializing_if = "Option::is_none")]
    refinement: Option<&'static str>,
    exposure: f32,
    contrast: f32,
    saturation: f32,
    temperature: f32,
    wheels: [[f32; 3]; 3],
    look: String,
    intensity: f32,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Correction {
    exposure: f32,
    contrast: f32,
    saturation: f32,
    temperature: f32,
    wheels: [[f32; 3]; 3],
}
impl ColorGrade {
    fn refine(&mut self, text: &str) -> Option<()> {
        if text.len() > 4096 || !text.trim_start().starts_with('{') {
            return None;
        }
        let d = serde_json::from_str::<Correction>(text).ok()?;
        if ![d.exposure, d.contrast, d.saturation, d.temperature]
            .into_iter()
            .chain(d.wheels.into_iter().flatten())
            .all(f32::is_finite)
        {
            return None;
        }
        let adjust = |v: f32, delta: f32, lo, hi| (v + delta.clamp(-0.2, 0.2)).clamp(lo, hi);
        self.exposure = adjust(self.exposure, d.exposure, -3., 3.);
        self.contrast = adjust(self.contrast, d.contrast, 0., 3.);
        self.saturation = adjust(self.saturation, d.saturation, 0., 3.);
        self.temperature = adjust(self.temperature, d.temperature, -1., 1.);
        for (wheel, correction) in self.wheels.iter_mut().zip(d.wheels) {
            for (v, delta) in wheel.iter_mut().zip(correction) {
                *v = adjust(*v, delta, -1., 1.);
            }
        }
        Some(())
    }
}
fn lab(rgb: [f32; 3]) -> [f32; 3] {
    let [r, g, b] = rgb.map(|v| {
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    });
    let l = (0.41222146 * r + 0.53633255 * g + 0.051445995 * b).cbrt();
    let m = (0.2119035 * r + 0.6806995 * g + 0.10739696 * b).cbrt();
    let s = (0.08830246 * r + 0.28171885 * g + 0.6299787 * b).cbrt();
    [
        0.21045426 * l + 0.7936178 * m - 0.004072047 * s,
        1.9779985 * l - 2.4285922 * m + 0.4505937 * s,
        0.025904037 * l + 0.78277177 * m - 0.80867577 * s,
    ]
}
fn rgb([l, a, b]: [f32; 3]) -> [f32; 3] {
    let x = (l + 0.39633778 * a + 0.21580376 * b).powi(3);
    let y = (l - 0.105561346 * a - 0.06385417 * b).powi(3);
    let z = (l - 0.08948418 * a - 1.2914855 * b).powi(3);
    [
        4.0767417 * x - 3.3077116 * y + 0.23096994 * z,
        -1.268438 * x + 2.6097574 * y - 0.3413194 * z,
        -0.0041960863 * x - 0.7034186 * y + 1.7076147 * z,
    ]
    .map(|v| {
        (if v <= 0.0031308 {
            v * 12.92
        } else {
            1.055 * v.powf(1. / 2.4) - 0.055
        })
        .clamp(0., 1.)
    })
}
struct Stats {
    mean: [f32; 3],
    q: [f32; 3],
    tint: [[f32; 3]; 3],
    spread: f32,
}
fn stats(frame: &RgbaImage) -> R<Stats> {
    let mut values = frame
        .pixels()
        .step_by((frame.len() / 4 / 32000).max(1))
        .filter(|p| p[3] > 16)
        .map(|p| lab([p[0], p[1], p[2]].map(|v| v as f32 / 255.)))
        .collect::<Vec<_>>();
    if values.is_empty() {
        return Err("Choose a frame with visible pixels".into());
    }
    values.sort_unstable_by(|x, y| x[0].total_cmp(&y[0]));
    let n = values.len();
    let avg = |slice: &[[f32; 3]]| {
        std::array::from_fn(|i| slice.iter().map(|v| v[i]).sum::<f32>() / slice.len() as f32)
    };
    let spread = (values
        .iter()
        .map(|p| p[1] * p[1] + p[2] * p[2])
        .sum::<f32>()
        / n as f32)
        .sqrt();
    let q = [1, 5, 9].map(|k| values[n * k / 10][0]);
    let tint = [0, 1, 2].map(|i| avg(&values[n * i / 3..(n * (i + 1) / 3).max(n * i / 3 + 1)]));
    Ok(Stats {
        mean: avg(&values),
        q,
        tint,
        spread,
    })
}
fn match_reference(source: &RgbaImage, reference: &RgbaImage) -> R<ColorGrade> {
    let a = stats(source)?;
    let b = stats(reference)?;
    let contrast = ((b.q[2] - b.q[0] + 0.11) / (a.q[2] - a.q[0] + 0.11)).clamp(0.48, 1.9);
    let mid = |v: &Stats| rgb([(v.q[1] + v.mean[0]) * 0.5, 0., 0.])[1];
    let exposure = (((mid(&b) - 0.5) / contrast + 0.51).max(0.01) / (mid(&a) + 0.01))
        .log2()
        .clamp(-3., 3.);
    let saturation = ((b.spread + 0.04) / (a.spread + 0.04)).clamp(0.14, 2.);
    let temperature = ((b.mean[2] - a.mean[2]) * 3.).clamp(-1., 1.);
    let wheels = std::array::from_fn(|i| {
        let x = rgb(a.tint[i]);
        let y = rgb(b.tint[i]);
        let l = x[0] * 0.2126 + x[1] * 0.7152 + x[2] * 0.0722;
        let d: [f32; 3] = std::array::from_fn(|j| {
            y[j] - (((l + (x[j] - l) * saturation) * exposure.exp2() - 0.5) * contrast
                + 0.5
                + [0.15, 0., -0.15][j] * temperature)
        });
        let m = d.iter().sum::<f32>() / 3.;
        [(d[0] - m) / 0.32, (d[2] - d[1]) / 0.55426, m * 2.].map(|v| v.clamp(-1., 1.))
    });
    Ok(ColorGrade {
        refinement: None,
        exposure,
        contrast,
        saturation,
        temperature,
        wheels,
        look: String::new(),
        intensity: 1.,
    })
}
fn apply_table(img: &mut RgbaImage, table: Vec<f32>) {
    let g = Grid {
        size: 17,
        min: [0.; 3],
        max: [1.; 3],
        values: table.chunks_exact(3).map(|p| [p[0], p[1], p[2]]).collect(),
    };
    for p in img.pixels_mut() {
        let v = sample(&g, [p[0], p[1], p[2]].map(|x| x as f32 / 255.));
        for i in 0..3 {
            p[i] = (v[i] * 255.).round() as u8;
        }
    }
}
fn residual(a: &Stats, b: &Stats) -> String {
    let mut cube = String::from("LUT_3D_SIZE 17\n");
    for i in 0..4913 {
        let [l, u, v] = lab([i % 17, i / 17 % 17, i / 289].map(|k| k as f32 / 16.));
        let input = [0., a.q[0], a.q[1], a.q[2], 1.];
        let output = [0., b.q[0], b.q[1], b.q[2], 1.];
        let k = (0..4).find(|&j| l <= input[j + 1]).unwrap_or(3);
        let f = ((l - input[k]) / (input[k + 1] - input[k]).max(0.00001)).clamp(0., 1.);
        let mapped = output[k] + (output[k + 1] - output[k]) * f;
        let [r, g, b] = rgb([mapped, u, v]);
        cube += &format!("{r} {g} {b}\n");
    }
    cube
}
fn frame(path: PathBuf, t: f64) -> R<RgbaImage> {
    let mut reader = mortar_codecs::Reader::open(&path)?;
    let src = reader.at(t)?;
    Ok(image::imageops::thumbnail(src, 384, 216))
}
/// Keep only the previous corrected thumbnail in memory. A locked track cannot
/// be the target of a batch, even if selected while the inspector is open.
#[tauri::command]
pub async fn match_shots(
    st: State<'_, Studio>,
    project: crate::model::Project,
    selected: Option<String>,
) -> R<Vec<(String, ColorGrade)>> {
    project.validate()?;
    let mut sets = vec![];
    let mut bus = mortar_context::audio::Bus::default();
    for track in project
        .tracks
        .iter()
        .filter(|t| t.kind == "visual" && !t.locked)
    {
        let mut clips = track
            .clips
            .iter()
            .filter(|c| {
                !c.disabled
                    && !c.adjustment
                    && c.asset_id.as_ref().is_some_and(|id| {
                        project
                            .assets
                            .iter()
                            .any(|a| a.id == *id && a.kind == "video")
                    })
            })
            .collect::<Vec<_>>();
        clips.sort_by_key(|c| c.start);
        let range = if let Some(id) = selected.as_ref() {
            let Some(i) = clips.iter().position(|c| c.id == *id) else {
                continue;
            };
            if i == 0 {
                return Err("Choose a shot with a previous video on this track".into());
            }
            &clips[i - 1..=i]
        } else {
            &clips[..]
        };
        if range.len() < 2 {
            continue;
        }
        let mut rows = vec![];
        for &c in range {
            let path = st.source(c.asset_id.as_deref().ok_or("No shot source")?)?;
            rows.push((
                path,
                bus.source(c, (c.duration - 1) as f64 * 0.5, project.fps),
                c.clone(),
            ));
        }
        sets.push(rows);
    }
    if sets.is_empty() {
        return Err("Choose two video shots on an unlocked track".into());
    }
    let root = st.root.clone();
    tokio::task::spawn_blocking(move || {
        let mut result = vec![];
        for track in sets {
            let mut previous = None;
            for (path, t, mut clip) in track {
                let mut shot = frame(path, t)?;
                if let Some(target) = &previous {
                    let g = match_reference(&shot, target)?;
                    clip.exposure = g.exposure as f64;
                    clip.contrast = g.contrast as f64;
                    clip.temperature = g.temperature as f64;
                    clip.saturation = g.saturation as f64;
                    clip.wheels = Some(g.wheels);
                    clip.look.clear();
                    clip.color_curves = None;
                    result.push((clip.id.clone(), g));
                }
                apply_table(&mut shot, grade(&root, &clip)?);
                previous = Some(shot);
            }
        }
        Ok(result)
    })
    .await
    .map_err(msg)?
}

#[tauri::command]
pub async fn match_grade(
    st: State<'_, Studio>,
    mut clip: Clip,
    at: i64,
    fps: f64,
    reference: Option<Clip>,
    ref_at: i64,
    lut: bool,
    refine: bool,
) -> R<Option<ColorGrade>> {
    if !(1.0..=240.).contains(&fps) || clip.duration <= 0 || clip.duration > 86400 * 240 {
        return Err("Invalid source timing".into());
    }
    let extract = |c: &Clip, t: i64| -> R<(PathBuf, f64)> {
        if !(1..=86400 * 240).contains(&c.duration) {
            return Err("Invalid sample length".into());
        }
        let time =
            mortar_context::audio::Bus::default().source(c, t.clamp(0, c.duration - 1) as f64, fps);
        Ok((
            st.source(c.asset_id.as_deref().ok_or("Choose a visual media clip")?)?,
            time,
        ))
    };
    let (src, t) = extract(&clip, at)?;
    let (path, seconds) = if let Some(c) = reference {
        extract(&c, ref_at)?
    } else {
        let Some(file) = rfd::AsyncFileDialog::new()
            .add_filter("Reference image", &["jpg", "jpeg", "png", "webp"])
            .pick_file()
            .await
        else {
            return Ok(None);
        };
        if file.path().metadata().map_err(msg)?.len() > 64 << 20 {
            return Err("Reference exceeds 64 MB".into());
        }
        (file.path().to_owned(), 0.)
    };
    let root = st.root.clone();
    let (mut result, pair) = tokio::task::spawn_blocking(move || -> R<_> {
        let mut source = frame(src, t)?;
        let reference = frame(path, seconds)?;
        let mut g = match_reference(&source, &reference)?;
        clip.exposure = g.exposure as f64;
        clip.contrast = g.contrast as f64;
        clip.temperature = g.temperature as f64;
        clip.saturation = g.saturation as f64;
        clip.wheels = Some(g.wheels);
        clip.look.clear();
        if lut || refine {
            apply_table(&mut source, grade(&root, &clip)?);
        }
        if lut {
            let cube = residual(&stats(&source)?, &stats(&reference)?);
            g.look = install(&root, cube.as_bytes())?;
            if refine {
                let table = parse(&cube)?.values.into_iter().flatten().collect();
                apply_table(&mut source, table);
            }
        }
        let pair = refine.then_some((reference, source));
        Ok((g, pair))
    })
    .await
    .map_err(msg)??;
    if let Some((reference, source)) = pair {
        let request = async {
            let settings = crate::assistant::Settings::load(&st.root)?;
            let managed = settings.managed;
            let images = tokio::task::spawn_blocking(move || -> R<Vec<Vec<u8>>> {
                let mut images =
                    [reference, source].map(|img| image::DynamicImage::ImageRgba8(img).to_rgb8());
                if managed {
                    // The managed vision route accepts one image.
                    let mut pair = image::RgbImage::new(768, 216);
                    for (i, img) in images.iter().enumerate() {
                        image::imageops::replace(&mut pair, img, 384 * i as i64, 0);
                    }
                    Ok(vec![mortar_codecs::Jpeg(88).encode(&pair, 768, 216)?])
                } else {
                    images
                        .iter_mut()
                        .map(|img| mortar_codecs::Jpeg(88).encode(img, 384, 216))
                        .collect()
                }
            })
            .await
            .map_err(msg)??;
            crate::assistant::grade_vision(&st.root, &settings, images).await
        };
        let text = tokio::time::timeout(std::time::Duration::from_secs(20), request)
            .await
            .ok()
            .and_then(Result::ok);
        result.refinement = Some(
            if text.as_deref().and_then(|s| result.refine(s)).is_some() {
                "applied"
            } else {
                "fallback"
            },
        );
    }
    Ok(Some(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn graded_cube_reduces_oklab_distance() {
        let mut source = RgbaImage::from_fn(128, 32, |x, y| {
            image::Rgba([x as u8 + 20, x as u8 + 27, y as u8 + 84, 255])
        });
        let reference = RgbaImage::from_fn(128, 32, |x, y| {
            image::Rgba([x as u8 + 74, x as u8 + 46, y as u8 + 72, 255])
        });
        let before = stats(&source).unwrap();
        let target = stats(&reference).unwrap();
        let g = match_reference(&source, &reference).unwrap();
        let c:Clip=serde_json::from_value(serde_json::json!({"id":"s","name":"sample","start":0,"duration":12,"sourceIn":0.,"speed":1.,"x":0.5,"y":0.5,"scale":1.,"opacity":1.,"fontSize":50,"color":"#ffffff","gainDb":0,"fadeIn":0,"fadeOut":0,"keys":[],"markers":[],"exposure":g.exposure,"contrast":g.contrast,"saturation":g.saturation,"temperature":g.temperature,"wheels":g.wheels})).unwrap();
        let table = grade(Path::new("."), &c).unwrap();
        apply_table(&mut source, table);
        let after = stats(&source).unwrap();
        let dist = |s: &Stats| {
            s.mean
                .iter()
                .zip(target.mean)
                .map(|(a, b)| (a - b).powi(2))
                .sum::<f32>()
                .sqrt()
        };
        println!("Mean OKLab delta {} to {}", dist(&before), dist(&after));
        assert!(dist(&after) < dist(&before) * 0.6);
        let lut = parse(&residual(&after, &target)).unwrap();
        assert_eq!(lut.values.len(), 4913);
        apply_table(&mut source, lut.values.into_iter().flatten().collect());
        assert!(dist(&stats(&source).unwrap()) < dist(&before) * 0.6);
    }
}
