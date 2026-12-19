use super::*;
#[test]
fn percussion_spectrum_and_onset_time() {
    let mut d = Onsets::default();
    let mut seed = 7u32;
    for i in 0..96000 {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let noise = seed as f32 / u32::MAX as f32 - 0.5;
        let t = i as f32 / 48000.;
        let sine = |f: f32| (std::f32::consts::TAU * f * t).sin();
        let sample = if (i % 24000 - 9600i32).abs() < 1800 {
            match i / 24000 {
                0 => sine(74.),
                1 => sine(270.) * 0.55 + noise,
                2 => sine(10500.),
                _ => 0.,
            }
        } else {
            0.
        };
        d.push(sample);
    }
    let marks = d.finish();
    assert_eq!(
        marks.iter().map(|m| m.kind).collect::<Vec<_>>(),
        [Drum::Kick, Drum::Snare, Drum::Hat]
    );
    for (i, m) in marks.iter().enumerate() {
        assert!((m.seconds - (0.1625 + i as f64 * 0.5)).abs() < 0.026);
        assert!((0.0..=1.).contains(&m.strength));
    }
}
#[test]
fn repeated_multi_band_bar_accents() {
    let mut d = Onsets::default();
    for i in 0..480000 {
        let t = i as f32 / 48000.;
        let wave = |f: f32| (std::f32::consts::TAU * f * t).sin();
        d.push(if (i % 24000) < 3600 {
            wave(79.)
                + if i % 96000 < 3600 {
                    wave(300.) + wave(9900.)
                } else {
                    0.
                }
        } else {
            0.
        });
    }
    let hits = d.finish();
    assert_eq!(hits.iter().filter(|m| m.kind == Drum::Accent).count(), 5);
    assert_eq!(hits.len(), 20);
}
