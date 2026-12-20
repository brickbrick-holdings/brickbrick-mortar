//! Portable looks contain editing parameters and optionally a content-addressed LUT.
//! Never persist project-local media identifiers or sampled audio in a preset.
use crate::{
    looks,
    media::{atomic, msg, Studio, R},
    model::{Clip, Modulator},
};
use mortar_engine::curves::Key;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};
use tauri::State;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preset {
    version: u8,
    name: String,
    frames: i64,
    grade: BTreeMap<String, Value>,
    curves: BTreeMap<String, Vec<Key>>,
    modulators: Vec<Binding>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    source: String,
    target: String,
    threshold: f32,
    amount: f32,
    attack: f32,
    decay: f32,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Package {
    preset: Preset,
    cube: Option<String>,
}
impl Preset {
    fn validate(&self) -> R<String> {
        const FIELDS: &[&str] = &[
            "effects",
            "exposure",
            "temperature",
            "contrast",
            "saturation",
            "look",
            "lookName",
            "intensity",
            "colorCurves",
            "wheels",
            "blur",
        ];
        if self.version != 1
            || self.name.trim().is_empty()
            || self.name.chars().count() > 80
            || self.name.chars().any(char::is_control)
            || !(1..=86400 * 240).contains(&self.frames)
            || self.modulators.len() > 7
            || self.grade.keys().any(|k| !FIELDS.contains(&k.as_str()))
            || self.curves.iter().any(|(k, v)| {
                v.len() > 4096
                    || v.iter().any(|key| key.frame >= self.frames)
                    || !(matches!(
                        k.as_str(),
                        "intensity"
                            | "blur"
                            | "liftY"
                            | "gammaY"
                            | "gainY"
                            | "temperature"
                            | "saturation"
                            | "contrast"
                            | "exposure"
                            | "mosaicX"
                            | "mosaicY"
                            | "mosaicSize"
                    ) || k.starts_with("fx"))
            })
        {
            return Err("Invalid preset fields or unsupported version".into());
        }
        let mut v = json!({"id":"preview","name":"Preset","start":0,"duration":self.frames,"sourceIn":0,"speed":1,"x":0.5,"y":0.5,"scale":1,"opacity":1,"fadeIn":0,"fadeOut":0,"fontSize":56,"color":"#ffffff","gainDb":0,"keys":[],"markers":[]});
        for (k, value) in &self.grade {
            v[k] = value.clone()
        }
        let mut c: Clip = serde_json::from_value(v).map_err(msg)?;
        c.curves = self.curves.clone();
        c.modulators = self
            .modulators
            .iter()
            .map(|m| Modulator {
                audio: String::new(),
                bass: vec![],
                bass_start: None,
                source: m.source.clone(),
                target: m.target.clone(),
                threshold: m.threshold,
                amount: m.amount,
                attack: m.attack,
                decay: m.decay,
            })
            .collect();
        if !mortar_engine::curves::valid(&c)
            || c.exposure.abs() > 3.
            || c.temperature.abs() > 1.
            || !(0.0..=3.).contains(&c.contrast)
            || !(0.0..=3.).contains(&c.saturation)
            || !(0.0..=1.).contains(&c.intensity)
            || c.look_name.len() > 512
            || !(matches!(c.look.as_str(), "" | "clean" | "warm" | "cool" | "mono")
                || looks::is_hash(&c.look))
        {
            return Err("Invalid preset parameters".into());
        }
        Ok(c.look)
    }
}
fn unpack(root: &Path, data: &[u8]) -> R<Preset> {
    let Package { preset, cube } = serde_json::from_slice(data).map_err(msg)?;
    let id = preset.validate()?;
    match cube {
        Some(cube) if looks::is_hash(&id) && hex::encode(Sha256::digest(cube.as_bytes())) == id => {
            looks::install(root, cube.as_bytes())?;
        }
        None if !looks::is_hash(&id) => (),
        _ => return Err("Missing or mismatched preset LUT".into()),
    }
    Ok(preset)
}
const LIMIT: u64 = 32 << 20;
#[tauri::command]
pub async fn import_preset(st: State<'_, Studio>) -> R<Option<Preset>> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .add_filter("Mortar preset", &["mortar-preset"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let root = st.root.clone();
    tokio::task::spawn_blocking(move || {
        if !file.path().is_file() || file.path().metadata().map_err(msg)?.len() > LIMIT {
            return Err("Choose a preset under 32 MB".into());
        }
        unpack(&root, &fs::read(file.path()).map_err(msg)?).map(Some)
    })
    .await
    .map_err(msg)?
}
#[tauri::command]
pub async fn export_preset(st: State<'_, Studio>, preset: Preset) -> R<bool> {
    let id = preset.validate()?;
    let Some(file) = rfd::AsyncFileDialog::new()
        .add_filter("Mortar preset", &["mortar-preset"])
        .set_file_name("Look.mortar-preset")
        .save_file()
        .await
    else {
        return Ok(false);
    };
    if file
        .path()
        .extension()
        .is_none_or(|v| !v.eq_ignore_ascii_case("mortar-preset"))
    {
        return Err("Use the .mortar-preset extension".into());
    }
    let root = st.root.clone();
    tokio::task::spawn_blocking(move || {
        let cube = if looks::is_hash(&id) {
            Some(fs::read_to_string(root.join("looks").join(format!("{id}.cube"))).map_err(msg)?)
        } else {
            None
        };
        let bytes = serde_json::to_vec(&Package { preset, cube }).map_err(msg)?;
        if bytes.len() as u64 > LIMIT {
            return Err("Preset exceeds 32 MB".into());
        }
        atomic(file.path(), &bytes)?;
        Ok(true)
    })
    .await
    .map_err(msg)?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn portable_recipe_rejects_paths_audio_ids_and_invalid_curves() {
        let mut p = json!({"preset":{"version":1,"name":"Rust","frames":45,"grade":{"exposure":0.1},"curves":{},"modulators":[{"source":"kick","target":"scale","threshold":0.2,"amount":20,"attack":45,"decay":120}]}});
        let load = |v: &Value| unpack(Path::new("."), &serde_json::to_vec(v).unwrap());
        assert_eq!(load(&p).unwrap().name, "Rust");
        p["preset"]["grade"]["look"] = json!("../a");
        assert!(load(&p).is_err());
        p["preset"]["grade"]["look"] = json!("cool");
        p["preset"]["curves"]["x"] = json!([]);
        assert!(load(&p).is_err());
        p["preset"]["curves"] = json!({});
        p["preset"]["modulators"][0]["audio"] = json!("secret");
        assert!(load(&p).is_err());
    }
}
