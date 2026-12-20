// 48 kHz stereo. Preserve filter state across decoder packets. Two
// cascaded 20-80 Hz stages reject DC and upper harmonics before RMS.
#[derive(Default)]
pub struct Bass {
    state: [[f32; 4]; 2],
    energy: f32,
    count: usize,
    values: Vec<f32>,
}
impl Bass {
    pub fn push(&mut self, samples: &[f32]) {
        let a = 1. - (-std::f32::consts::TAU * 20. / 48000.).exp();
        let b = 1. - (-std::f32::consts::TAU * 80. / 48000.).exp();
        for pair in samples.chunks_exact(2) {
            for (input, st) in pair.iter().zip(&mut self.state) {
                let mut v = *input;
                for j in [0, 2] {
                    st[j] += a * (v - st[j]);
                    st[j + 1] += b * (v - st[j] - st[j + 1]);
                    v = st[j + 1];
                }
                self.energy += v * v;
            }
            self.count += 1;
            if self.count == 480 {
                self.flush();
            }
        }
    }
    fn flush(&mut self) {
        if self.count > 0 {
            self.values
                .push((self.energy / (self.count * 2) as f32).sqrt());
            self.energy = 0.;
            self.count = 0;
        }
    }
    pub fn finish(mut self) -> Vec<f32> {
        self.flush();
        let peak = self.values.iter().copied().fold(0.08f32, f32::max);
        self.values.iter_mut().for_each(|x| *x /= peak);
        self.values
    }
}
#[test]
fn bass_envelope_is_packet_independent_and_rejects_treble() {
    let samples = (0..48000)
        .flat_map(|i| {
            let hz = if i < 24000 { 45. } else { 1500. };
            let x = (std::f32::consts::TAU * i as f32 * hz / 48000.).sin();
            [x, -x]
        })
        .collect::<Vec<_>>();
    let mut one = Bass::default();
    one.push(&samples);
    let mut many = Bass::default();
    for block in samples.chunks(602) {
        many.push(block)
    }
    let a = one.finish();
    assert_eq!(a, many.finish());
    assert_eq!(a.len(), 100);
    assert!(a[10..45].iter().copied().fold(0.0f32, f32::max) > 0.85);
    assert!(a[60..].iter().all(|v| *v < 0.02));
}
