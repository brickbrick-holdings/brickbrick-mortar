//! Local low-resolution motion analysis. Positions are always project ticks.
use serde_json::{json, Value};
const W: usize = 64;
const H: usize = 36;
pub type Luma = [u8; W * H];
pub fn motion(a: &Luma, b: &Luma) -> (&'static str, f64) {
    let mut votes = [0u32; 5];
    let mut energy = 0.;
    for y in (6..H - 6).step_by(6) {
        for x in (7..W - 7).step_by(6) {
            let mut best = (u32::MAX, 0isize, 0isize);
            for dy in -3isize..=3 {
                for dx in -4isize..=4 {
                    let mut sum = (dx.abs() + dy.abs()) as u32 * 5;
                    for j in -2..=2 {
                        for i in -2..=2 {
                            let k = (y as isize + j) * W as isize + x as isize + i;
                            sum += a[k as usize].abs_diff(b[(k + dy * W as isize + dx) as usize])
                                as u32;
                        }
                    }
                    if sum < best.0 {
                        best = (sum, dx, dy)
                    }
                }
            }
            let (_, dx, dy) = best;
            let radial = dx * (x as isize - 32) + dy * (y as isize - 18);
            if dx == 0 && dy == 0 {
                votes[0] += 1
            } else {
                if dx != 0 {
                    votes[if dx < 0 { 1 } else { 2 }] += 1
                }
                if radial.abs() > 6 {
                    votes[if radial > 0 { 3 } else { 4 }] += 1
                }
            }
            energy += (dx as f64).hypot(dy as f64);
        }
    }
    let i = (0..5).max_by_key(|i| votes[*i]).unwrap();
    (
        ["static", "left", "right", "zoom-in", "zoom-out"][i],
        energy / (36. * 5.),
    )
}
pub fn detect(
    duration: f64,
    fps: f64,
    mut fetch: impl FnMut(f64) -> Result<Luma, String>,
) -> Result<Vec<Value>, String> {
    if !(0.001..=86400.).contains(&duration) || !(1.0..=240.).contains(&fps) {
        return Err("Invalid scene range".into());
    }
    let mut shots = vec![];
    let mut first_energy = 0.;
    let mut last_energy = 0.;
    let light = |v: &Luma| v.iter().map(|&v| v as f64).sum::<f64>() / (W * H) as f64;
    let mut low_run = 0;
    let mut high_run = 0;
    let mut prev = fetch(0.)?;
    let (mut start, mut count, mut sum) = (0i64, 0, 0.);
    let (mut incoming, mut outgoing) = ("static", "static");
    let len = (duration * fps).floor() as i64;
    let ticks = mortar_engine::frame_ticks(fps);
    let every = ((fps / 8.).round() as i64).max(1);
    for i in 1..=len {
        let last = i == len;
        let cur = if last { prev } else { fetch(i as f64 / fps)? };
        let diff = prev
            .iter()
            .zip(cur)
            .map(|(a, b)| a.abs_diff(b) as usize)
            .sum::<usize>() as f64
            / (W * H) as f64;
        let luma = light(&prev);
        if luma < 30. {
            low_run += 1
        } else {
            low_run = 0
        }
        if luma > 224. {
            high_run += 1
        } else {
            high_run = 0
        }
        if last || diff > 43. && i - start >= (fps * 0.15).round() as i64 {
            let transition = if last {
                ""
            } else if high_run > 0 || light(&cur) > 232. {
                "flash"
            } else if low_run > 0 || light(&cur) < 20. {
                "fade"
            } else if matches!(outgoing, "left" | "right") && last_energy > 0.22 {
                "whip"
            } else {
                ""
            };
            let ramp = if count >= 3 {
                last_energy - first_energy
            } else {
                0.
            };
            shots.push(json!({"start":start*ticks,"end":i*ticks,"incoming":incoming,"outgoing":outgoing,"energy":sum/count.max(1)as f64,"transition":transition,"ramp":ramp}));
            low_run = 0;
            high_run = 0;
            first_energy = 0.;
            last_energy = 0.;
            start = i;
            count = 0;
            sum = 0.;
            incoming = "static";
            outgoing = "static";
        } else if i - start <= 2 || i % every == 0 {
            let (dir, e) = motion(&prev, &cur);
            if count == 0 {
                first_energy = e;
                incoming = dir
            }
            last_energy = e;
            outgoing = dir;
            count += 1;
            sum += e;
        }
        prev = cur;
    }
    Ok(shots)
}
pub fn order(items: &mut [Value]) {
    items.sort_by(|a, b| score(b).total_cmp(&score(a)));
    for i in 1..items.len() {
        let target = &items[i - 1]["outgoing"];
        if let Some(j) = (i..items.len()).find(|&j| items[j]["incoming"] == *target) {
            items.swap(i, j)
        }
    }
}
fn score(v: &Value) -> f64 {
    v["energy"].as_f64().unwrap_or_default()
        + v["quality_score"].as_f64().unwrap_or(0.5).clamp(0., 1.)
}
#[test]
fn motion_and_segments() {
    let a: Luma = std::array::from_fn(|i| ((i * 131 + i * i / 123) % 253) as u8);
    let b: Luma = std::array::from_fn(|i| a[i.saturating_sub(2)]);
    assert_eq!(motion(&a, &b).0, "right");
    assert_eq!(motion(&b, &a).0, "left");
    let shots = detect(2., 30., |t| Ok([if t < 1. { 10 } else { 235 }; W * H])).unwrap();
    assert_eq!(shots.len(), 2);
    assert_eq!(shots[0]["end"], mortar_engine::TPS);
    assert_eq!(shots[0]["end"], shots[1]["start"]);
    let mut items = [
        json!({"energy":0.8,"outgoing":"left"}),
        json!({"energy":0.5,"incoming":"right"}),
        json!({"energy":0.2,"incoming":"left"}),
    ];
    order(&mut items);
    assert_eq!(items[1]["incoming"], "left");
}
