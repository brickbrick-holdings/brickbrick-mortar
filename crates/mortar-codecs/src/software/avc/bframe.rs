//! One non-reference B picture between two anchors. A closed GOP never
//! references across a cut. Frame numbers count references, POC counts time.
use super::{me, rc, transform, write_coeff, Bits, Mb, Quality, Stream, P_CBP};
impl Stream {
    pub fn can_delay(&self) -> bool {
        matches!(self.quality, Quality::High | Quality::Archival)
            && self.age > 0
            && self.age + self.reordered + 1 < self.interval()
    }
    pub fn pair(&mut self, middle: &[u8], next: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
        if !self.can_delay() {
            return None;
        }
        let input = std::mem::take(&mut self.input);
        let mid = self.unpack(middle, input);
        let end = self.unpack(next, Vec::new());
        let cut = |s: &[Mb], p: &[Mb]| rc::analyze(s, p, &mut 0., self.quality).1;
        if cut(&mid, &self.previous_input) || cut(&end, &mid) || cut(&end, &self.previous_input) {
            self.input = mid;
            return None;
        }
        self.input = end;
        self.paired = true;
        self.reordered += 1;
        let (anchor, key) = self.encode(next);
        self.paired = false;
        debug_assert!(!key);
        let w = self.w.div_ceil(16);
        let mut picture = Vec::new();
        let q = (self.quality.crf() + 1 + (self.pressure * 0.8).round() as usize).min(42);
        for (i, row) in mid.chunks(w * 8).enumerate() {
            let data = self.b_slice(row, i * w * 8, w, q);
            picture.extend((data.len() as u32).to_be_bytes());
            picture.extend(data);
        }
        Some((anchor, picture))
    }
    fn b_slice(&self, src: &[Mb], first: usize, w: usize, q: usize) -> Vec<u8> {
        let mut bits = Bits::default();
        bits.ue(first);
        bits.ue(1);
        bits.ue(0);
        bits.push(self.age, 8);
        bits.push((self.age + self.reordered - 2) * 2, 10);
        bits.push(1, 1); // spatial direct
        bits.push(0, 3); // default reference counts and list ordering
        bits.se(q as i32 - 26);
        bits.ue(0);
        bits.se(0);
        bits.se(0);
        let mut counts = vec![[0; 24]; src.len()];
        let mut skip = 0;
        let mut direct = true;
        for (i, m) in src.iter().enumerate() {
            let k = first + i;
            let (x, y) = (k % w * 16, k / w * 16);
            let past = me::copy(&self.prior, x, y, [0; 2]);
            let future = me::copy(&self.planes, x, y, [0; 2]);
            let both =
                std::array::from_fn(|j| ((past[j] as u16 + future[j] as u16 + 1) >> 1) as u8);
            let bi = me::sad(m, &both);
            let a = me::sad(m, &past);
            let b = me::sad(m, &future);
            // Until the first unidirectional block both spatial predictors
            // necessarily refer to index 0 and have zero displacement.
            let (kind, mut pred) = if bi <= a.min(b) + 32 {
                (if direct { 0 } else { 3 }, both)
            } else if a < b {
                (1, past)
            } else {
                (2, future)
            };
            direct &= kind == 0;
            let v = transform::residual(m, &mut pred, q, false);
            if kind == 0 && v.cbp == 0 {
                skip += 1;
                continue;
            }
            bits.ue(skip);
            skip = 0;
            bits.ue(kind);
            for _ in 0..kind.count_ones() {
                bits.se(0);
                bits.se(0);
            }
            bits.ue(P_CBP.iter().position(|&x| x == v.cbp).unwrap());
            if v.cbp != 0 {
                bits.se(0);
                write_coeff(&mut bits, &v, &mut counts, i, w, false);
            }
        }
        if skip != 0 {
            bits.ue(skip)
        }
        bits.rbsp(0x01)
    }
}
