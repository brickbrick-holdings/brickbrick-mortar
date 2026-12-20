use crate::model::Clip;
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Key {
    pub frame: i64,
    pub value: f64,
    pub mode: String,
    #[serde(default)]
    pub incoming: Option<[f64; 2]>,
    #[serde(default)]
    pub outgoing: Option<[f64; 2]>,
}
impl Key {
    pub fn auto(frame: i64, value: f64) -> Self {
        Self {
            frame,
            value,
            mode: "Auto Bezier".into(),
            incoming: None,
            outgoing: None,
        }
    }
}
pub fn valid(c: &Clip) -> bool {
    c.modulators.len() <= 7
        && c.modulators.iter().all(|m| m.valid())
        && c.pen.as_ref().is_none_or(|v| v.valid())
        && c.effects.len() <= 11
        && c.effects.iter().all(|v| v.valid())
        && (0.0..=100.).contains(&c.blur)
        && c.color_curves.as_ref().is_none_or(|v| v.valid())
        && c.matte.as_ref().is_none_or(|m| m.valid())
        && c.wheels
            .is_none_or(|w| w.iter().flatten().all(|v| v.abs() <= 1.))
        && c.curves.iter().all(|(name, keys)| {
            (name
                .strip_prefix("pen")
                .and_then(|v| v.parse::<usize>().ok())
                .is_some_and(|v| v < 128)
                || matches!(
                    name.as_str(),
                    "x" | "y"
                        | "shapeWidth"
                        | "shapeHeight"
                        | "radius"
                        | "stroke"
                        | "shadow"
                        | "gain"
                        | "rotation"
                        | "scale"
                        | "stretchY"
                        | "opacity"
                        | "speed"
                        | "exposure"
                        | "contrast"
                        | "temperature"
                        | "saturation"
                        | "liftY"
                        | "gammaY"
                        | "gainY"
                        | "blur"
                        | "intensity"
                        | "feather"
                        | "maskX"
                        | "maskY"
                        | "maskWidth"
                        | "maskHeight"
                        | "cropLeft"
                        | "cropRight"
                        | "cropTop"
                        | "cropBottom"
                        | "fx1"
                        | "fx2"
                        | "fx3"
                        | "fx4"
                        | "fx5"
                        | "fx6"
                        | "fx7"
                        | "fx8"
                        | "fx9"
                        | "fx10"
                        | "fx12"
                        | "mosaicX"
                        | "mosaicY"
                        | "mosaicSize"
                ))
                && keys.len() <= 4096
                && keys.windows(2).all(|w| w[0].frame < w[1].frame)
                && keys.iter().all(|k| {
                    k.frame >= 0
                        && k.value.abs() <= 100000.
                        && match name.as_str() {
                            "liftY" | "gammaY" | "gainY" => k.value.abs() <= 1.,
                            "gain" => k.value.abs() <= 80.,
                            "blur" => (0.0..=100.).contains(&k.value),
                            "maskX" | "maskY" | "feather" | "mosaicX" | "mosaicY"
                            | "mosaicSize" => (0.0..=1.).contains(&k.value),
                            "maskWidth" | "maskHeight" => (0.001..=1.).contains(&k.value),
                            _ => true,
                        }
                        && (!matches!(name.as_str(), "scale" | "stretchY")
                            || (0.05..=8.).contains(&k.value))
                        && (name != "speed" || (0.05..=16.).contains(&k.value))
                        && matches!(
                            k.mode.as_str(),
                            "Linear"
                                | "Hold"
                                | "Ease In"
                                | "Ease Out"
                                | "Auto Bezier"
                                | "Continuous Bezier"
                        )
                        && k.incoming
                            .iter()
                            .chain(k.outgoing.iter())
                            .all(|v| (0.001..=0.5).contains(&v[0]) && v[1].abs() < 100000.)
                })
        })
}
fn cubic(v: [f64; 4], u: f64) -> (f64, f64) {
    let [a, b, c, d] = v;
    let t = 1. - u;
    (
        a * t * t * t + 3. * b * t * t * u + 3. * c * t * u * u + d * u * u * u,
        3. * ((b - a) * t * t + 2. * (c - b) * u * t + (d - c) * u * u),
    )
}
fn span(a: &Key, b: &Key, t: f64) -> (f64, f64) {
    let n = (b.frame - a.frame) as f64;
    let x = t / n;
    let d = b.value - a.value;
    match a.mode.as_str() {
        "Hold" => return (a.value, 0.),
        "Linear" => return (a.value + x * d, d / n),
        "Ease In" => return (a.value + x * x * d, 2. * x * d / n),
        "Ease Out" => return (b.value - (1. - x).powi(2) * d, 2. * (1. - x) * d / n),
        "Auto Bezier" => {
            return (
                a.value + x * x * (3. - 2. * x) * d,
                6. * x * (1. - x) * d / n,
            )
        }
        _ => {}
    }
    let [l, p] = a.outgoing.unwrap_or([0.333333, 0.]);
    let [r, q] = b.incoming.unwrap_or([0.333333, 0.]);
    let xs = [0., l, 1. - r, 1.];
    let mut u = x;
    for _ in 0..8 {
        let (v, g) = cubic(xs, u);
        u = (u - (v - x) / g.max(1e-7)).clamp(0., 1.)
    }
    let (v, g) = cubic([a.value, a.value + p, b.value + q, b.value], u);
    (v, g / (n * cubic(xs, u).1.max(1e-7)))
}
pub fn at(keys: &[Key], frame: f64, default: f64) -> (f64, f64) {
    if keys.is_empty() {
        return (default, 0.);
    }
    let i = keys.partition_point(|k| k.frame as f64 <= frame);
    if i == 0 || i == keys.len() {
        return (keys[i.saturating_sub(1)].value, 0.);
    }
    span(&keys[i - 1], &keys[i], frame - keys[i - 1].frame as f64)
}
pub fn value(c: &Clip, name: &str, t: f64, default: f64) -> f64 {
    c.curves
        .get(name)
        .map(|k| at(k, t, default).0)
        .unwrap_or(default)
}
/// Trapezoidal integration at native frame boundaries. Maintain the source out point.
pub struct Clock {
    samples: Vec<f64>,
    rate: f64,
}
impl Clock {
    pub fn new(c: &Clip) -> Self {
        let mut samples = vec![];
        if let Some(v) = c.curves.get("speed").filter(|v| !v.is_empty()) {
            let mut sum = 0.;
            samples.push(sum);
            let mut last = at(v, 0., 1.).0.clamp(0.05, 16.);
            for f in 1..=c.duration {
                let next = at(v, f as f64, 1.).0.clamp(0.05, 16.);
                sum += 0.5 * (next + last);
                last = next;
                samples.push(sum);
            }
            for v in &mut samples {
                *v *= c.duration as f64 / sum
            }
        }
        Self {
            samples,
            rate: c.speed,
        }
    }
    pub fn source(&self, t: f64) -> f64 {
        if self.samples.is_empty() {
            return t * self.rate;
        }
        let i = (t as usize).min(self.samples.len() - 1);
        (self.samples[i]
            + (self.samples[(i + 1).min(self.samples.len() - 1)] - self.samples[i]) * t.fract())
            * self.rate
    }
}
#[test]
fn velocity() {
    let mut k = [Key::auto(0, 0.), Key::auto(10, 1.)];
    assert_eq!(at(&k, 5., 0.), (0.5, 0.15));
    k[0].mode = "Continuous Bezier".into();
    k[0].outgoing = Some([0.2, 0.5]);
    k[1].incoming = Some([0.2, -0.5]);
    let d = (at(&k, 5.001, 0.).0 - at(&k, 4.999, 0.).0) / 0.002;
    assert!((d - at(&k, 5., 0.).1).abs() < 0.0001)
}
