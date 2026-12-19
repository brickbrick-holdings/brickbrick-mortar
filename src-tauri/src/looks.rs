mod matching;
use crate::media::{atomic, msg, Studio, R};
pub use matching::*;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::State;
#[derive(Serialize)]
pub struct Grid {
    size: usize,
    values: Vec<[f32; 3]>,
    min: [f32; 3],
    max: [f32; 3],
}
fn triplet(parts: &[&str]) -> R<[f32; 3]> {
    if parts.len() != 3 {
        return Err("Expected an RGB triplet".into());
    }
    let mut rgb = [0.; 3];
    for (n, s) in parts.iter().enumerate() {
        rgb[n] = s.parse::<f32>().map_err(msg)?;
        if !rgb[n].is_finite() {
            return Err("Invalid cube value".into());
        }
    }
    Ok(rgb)
}
pub fn parse(data: &str) -> R<Grid> {
    let mut grid = Grid {
        size: 0,
        values: vec![],
        min: [0.; 3],
        max: [1.; 3],
    };
    for line in data.lines() {
        let fields: Vec<_> = line
            .split('#')
            .next()
            .unwrap_or("")
            .split_whitespace()
            .collect();
        match fields.as_slice() {
            [] | ["TITLE", ..] => {}
            ["LUT_3D_SIZE", n] => {
                grid.size = n.parse().map_err(msg)?;
                if !(2..=65).contains(&grid.size) {
                    return Err("Choose a 2 through 65 point 3D LUT".into());
                }
            }
            ["DOMAIN_MIN", v @ ..] => grid.min = triplet(v)?,
            ["DOMAIN_MAX", v @ ..] => grid.max = triplet(v)?,
            v => {
                if grid.values.len() >= 65usize.pow(3) {
                    return Err("3D LUT exceeds 65 points".into());
                }
                grid.values.push(triplet(v)?)
            }
        }
    }
    if grid.size < 2
        || grid.values.len() != grid.size.pow(3)
        || (0..3).any(|i| grid.min[i] >= grid.max[i])
    {
        return Err("Incomplete 3D LUT".into());
    }
    Ok(grid)
}
pub fn is_hash(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}
pub fn load(root: &Path, id: &str) -> R<Grid> {
    if is_hash(id) {
        return parse(
            &fs::read_to_string(root.join("looks").join(format!("{id}.cube"))).map_err(msg)?,
        );
    }
    if !["clean", "warm", "cool", "mono"].contains(&id) {
        return Err("Unknown film look".into());
    }
    let size = 17;
    let mut values = vec![];
    for b in 0..size {
        for g in 0..size {
            for r in 0..size {
                let [r, g, b] = [r, g, b].map(|v| v as f32 / 16.);
                let l = (0.2126 * r + 0.7152 * g + 0.0722 * b - 0.5) * 1.35 + 0.5;
                values.push(
                    match id {
                        "warm" => [r * 1.06 + 0.025, g * 0.98 + 0.015, b * 0.89 + 0.018],
                        "cool" => [r * 0.86 + 0.025, g * 0.91 + 0.035, b * 0.99 + 0.045],
                        "mono" => [l; 3],
                        _ => [r, g, b],
                    }
                    .map(|x| x.clamp(0., 1.)),
                );
            }
        }
    }
    Ok(Grid {
        size,
        values,
        min: [0.; 3],
        max: [1.; 3],
    })
}
pub fn install(root: &Path, data: &[u8]) -> R<String> {
    if data.len() > 20 << 20 {
        return Err("LUT exceeds 20 MB".into());
    }
    parse(std::str::from_utf8(data).map_err(msg)?)?;
    let id = hex::encode(Sha256::digest(data));
    let dir = root.join("looks");
    fs::create_dir_all(&dir).map_err(msg)?;
    atomic(&dir.join(format!("{id}.cube")), data)?;
    Ok(id)
}
#[tauri::command]
pub async fn import_look(st: State<'_, Studio>) -> R<Option<(String, String)>> {
    let Some(f) = rfd::AsyncFileDialog::new()
        .add_filter("3D LUT", &["cube"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    if f.path().metadata().map_err(msg)?.len() > 20 << 20 {
        return Err("LUT exceeds 20 MB".into());
    }
    let id = install(&st.root, &f.read().await)?;
    Ok(Some((id, f.file_name())))
}
#[tauri::command]
pub async fn look_grid(st: State<'_, Studio>, id: String) -> R<Grid> {
    load(&st.root, &id)
}
pub fn write_cube(root: &Path, id: &str, path: PathBuf) -> R<()> {
    use std::io::Write;
    let g = load(root, id)?;
    let mut out = std::io::BufWriter::new(fs::File::create(path).map_err(msg)?);
    writeln!(
        out,
        "LUT_3D_SIZE {}\nDOMAIN_MIN {} {} {}\nDOMAIN_MAX {} {} {}",
        g.size, g.min[0], g.min[1], g.min[2], g.max[0], g.max[1], g.max[2]
    )
    .map_err(msg)?;
    for [r, g, b] in g.values {
        writeln!(out, "{r} {g} {b}").map_err(msg)?
    }
    out.flush().map_err(msg)
}

fn sample(grid: &Grid, rgb: [f32; 3]) -> [f32; 3] {
    let n = grid.size;
    let v: [f32; 3] = std::array::from_fn(|i| {
        ((rgb[i] - grid.min[i]) / (grid.max[i] - grid.min[i])).clamp(0., 1.) * (n - 1) as f32
    });
    let lo = v.map(|x| x as usize);
    let hi = lo.map(|x| (x + 1).min(n - 1));
    let mut result = [0.; 3];
    for k in 0..8 {
        let mut weight = 1.;
        let mut index = 0;
        for i in (0..3).rev() {
            let f = v[i].fract();
            let high = k & (1 << i) != 0;
            weight *= if high { f } else { 1. - f };
            index = index * n + if high { hi[i] } else { lo[i] };
        }
        for (out, s) in result.iter_mut().zip(grid.values[index]) {
            *out += weight * s
        }
    }
    result
}
pub fn grade(root: &Path, c: &crate::model::Clip) -> R<Vec<f32>> {
    let lut = if c.look.is_empty() {
        None
    } else {
        Some(load(root, &c.look)?)
    };
    let mut result = Vec::with_capacity(17 * 17 * 17 * 3);
    let wheels = c.wheels.unwrap_or_default();
    for i in 0..17usize.pow(3) {
        let mut rgb = [i % 17, i / 17 % 17, i / 289].map(|x| {
            (x as f32 / 16. * (2f32).powf(c.exposure as f32) - 0.5) * c.contrast as f32 + 0.5
        });
        let l = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
        for v in &mut rgb {
            *v = l + (*v - l) * c.saturation as f32
        }
        let temp = c.temperature as f32;
        rgb[0] += temp * 0.15;
        rgb[2] -= temp * 0.15;
        let t = l.clamp(0., 1.);
        for ([x, y, b], wt) in wheels
            .into_iter()
            .zip([(1. - t).powi(2), 2. * t * (1. - t), t * t])
        {
            for (p, k) in rgb
                .iter_mut()
                .zip([x, -0.5 * x - 0.866 * y, -0.5 * x + 0.866 * y])
            {
                *p += wt * (0.32 * k + b * 0.5)
            }
        }
        if let Some(controls) = &c.color_curves {
            rgb = secondary(rgb, controls);
        }
        if let Some(g) = &lut {
            let mapped = sample(g, rgb);
            for (v, t) in rgb.iter_mut().zip(mapped) {
                *v += (t - *v) * c.intensity as f32
            }
        }
        result.extend(rgb.map(|x| x.clamp(0., 1.)));
    }
    Ok(result)
}
#[tauri::command]
pub async fn export_grade(st: State<'_, Studio>, clip: crate::model::Clip) -> R<bool> {
    let Some(path) = rfd::AsyncFileDialog::new()
        .set_file_name("Mortar grade.cube")
        .add_filter("3D LUT", &["cube"])
        .save_file()
        .await
    else {
        return Ok(false);
    };
    let mut data = "LUT_3D_SIZE 17\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n".to_string();
    for p in grade(&st.root, &clip)?.chunks_exact(3) {
        data += &format!("{} {} {}\n", p[0], p[1], p[2]);
    }
    crate::media::atomic(path.path(), data.as_bytes())?;
    Ok(true)
}

// Seven equally spaced offsets per spline. Hue wraps across the red boundary.
fn spline(knots: &[f32; 7], t: f32, cyclic: bool) -> f32 {
    let u = t.clamp(0., 1.) * 6.;
    let i = (u.floor() as i32).min(5);
    let x = u - i as f32;
    let [a, b, c, d] = [i - 1, i, i + 1, i + 2].map(|k| {
        knots[if cyclic {
            k.rem_euclid(6)
        } else {
            k.clamp(0, 6)
        } as usize]
    });
    b + 0.5 * x * (c - a + x * (2. * a - 5. * b + 4. * c - d + x * (3. * (b - c) + d - a)))
}
fn secondary(rgb: [f32; 3], s: &crate::model::ColorCurves) -> [f32; 3] {
    let [r, g, b] = rgb.map(|x| x.clamp(0., 1.));
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let chroma = max - min;
    let light = (max + min) * 0.5;
    let sat = chroma / (1. - (2. * light - 1.).abs()).max(1e-6);
    let hue = if chroma < 1e-6 {
        0.
    } else if r == max {
        ((g - b) / chroma).rem_euclid(6.) / 6.
    } else if g == max {
        ((b - r) / chroma + 2.) / 6.
    } else {
        ((r - g) / chroma + 4.) / 6.
    };
    let delta = (hue - s.hue).abs();
    let fade = |v: f32| (v * 24. + 0.5).clamp(0., 1.);
    let weight = if s.qualify {
        fade(s.width * 0.5 - delta.min(1. - delta))
            * fade(sat - s.saturation)
            * fade(light - s.low)
            * fade(s.high - light)
    } else {
        1.
    };
    let k = &s.knots;
    let h = (hue + spline(&k[4], hue, true)).rem_euclid(1.) * 6.;
    let saturation = (sat + spline(&k[5], hue, true)).clamp(0., 1.);
    let l = (light + spline(&k[6], hue, true)).clamp(0., 1.);
    let ch = (1. - (2. * l - 1.).abs()) * saturation;
    let mid = ch * (1. - (h.rem_euclid(2.) - 1.).abs());
    let raw = match h as u32 {
        0 => [ch, mid, 0.],
        1 => [mid, ch, 0.],
        2 => [0., ch, mid],
        3 => [0., mid, ch],
        4 => [mid, 0., ch],
        _ => [ch, 0., mid],
    };
    let lum = spline(&k[0], r * 0.2126 + g * 0.7152 + b * 0.0722, false);
    std::array::from_fn(|i| {
        let v = raw[i] + l - ch * 0.5;
        rgb[i] + weight * (v + lum + spline(&k[i + 1], v, false) - rgb[i])
    })
}
#[test]
fn hue_wrap_and_qualifier() {
    let mut s = crate::model::ColorCurves {
        knots: [[0.; 7]; 7],
        qualify: true,
        hue: 0.,
        width: 0.25,
        saturation: 0.2,
        low: 0.,
        high: 1.,
    };
    s.knots[4][0] = 1. / 3.;
    assert!(secondary([1., 0., 0.], &s)[1] > 0.99);
    assert_eq!(secondary([0., 0., 1.], &s), [0., 0., 1.]);
    assert!((spline(&s.knots[4], 1., true) - spline(&s.knots[4], 0., true)).abs() < 0.001);
}
