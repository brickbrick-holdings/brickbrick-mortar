use super::Bits;
pub struct Stream {
    pub w: usize,
    pub h: usize,
}
impl Stream {
    pub fn config(&self) -> Vec<u8> {
        let mut s = Bits::default();
        s.push(66, 8);
        s.push(0xc0, 8);
        s.push(52, 8);
        s.ue(0);
        s.ue(1); // 5 bit frame_num
        s.ue(2);
        s.ue(1);
        s.push(0, 1);
        s.ue(self.w.div_ceil(16) - 1);
        s.ue(self.h.div_ceil(16) - 1);
        s.push(3, 2);
        let crop = (self.w | self.h) % 16 != 0;
        s.push(crop as usize, 1);
        if crop {
            s.ue(0);
            s.ue((16 - self.w % 16) % 16 / 2);
            s.ue(0);
            s.ue((16 - self.h % 16) % 16 / 2)
        }
        s.push(0, 1);
        let s = s.rbsp(0x67);
        let mut p = Bits::default();
        p.ue(0);
        p.ue(0);
        p.push(0, 2);
        p.ue(0);
        p.ue(0);
        p.ue(0);
        p.push(0, 3);
        p.ue(0);
        p.ue(0);
        p.ue(0);
        p.push(4, 3);
        let p = p.rbsp(0x68);
        let mut data = vec![1, s[1], s[2], s[3], 255, 225, 0, s.len() as u8];
        data.extend(s);
        data.extend([1, 0, p.len() as u8]);
        data.extend(p);
        data
    }
    fn same(&self, x: usize, y: usize, a: &[u8], b: &[u8]) -> bool {
        let n = (self.w - x).min(16);
        (0..16.min(self.h - y)).all(|j| {
            let k = (y + j) * self.w + x;
            let c = self.w * self.h + (y + j) / 2 * self.w + x;
            a[k..k + n] == b[k..k + n] && (j % 2 != 0 || a[c..c + n] == b[c..c + n])
        })
    }
    pub fn slice(&self, data: &[u8], prev: &[u8], i: usize) -> Vec<u8> {
        let mut b = Bits::default();
        let idr = i % 30 == 0;
        b.ue(0);
        b.ue(if idr { 2 } else { 0 });
        b.ue(0);
        b.push(i % 30, 5);
        if idr {
            b.ue((i / 30) % 2);
            b.push(0, 2)
        } else {
            b.push(0, 3)
        }
        b.ue(0);
        b.ue(1);
        let mut run = 0;
        for y in (0..self.h).step_by(16) {
            for x in (0..self.w).step_by(16) {
                if !idr {
                    if self.same(x, y, data, prev) {
                        run += 1;
                        continue;
                    }
                    b.ue(run);
                    run = 0;
                }
                b.ue(if idr { 25 } else { 30 });
                b.align();
                for j in 0..16 {
                    let k = (y + j).min(self.h - 1) * self.w + x;
                    let n = (self.w - x).min(16);
                    b.data.extend_from_slice(&data[k..k + n]);
                    b.data.resize(b.data.len() + 16 - n, data[k + n - 1]);
                }
                for c in 0..2 {
                    for j in 0..8 {
                        let k = self.w * self.h + (y / 2 + j).min(self.h / 2 - 1) * self.w;
                        for col in 0..8 {
                            b.data.push(data[k + (x + col * 2).min(self.w - 2) + c])
                        }
                    }
                }
                b.len = b.data.len() * 8;
            }
        }
        if run > 0 {
            b.ue(run)
        }
        b.rbsp(if idr { 0x65 } else { 0x41 })
    }
}
