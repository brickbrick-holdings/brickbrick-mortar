//! Interleaved stereo processing at the editor mix rate of 48 kHz.
use crate::model::Mix;
#[path = "../../mortar-codecs/src/rack.rs"]
pub mod rack;
#[derive(Default)]
pub struct Strip {
    kernel: rack::Rack,
    previous: Option<[f32; rack::N]>,
}
impl Strip {
    pub fn process(&mut self, audio: &mut [f32], s: &Mix) {
        self.process_at(audio, s, 0.)
    }
    pub fn process_at(&mut self, audio: &mut [f32], s: &Mix, frame: f64) {
        if s.neutral() {
            if self.previous.is_some() {
                *self = Self::default()
            }
            return;
        }
        let mut p = [0.; rack::N];
        let db = s.db
            + s.curves.get("gain").map_or(0., |keys| {
                crate::curves::at(keys, frame, 0.).0.clamp(-80., 24.) as f32
            });
        p[..10].copy_from_slice(&[
            db,
            s.pan,
            s.mute as u8 as f32,
            s.eq as u8 as f32,
            s.compressor as u8 as f32,
            s.dynamics as u8 as f32,
            s.limiter as u8 as f32,
            s.room,
            s.delay,
            s.bpm,
        ]);
        for (i, b) in s.bands.iter().enumerate() {
            p[10 + i * 3..13 + i * 3].copy_from_slice(b)
        }
        if self.previous != Some(p) {
            self.kernel.configure(p);
            self.previous = Some(p)
        }
        self.kernel.process(audio)
    }
}
#[test]
fn gain_pan_mute_and_dc_rejection() {
    let mut fx = Strip::default();
    let mut v = vec![1.; 9600];
    let mut m = Mix {
        pan: -1.,
        db: -6.,
        ..Mix::default()
    };
    fx.process(&mut v, &m);
    assert!((v[0] - 0.501187).abs() < 0.0001);
    assert_eq!(v[1], 0.);
    m.db = 0.;
    m.pan = 0.;
    m.eq = true;
    fx.process(&mut v, &m);
    assert!(v[9598].abs() < 0.001);
    m.eq = false;
    m.compressor = true;
    v.fill(1.);
    fx.process(&mut v, &m);
    assert!((v[1] - 0.39685).abs() < 0.0001);
    m.mute = true;
    fx.process(&mut v, &m);
    assert!(v.iter().all(|&x| x == 0.));
}
