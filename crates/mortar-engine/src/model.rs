use serde::{Deserialize, Serialize};
use std::collections::HashSet;
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Subject {
    pub feather: f32,
    pub choke: f32,
    pub threshold: f32,
    pub blur: f32,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
    pub peaks: Vec<f32>,
    pub rms: Vec<f32>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Point {
    pub frame: i64,
    pub db: f64,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct TransformKey {
    pub frame: i64,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rotation: f64,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Marker {
    pub id: String,
    pub frame: i64,
    pub label: String,
    pub color: String,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BeatMark {
    pub frame: i64,
    pub kind: Drum,
    pub strength: f32,
}
#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Drum {
    Kick,
    Snare,
    Hat,
    Accent,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlaceholderMeta {
    pub index: u32,
    pub label: String,
    pub motion: String,
    pub framing: String,
    pub energy: f32,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ColorCurves {
    pub knots: [[f32; 7]; 7],
    pub qualify: bool,
    pub hue: f32,
    pub width: f32,
    pub saturation: f32,
    pub low: f32,
    pub high: f32,
}
impl ColorCurves {
    pub fn valid(&self) -> bool {
        self.knots.iter().flatten().all(|v| v.abs() <= 0.5)
            && [self.hue, self.width, self.saturation, self.low, self.high]
                .iter()
                .all(|v| (0.0..=1.).contains(v))
            && self.low <= self.high
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    #[serde(
        default,
        rename = "voiceMaster",
        skip_serializing_if = "Option::is_none"
    )]
    pub voice_master: Option<serde_json::Value>,
    #[serde(
        default,
        rename = "labelColor",
        skip_serializing_if = "Option::is_none"
    )]
    pub label_color: Option<i8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<Subject>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape: Option<VectorShape>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interpolation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isolation: Option<f32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub modulators: Vec<Modulator>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pen: Option<PenPath>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub effects: Vec<EffectUnit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_curves: Option<ColorCurves>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<PlaceholderMeta>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub beat_marks: Vec<BeatMark>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matte: Option<Matte>,
    pub id: String,
    pub name: String,
    pub asset_id: Option<String>,
    pub text: Option<String>,
    pub start: i64,
    pub duration: i64,
    pub source_in: f64,
    pub speed: f64,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub opacity: f64,
    #[serde(default)]
    pub fade_black: bool,
    #[serde(default)]
    pub title_style: TitleStyle,
    #[serde(default)]
    pub font_id: String,
    #[serde(default)]
    pub adjustment: bool,
    #[serde(default)]
    pub look: String,
    #[serde(default)]
    pub look_name: String,
    #[serde(default = "one")]
    pub intensity: f64,
    pub font_size: f64,
    pub color: String,
    pub gain_db: f64,
    #[serde(default)]
    pub fade_curve: Option<String>,
    pub fade_in: i64,
    pub fade_out: i64,
    pub keys: Vec<Point>,
    #[serde(default)]
    pub motion: Vec<TransformKey>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub curves: std::collections::BTreeMap<String, Vec<crate::curves::Key>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wheels: Option<[[f32; 3]; 3]>,
    #[serde(default)]
    pub blur: f64,
    #[serde(default)]
    pub beats: Vec<i64>,
    pub markers: Vec<Marker>,
    pub link: Option<String>,
    #[serde(default)]
    pub caption: bool,
    #[serde(default = "default_fill")]
    pub fill: String,
    #[serde(default)]
    pub pan: f64,
    #[serde(default)]
    pub maintain_pitch: bool,
    #[serde(default)]
    pub reverse: bool,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub exposure: f64,
    #[serde(default = "one")]
    pub contrast: f64,
    #[serde(default = "one")]
    pub saturation: f64,
    #[serde(default)]
    pub temperature: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compound: Option<Box<Compound>>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Compound {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub markers: Vec<Marker>,
    pub tracks: Vec<Track>,
    pub transitions: Vec<Transition>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TitleStyle {
    pub shadow: f64,
    pub outline: Option<String>,
    pub stroke: f64,
    pub background: Option<String>,
    pub alpha: f64,
    pub padding: f64,
    pub radius: f64,
}
impl TitleStyle {
    pub fn valid(&self) -> bool {
        self.outline
            .iter()
            .chain(&self.background)
            .all(|s| color(s))
            && (0.0..=12.).contains(&self.stroke)
            && (0.0..=1.).contains(&self.shadow)
            && (0.0..=1.).contains(&self.alpha)
            && (0.0..=128.).contains(&self.padding)
            && (0.0..=128.).contains(&self.radius)
    }
}
fn one() -> f64 {
    1.
}
fn default_fill() -> String {
    "stereo".into()
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Mix {
    pub bands: [[f32; 3]; 5],
    pub dynamics: bool,
    pub limiter: bool,
    pub room: f32,
    pub delay: f32,
    pub bpm: f32,
    pub curves: std::collections::BTreeMap<String, Vec<crate::curves::Key>>,
    pub db: f32,
    pub pan: f32,
    pub eq: bool,
    pub compressor: bool,
    pub isolation: f32,
    pub mute: bool,
}
impl Default for Mix {
    fn default() -> Self {
        Self {
            bands: crate::mixer::rack::BANDS,
            dynamics: false,
            limiter: false,
            room: 0.,
            delay: 0.,
            bpm: 120.,
            curves: Default::default(),
            db: 0.,
            pan: 0.,
            eq: false,
            compressor: false,
            isolation: 0.,
            mute: false,
        }
    }
}
impl Mix {
    fn valid(&self) -> bool {
        self.bands.iter().all(|[f, g, q]| {
            (20.0..=20000.).contains(f) && g.abs() <= 24. && (0.1..=16.).contains(q)
        }) && (0.0..=1.).contains(&self.room)
            && (0.0..=1.).contains(&self.delay)
            && (30.0..=300.).contains(&self.bpm)
            && self.curves.iter().all(|(k, v)| {
                k == "gain"
                    && v.len() <= 4096
                    && v.windows(2).all(|w| w[0].frame < w[1].frame)
                    && v.iter().all(|pt| {
                        pt.frame >= 0
                            && pt.value.abs() <= 80.
                            && pt
                                .incoming
                                .iter()
                                .chain(pt.outgoing.iter())
                                .all(|h| (0.001..=0.5).contains(&h[0]) && h[1].abs() <= 80.)
                    })
            })
            && (0.0..=1.).contains(&self.isolation)
            && (-80.0..=12.).contains(&self.db)
            && (-1.0..=1.).contains(&self.pan)
    }
    pub fn neutral(&self) -> bool {
        !self.limiter
            && !self.dynamics
            && self.room == 0.
            && self.delay == 0.
            && self.curves.is_empty()
            && self.isolation == 0.
            && self.db == 0.
            && self.pan == 0.
            && !self.eq
            && !self.compressor
            && !self.mute
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Track {
    #[serde(default, skip_serializing_if = "Mix::neutral")]
    pub mix: Mix,
    pub id: String,
    pub kind: String,
    pub muted: bool,
    pub solo: bool,
    pub locked: bool,
    pub clips: Vec<Clip>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Transition {
    pub id: String,
    pub left: String,
    pub right: String,
    pub kind: String,
    pub duration: i64,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Project {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization: Option<serde_json::Value>,
    #[serde(
        default,
        rename = "colorSpace",
        skip_serializing_if = "Option::is_none"
    )]
    pub color_space: Option<String>,
    #[serde(default, skip_serializing_if = "Mix::neutral")]
    pub master: Mix,
    pub version: u32,
    #[serde(default, rename = "projectId")]
    pub project_id: Option<String>,
    pub name: String,
    pub fps: f64,
    #[serde(default, rename = "schemaVersion")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<u32>,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub legacy: Option<serde_json::Value>,
    #[serde(default, rename = "proxyMode", skip_serializing_if = "Option::is_none")]
    pub proxy_mode: Option<String>,
    pub aspect: String,
    #[serde(default, rename = "editDna", skip_serializing_if = "Option::is_none")]
    pub edit_dna: Option<serde_json::Value>,
    #[serde(default, rename = "shotIndex", skip_serializing_if = "Option::is_none")]
    pub shot_index: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcripts: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sequences: Option<serde_json::Value>,
    #[serde(
        default,
        rename = "sequenceName",
        skip_serializing_if = "Option::is_none"
    )]
    pub sequence_name: Option<String>,
    pub assets: Vec<Asset>,
    pub tracks: Vec<Track>,
    pub markers: Vec<Marker>,
    pub transitions: Vec<Transition>,
}
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 90
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
pub fn color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
}
impl Project {
    pub fn end(&self) -> i64 {
        self.tracks
            .iter()
            .flat_map(|t| &t.clips)
            .map(|c| c.start + c.duration)
            .max()
            .unwrap_or(0)
    }
    pub fn validate(&self) -> Result<(), String> {
        self.validate_depth(0)
    }
    fn validate_depth(&self, depth: usize) -> Result<(), String> {
        if !matches!(
            self.color_space.as_deref(),
            None | Some("srgb" | "pq" | "p3")
        ) {
            return Err("Unsupported color space".into());
        }
        if !self.master.valid() || self.tracks.iter().any(|t| !t.mix.valid()) {
            return Err("Invalid mixer controls".into());
        }
        if depth > 16 {
            return Err("Compound nesting exceeds 16 levels".into());
        }
        if !matches!(
            (self.version, self.schema_version),
            (2, None) | (3, Some(4))
        ) || !(1.0..=240.0).contains(&self.fps)
            || (self.aspect == "custom"
                && (!(2..=8192).contains(&self.width) || !(2..=8192).contains(&self.height)))
            || !["16:9", "9:16", "1:1", "4:3", "custom"].contains(&self.aspect.as_str())
            || self.name.trim().is_empty()
            || self.name.len() > 500
            || self.tracks.len() > 64
        {
            return Err("Unsupported project settings".into());
        }
        if depth == 0
            && !["visual", "audio"]
                .iter()
                .all(|k| self.tracks.iter().any(|t| t.kind == *k))
        {
            return Err("Keep at least one visual and one audio track".into());
        }
        let mut ids = HashSet::new();
        let mut check = |s: &str| valid_id(s) && ids.insert(s.to_owned());
        for a in &self.assets {
            if !check(&a.id)
                || !["audio", "video", "image"].contains(&a.kind.as_str())
                || a.duration_sec < 0.0
                || a.duration_sec > 86400.0
            {
                return Err("Invalid asset".into());
            }
        }
        for m in &self.markers {
            if !check(&m.id) || m.frame < 0 || !color(&m.color) {
                return Err("Invalid sequence marker".into());
            }
        }
        for t in &self.tracks {
            if !check(&t.id) || !["visual", "audio"].contains(&t.kind.as_str()) {
                return Err("Invalid track".into());
            }
            let mut ordered = t.clips.iter().collect::<Vec<_>>();
            ordered.sort_by_key(|c| c.start);
            let mut end = 0;
            for c in ordered {
                if !check(&c.id)
                    || !matches!(
                        c.interpolation.as_deref(),
                        None | Some("nearest" | "blend" | "flow")
                    )
                    || c.isolation.is_some_and(|x| !(0.0..=1.).contains(&x))
                    || c.start < end
                    || !(1..=648000).contains(&c.duration)
                    || c.start > 648000 - c.duration
                    || !(0.25..=4.0).contains(&c.speed)
                    || !(0.05..=8.0).contains(&c.scale)
                    || !(0.0..=1.0).contains(&c.intensity)
                    || c.adjustment
                        && (t.kind != "visual"
                            || c.text.is_some()
                            || c.asset_id.is_some()
                            || c.compound.is_some())
                    || !(0.0..=1.0).contains(&c.opacity)
                    || !(-8.0..=9.0).contains(&c.x)
                    || !(-8.0..=9.0).contains(&c.y)
                    || !(8.0..=300.0).contains(&c.font_size)
                    || !(-60.0..=24.0).contains(&c.gain_db)
                    || !(-1.0..=1.0).contains(&c.pan)
                    || !(-3.0..=3.0).contains(&c.exposure)
                    || !(0.0..=3.0).contains(&c.contrast)
                    || !(0.0..=3.0).contains(&c.saturation)
                    || !(-1.0..=1.0).contains(&c.temperature)
                    || !["stereo", "mono", "leftFromRight", "rightFromLeft"]
                        .contains(&c.fill.as_str())
                    || !color(&c.color)
                    || !c.title_style.valid()
                    || c.source_in < 0.0
                    || c.source_in > 86400.
                    || c.fade_in < 0
                    || c.fade_out < 0
                    || c.fade_in > c.duration
                    || c.fade_out > c.duration
                {
                    return Err(format!("Invalid clip timing or controls: {}", c.name));
                }
                if let Some(slot) = &c.placeholder {
                    if slot.index == 0
                        || slot.label.trim().is_empty()
                        || slot.label.len() > 160
                        || slot.motion.len() > 40
                        || slot.framing.len() > 80
                        || !(0.0..=1.).contains(&slot.energy)
                        || t.kind != "visual"
                        || c.text.is_some()
                        || c.asset_id.is_some()
                        || c.adjustment
                        || c.compound.is_some()
                    {
                        return Err("Invalid template placeholder".into());
                    }
                }
                if let Some(s) = &c.shape {
                    if !s.valid()
                        || t.kind != "visual"
                        || c.text.is_some()
                        || c.asset_id.is_some()
                        || c.compound.is_some()
                        || c.adjustment
                        || c.placeholder.is_some()
                    {
                        return Err("Invalid vector layer".into());
                    }
                }
                end = c.start + c.duration;
                if let Some(id) = &c.asset_id {
                    let a = self
                        .assets
                        .iter()
                        .find(|a| &a.id == id)
                        .ok_or("Missing asset")?;
                    if (t.kind == "audio" && !a.has_audio)
                        || (t.kind == "visual" && a.kind == "audio")
                        || c.text.is_some()
                        || (a.kind != "image"
                            && c.source_in
                                + crate::seconds(crate::shift(c.duration, self.fps, c.speed))
                                > a.duration_sec + 0.001)
                    {
                        return Err("Incompatible media or source range".into());
                    }
                } else if let Some(group) = &c.compound {
                    if t.kind != "visual" || c.text.is_some() || c.speed != 1. || c.reverse {
                        return Err("Invalid compound".into());
                    }
                    let nested = Project {
                        tracks: group.tracks.clone(),
                        transitions: group.transitions.clone(),
                        markers: group.markers.clone(),
                        ..self.clone()
                    };
                    nested.validate_depth(depth + 1)?;
                    if (c.source_in * self.fps).round() as i64 + c.duration > nested.end() {
                        return Err("Compound exceeds its content".into());
                    }
                } else if t.kind != "visual"
                    || !c.adjustment
                        && c.shape.is_none()
                        && c.placeholder.is_none()
                        && c.text.as_ref().is_none_or(|s| s.chars().count() > 2000)
                {
                    return Err("Missing visual content".into());
                }
                let mut last = -1;
                for k in &c.keys {
                    if k.frame <= last || k.frame >= c.duration || !(-60.0..=24.0).contains(&k.db) {
                        return Err("Invalid gain keyframe".into());
                    }
                    last = k.frame
                }
                if !crate::curves::valid(c) {
                    return Err("Invalid animation curve".into());
                }
                if c.motion.windows(2).any(|w| w[1].frame <= w[0].frame)
                    || c.motion.iter().any(|k| {
                        k.frame < 0
                            || k.frame >= c.duration
                            || !(-1.0..=2.0).contains(&k.x)
                            || !(-1.0..=2.0).contains(&k.y)
                            || !(0.05..=8.).contains(&k.scale)
                            || !(-360.0..=360.).contains(&k.rotation)
                    })
                {
                    return Err("Invalid transform keyframe".into());
                }
                if c.beat_marks.windows(2).any(|w| w[0].frame >= w[1].frame)
                    || c.beat_marks.iter().any(|m| {
                        !(0.0..=1.0).contains(&m.strength)
                            || c.beats.binary_search(&m.frame).is_err()
                    })
                    || c.beats.windows(2).any(|w| w[1] <= w[0])
                    || c.beats.iter().any(|k| *k < 0 || *k >= c.duration)
                {
                    return Err("Invalid beat positions".into());
                }
                for m in &c.markers {
                    if !check(&m.id) || m.frame < 0 || m.frame >= c.duration || !color(&m.color) {
                        return Err("Invalid clip marker".into());
                    }
                }
            }
        }
        let mut seams = HashSet::new();
        for tr in &self.transitions {
            if !check(&tr.id) || !seams.insert(&tr.left) {
                return Err("Duplicate transition".into());
            }
            let (track, left) = self
                .tracks
                .iter()
                .find_map(|t| t.clips.iter().find(|c| c.id == tr.left).map(|c| (t, c)))
                .ok_or("Missing transition clip")?;
            let right = track
                .clips
                .iter()
                .find(|c| c.id == tr.right)
                .ok_or("Transition must join clips on one track")?;
            if left.start + left.duration != right.start
                || tr.duration < 2
                || tr.duration > 2 * self.fps as i64
                || tr.duration > left.duration.min(right.duration)
                || if track.kind == "audio" {
                    !["power", "exponential"].contains(&tr.kind.as_str())
                } else {
                    left.adjustment
                        || right.adjustment
                        || ![
                            "fade",
                            "fadeblack",
                            "fadewhite",
                            "hblur",
                            "flash",
                            "slideleft",
                            "slideright",
                            "slideup",
                            "pushleft",
                            "whip",
                            "wipeleft",
                            "wiperight",
                            "diagonal",
                            "circleopen",
                            "circleclose",
                            "zoomin",
                            "zoomout",
                            "morph",
                        ]
                        .contains(&tr.kind.as_str())
                }
            {
                return Err("Invalid transition seam".into());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Matte {
    pub shape: u8,
    pub invert: bool,
    pub feather: f64,
    pub blend: u8,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
}
impl Matte {
    pub fn valid(&self) -> bool {
        self.shape <= 2
            && self.blend < 12
            && [
                self.x,
                self.y,
                self.feather,
                self.width,
                self.height,
                self.left,
                self.right,
                self.top,
                self.bottom,
            ]
            .into_iter()
            .all(|v| (0.0..=1.).contains(&v))
            && self.width > 0.
            && self.height > 0.
            && self.left + self.right < 1.
            && self.top + self.bottom < 1.
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct EffectUnit {
    pub kind: u8,
    pub enabled: bool,
    pub amount: f32,
    pub radius: f32,
    pub color: [f32; 3],
    pub smooth: f32,
    pub spill: f32,
    pub choke: f32,
}
impl EffectUnit {
    pub fn valid(&self) -> bool {
        ((1..=10).contains(&self.kind) || self.kind == 12)
            && [self.amount, self.smooth, self.spill, self.choke]
                .iter()
                .chain(&self.color)
                .all(|n| (0.0..=1.).contains(n))
            && (0.0..=64.).contains(&self.radius)
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct PenPath {
    pub points: Vec<[f64; 4]>,
    pub invert: bool,
    pub feather: f32,
    pub expansion: f32,
}
impl PenPath {
    pub fn valid(&self) -> bool {
        self.points.len() <= 32
            && self.points.iter().flatten().all(|v| v.abs() <= 4.)
            && (0.0..=0.5).contains(&self.feather)
            && self.expansion.abs() <= 0.5
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Modulator {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bass: Vec<f32>,
    #[serde(default, rename = "bassStart", skip_serializing_if = "Option::is_none")]
    pub bass_start: Option<f64>,
    pub audio: String,
    pub source: String,
    pub target: String,
    pub threshold: f32,
    pub amount: f32,
    pub attack: f32,
    pub decay: f32,
}
impl Modulator {
    pub fn valid(&self) -> bool {
        self.bass.len() <= 60001
            && self.bass.iter().all(|v| (0.0..=1.).contains(v))
            && self.bass_start.is_none_or(|v| v.is_finite() && v >= 0.)
            && matches!(
                self.source.as_str(),
                "rms" | "kick" | "snare" | "hat" | "sub"
            )
            && matches!(
                self.target.as_str(),
                "scale" | "shake" | "bloom" | "aberration" | "exposure" | "blur" | "halation"
            )
            && (0.0..=1.).contains(&self.threshold)
            && (0.0..=100.).contains(&self.amount)
            && (0.0..=500.).contains(&self.attack)
            && (0.0..=2000.).contains(&self.decay)
    }
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct VectorShape {
    pub kind: String,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
    pub stroke: f64,
    pub outline: String,
    pub shadow: f64,
}
impl VectorShape {
    pub const TYPES: [&'static str; 6] = [
        "rectangle",
        "roundedRect",
        "ellipse",
        "line",
        "arrow",
        "pill",
    ];
    fn valid(&self) -> bool {
        Self::TYPES.contains(&self.kind.as_str())
            && [self.width, self.height]
                .iter()
                .all(|v| (0.001..=1.).contains(v))
            && (0.0..=1.).contains(&self.shadow)
            && (0.0..=512.).contains(&self.radius)
            && (0.0..=96.).contains(&self.stroke)
            && self.outline.len() == 7
            && self.outline.starts_with('#')
            && self.outline[1..].bytes().all(|b| b.is_ascii_hexdigit())
    }
    pub fn descriptor(&self, c: &Clip, frame: f64, w: u32, h: u32) -> Vec<u8> {
        let val = |key: &str, v: f64| crate::curves::value(c, key, frame, v) as f32;
        let k = h as f32 / 1080.;
        let mut data = vec![
            Self::TYPES
                .iter()
                .position(|&t| t == self.kind)
                .unwrap_or(0) as f32,
            w as f32 * val("shapeWidth", self.width).clamp(0.001, 1.) * 0.5,
            h as f32 * val("shapeHeight", self.height).clamp(0.001, 1.) * 0.5,
            val("radius", self.radius).clamp(0., 512.) * k,
            val("stroke", self.stroke).clamp(0., 96.) * k,
            val("shadow", self.shadow).clamp(0., 1.),
        ];
        for color in [&c.color, &self.outline] {
            let rgb = u32::from_str_radix(color.trim_start_matches('#'), 16).unwrap_or(0);
            for off in [16, 8, 0] {
                data.push(((rgb >> off) & 255) as f32 / 255.)
            }
        }
        data.into_iter().flat_map(f32::to_le_bytes).collect()
    }
}

impl Clip {
    // Before 0.15, this field only remembered the copy dialog's settings.
    pub fn voice_params(&self) -> Option<[f64; 4]> {
        let v = self.voice_master.as_ref()?;
        if !v.get("live")?.as_bool()? {
            return None;
        }
        Some([
            v.get("hz")?.as_f64()?.clamp(30., 16000.),
            v.get("q")?.as_f64()?.clamp(0.1, 12.),
            v.get("gain")?.as_f64()?.clamp(-18., 18.),
            v.get("threshold")?.as_f64()?.clamp(-60., 0.),
        ])
    }
}
