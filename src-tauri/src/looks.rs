use crate::media::{atomic, msg, Studio, R};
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
