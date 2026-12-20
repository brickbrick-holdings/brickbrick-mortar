//! Mortar AVC encoder. Independent row slices share a reconstructed picture.
use super::Bits;
mod bframe;
mod cabac;
mod cavlc;
mod deblock;
mod intra4;
mod me;
mod predict;
mod rc;
mod transform;
pub use rc::Quality;
type Mb = [u8; 384];
type Counts = [u8; 24];
const P_CBP: [usize; 48] = [
    0, 16, 1, 2, 4, 8, 32, 3, 5, 10, 12, 15, 47, 7, 11, 13, 14, 6, 9, 31, 35, 37, 42, 44, 33, 34,
    36, 40, 39, 43, 45, 46, 17, 18, 20, 24, 19, 21, 26, 28, 23, 27, 29, 30, 22, 25, 38, 41,
];
const ORDER: [usize; 16] = [0, 1, 4, 5, 2, 3, 6, 7, 8, 9, 12, 13, 10, 11, 14, 15];
fn nc(cnt: &[Counts], i: usize, w: usize, k: usize) -> usize {
    let (base, n) = if k < 16 { (0, 4) } else { (k & !3, 2) };
    let a = if (k - base) % n > 0 {
        Some(cnt[i][k - 1])
    } else if i % w != 0 {
        Some(cnt[i - 1][k + n - 1])
    } else {
        None
    };
    let b = if k - base >= n {
        Some(cnt[i][k - n])
    } else if i >= w {
        Some(cnt[i - w][k + n * n - n])
    } else {
        None
    };
    match (a, b) {
        (Some(a), Some(b)) => ((a + b + 1) / 2) as usize,
        _ => a.or(b).unwrap_or(0) as usize,
    }
}
fn write_coeff(
    b: &mut Bits,
    v: &transform::Coeff,
    cnt: &mut [Counts],
    i: usize,
    w: usize,
    idr: bool,
) {
    if idr {
        cavlc::block(b, &v.dc[0], nc(cnt, i, w, 0));
    }
    for (j, k) in ORDER.into_iter().enumerate() {
        if v.cbp & (1 << (j / 4)) != 0 {
            cnt[i][k] = cavlc::block(b, &v.ac[k][idr as usize..], nc(cnt, i, w, k))
        }
    }
    if v.cbp >= 16 {
        for ch in [1, 2] {
            cavlc::block(b, &v.dc[ch][..4], 0);
        }
    }
    if v.cbp >= 32 {
        for k in 16..24 {
            cnt[i][k] = cavlc::block(b, &v.ac[k][1..], nc(cnt, i, w, k))
        }
    }
}
#[derive(Default)]
pub struct Stream {
    pub w: usize,
    pub h: usize,
    fps: f64,
    level: usize,
    pub(crate) keyint: usize,
    age: usize,
    reordered: usize,
    prior: [me::Plane; 3],
    paired: bool,
    id: usize,
    planes: [me::Plane; 3],
    input: Vec<Mb>,
    recon: Vec<Mb>,
    counts: Vec<Counts>,
    vectors: Vec<me::Field>,
    previous_input: Vec<Mb>,
    motion: Vec<me::Field>,
    avg: f64,
    pressure: f64,
    pub quality: Quality,
}
impl Stream {
    pub fn new(w: usize, h: usize, fps: f64) -> Result<Self, String> {
        let fs = w.div_ceil(16) * h.div_ceil(16);
        let rate = fs as f64 * fps;
        let level = if fs <= 8192 && rate <= 245760. {
            41
        } else if fs <= 8704 && rate <= 522240. {
            42
        } else if fs <= 36864 && rate <= 983040. {
            51
        } else if fs <= 36864 && rate <= 2073600. {
            52
        } else {
            return Err("The requested frame rate or size exceeds AVC Level 5.2".into());
        };
        Ok(Self {
            w,
            h,
            fps,
            level,
            ..Default::default()
        })
    }
    fn cabac(&self) -> bool {
        !matches!(self.quality, Quality::Draft)
    }
    pub fn config(&self) -> Vec<u8> {
        let mut s = Bits::default();
        let high = matches!(self.quality, Quality::High | Quality::Archival);
        s.push(if high { 100 } else { 77 }, 8);
        s.push(0, 8);
        s.push(self.level, 8);
        s.ue(0);
        if high {
            s.ue(1); // 4:2:0
            s.ue(0);
            s.ue(0);
            s.push(0, 2);
        }
        s.ue(4);
        s.ue(0);
        s.ue(6);
        s.ue(2);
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
            s.ue((16 - self.h % 16) % 16 / 2);
        }
        s.push(1, 1);
        s.push(1, 3);
        s.push(5, 3);
        s.push(1, 2);
        for _ in 0..3 {
            s.push(if self.h >= 720 { 1 } else { 6 }, 8)
        }
        s.push(0, 6);
        let s = s.rbsp(0x67);
        let mut p = Bits::default();
        p.ue(0);
        p.ue(0);
        p.push(if self.cabac() { 2 } else { 0 }, 2);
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
        if high {
            data.extend([253, 248, 248, 0]);
        }
        data
    }
    fn band(
        &self,
        first: usize,
        src: &[Mb],
        dst: &mut [Mb],
        vectors: &mut [me::Field],
        cnt: &mut [Counts],
        q: usize,
    ) -> Vec<u8> {
        let mut b = Bits::default();
        let idr = self.age == 0;
        b.ue(first);
        b.ue(if idr { 2 } else { 0 });
        b.ue(0);
        b.push(self.age, 8);
        if idr {
            b.ue(self.id & 1)
        }
        b.push((self.age + self.reordered) * 2, 10);
        b.push(0, if idr { 2 } else { 3 });
        if !idr && self.cabac() {
            b.ue(0)
        }
        b.se(q as i32 - 26);
        b.ue(0);
        b.se(0);
        b.se(0);
        let w = self.w.div_ceil(16);
        let mut arith = self
            .cabac()
            .then(|| cabac::Encoder::new(&mut b, if idr { 2 } else { 0 }, q, w));
        let mut skip = 0;
        let mut modes = if idr {
            vec![[2; 16]; src.len()]
        } else {
            Vec::new()
        };
        for (i, m) in src.iter().enumerate() {
            let k = i + first;
            let mut pmv = [0; 2];
            let mut sk = [0; 2];
            let mut intra = idr;
            let mut split = None;
            let (mut recon, luma, chroma) = if idr {
                predict::intra(m, &dst[..i], w)
            } else {
                (pmv, sk) = me::predict(&vectors[..i], w);
                let same = self.previous_input[k] == *m;
                let limit = 240 * ((q as i32 - 12) / 6).max(1);
                let still = me::copy(&self.planes, k % w * 16, k / w * 16, [0; 2]);
                if sk == [0; 2] && (same || me::sad(m, &still) < limit) {
                    dst[i] = still;
                    vectors[i] = [[0; 2]; 4];
                    if let Some(a) = &mut arith {
                        a.start(true)
                    }
                    skip += 1;
                    continue;
                }
                let (mv, block) = if same {
                    ([0; 2], still)
                } else {
                    me::search(m, &self.planes, k, w, pmv, self.motion[k][0], q)
                };
                vectors[i] = [mv; 4];
                let cost = me::sad(m, &block);
                if mv == sk && cost < limit {
                    dst[i] = block;
                    if let Some(a) = &mut arith {
                        a.start(true)
                    }
                    skip += 1;
                    continue;
                }
                let (block, cost) = if cost > 1550 && !same {
                    if let Some((kind, field, deltas, merged)) = me::split(
                        m,
                        &self.planes,
                        k,
                        w,
                        &vectors[..i],
                        q,
                        mv,
                        pmv,
                        self.motion[k][0],
                        &still,
                        &block,
                    ) {
                        vectors[i] = field;
                        split = Some((kind, deltas));
                        (merged, me::sad(m, &merged))
                    } else {
                        (block, cost)
                    }
                } else {
                    (block, cost)
                };
                if cost > 384 * 9 {
                    let candidate = predict::intra(m, &dst[..i], w);
                    if me::sad(m, &candidate.0) < cost {
                        intra = true;
                        candidate
                    } else {
                        (block, 0, 0)
                    }
                } else {
                    (block, 0, 0)
                }
            };
            if intra {
                vectors[i] = [me::INTRA; 4]
            }
            let fine = if idr {
                intra4::choose(m, &dst[..i], &modes[..i], w, q, &recon)
            } else {
                None
            };
            let mut v = transform::residual(m, &mut recon, q, intra);
            if let Some(choice) = fine {
                if let Some(a) = &mut arith {
                    let pred = choice.predicted;
                    choice.emit(None, &mut modes[i], &mut recon, &mut v);
                    a.intra(luma, chroma, Some((modes[i], pred)), &v, &mut cnt[i]);
                    dst[i] = recon;
                    continue;
                }
                b.ue(0);
                choice.emit(Some(&mut b), &mut modes[i], &mut recon, &mut v);
                b.ue(chroma);
                b.ue(intra4::CBP.iter().position(|&cbp| cbp == v.cbp).unwrap());
                if v.cbp != 0 {
                    b.se(0);
                    write_coeff(&mut b, &v, cnt, i, w, false);
                }
                dst[i] = recon;
                continue;
            }
            dst[i] = recon;
            if !idr {
                if !intra && split.is_none() && vectors[i][0] == sk && v.cbp == 0 {
                    if let Some(a) = &mut arith {
                        a.start(true)
                    }
                    skip += 1;
                    continue;
                }
                if arith.is_none() {
                    b.ue(skip);
                }
                skip = 0;
            }
            if let Some(a) = &mut arith {
                if intra {
                    a.intra(luma, chroma, None, &v, &mut cnt[i]);
                } else {
                    let (kind, deltas) = split.unwrap_or((
                        0,
                        [
                            [vectors[i][0][0] - pmv[0], vectors[i][0][1] - pmv[1]],
                            [0; 2],
                        ],
                    ));
                    a.inter(kind, deltas, &v, &mut cnt[i]);
                }
                continue;
            }
            if intra {
                b.ue((if idr { 1 } else { 6 })
                    + luma
                    + 4 * (v.cbp >> 4)
                    + 12 * usize::from(v.cbp & 15 != 0));
                b.ue(chroma)
            } else {
                if let Some((kind, deltas)) = split {
                    b.ue(kind);
                    for [x, y] in deltas {
                        b.se(x);
                        b.se(y);
                    }
                } else {
                    b.ue(0);
                    b.se(vectors[i][0][0] - pmv[0]);
                    b.se(vectors[i][0][1] - pmv[1]);
                }
                b.ue(P_CBP.iter().position(|c| *c == v.cbp).unwrap())
            }
            if intra || v.cbp != 0 {
                b.se(0);
                write_coeff(&mut b, &v, cnt, i, w, intra)
            }
        }
        if let Some(a) = arith {
            return a.finish(if idr { 0x65 } else { 0x41 });
        }
        if skip != 0 {
            b.ue(skip)
        }
        b.rbsp(if idr { 0x65 } else { 0x41 })
    }
    fn unpack(&self, nv: &[u8], mut src: Vec<Mb>) -> Vec<Mb> {
        let (w, h) = (self.w, self.h);
        let (cols, rows) = (w.div_ceil(16), h.div_ceil(16));
        src.resize(cols * rows, [0; 384]);
        for (i, m) in src.iter_mut().enumerate() {
            let (x, y) = (i % cols * 16, i / cols * 16);
            let n = (w - x).min(16);
            for j in 0..16 {
                let p = (y + j).min(h - 1) * w + x;
                m[j * 16..j * 16 + n].copy_from_slice(&nv[p..p + n]);
                if n < 16 {
                    m[j * 16 + n..j * 16 + 16].fill(nv[p + n - 1]);
                }
            }
            for j in 0..8 {
                let p = w * h + (y / 2 + j).min(h / 2 - 1) * w + x;
                for r in 0..8 {
                    let a = p + (2 * r).min(n - 2);
                    m[256 + 8 * j + r] = nv[a];
                    m[320 + 8 * j + r] = nv[a + 1]
                }
            }
        }
        src
    }
    fn interval(&self) -> usize {
        if self.keyint > 0 {
            self.keyint
        } else {
            (self.fps * 4.).round().min(250.) as usize
        }
    }
    pub fn encode(&mut self, nv: &[u8]) -> (Vec<u8>, bool) {
        let (w, h) = (self.w, self.h);
        let (cols, rows) = (w.div_ceil(16), h.div_ceil(16));
        let input = std::mem::take(&mut self.input);
        let src = self.unpack(nv, input);
        let (mut qp, cut) = rc::analyze(&src, &self.previous_input, &mut self.avg, self.quality);
        if cut || self.age + self.reordered >= self.interval() {
            self.age = 0;
            self.reordered = 0;
            self.id += 1
        }
        let idr = self.age == 0;
        if cut {
            self.pressure = 0.
        }
        qp = (qp as f64
            + if idr {
                -3. + self.pressure * 0.7
            } else {
                self.pressure
            })
        .round()
        .clamp(12., 42.) as usize;
        let mut recon = std::mem::take(&mut self.recon);
        recon.resize(src.len(), [0; 384]);
        let mut vectors = std::mem::take(&mut self.vectors);
        vectors.resize(src.len(), [[0; 2]; 4]);
        let mut counts = std::mem::take(&mut self.counts);
        counts.resize(src.len(), [0; 24]);
        counts.fill([0; 24]);
        let threads = std::thread::available_parallelism()
            .map_or(1, usize::from)
            .clamp(1, 8)
            .min((rows / 5).max(1));
        let band = cols * rows.div_ceil(threads);
        let mut output = Vec::new();
        let encoder = &*self;
        std::thread::scope(|s| {
            let jobs = src
                .chunks(band)
                .zip(recon.chunks_mut(band))
                .zip(vectors.chunks_mut(band))
                .zip(counts.chunks_mut(band))
                .enumerate()
                .map(|(i, (((source, target), mv), cnt))| {
                    s.spawn(move || encoder.band(i * band, source, target, mv, cnt, qp))
                })
                .collect::<Vec<_>>();
            for job in jobs {
                let bytes = job.join().unwrap();
                output.extend((bytes.len() as u32).to_be_bytes());
                output.extend(bytes)
            }
        });
        if !idr {
            let bpp = match self.quality {
                Quality::Custom { kbps: 0, .. } => f64::INFINITY,
                Quality::Custom { kbps, .. } => kbps as f64 * 1000. / (self.fps * (w * h) as f64),
                Quality::Draft => 0.045,
                Quality::Balanced => 0.061,
                Quality::High => 0.34,
                Quality::Archival => 0.75,
            };
            // Tiny frames have a disproportionate slice and residual overhead.
            // Keep sustained fades from driving QP to its cap on small proxies.
            let budget = ((w * h) as f64 * bpp).max(4096.);
            let ratio = 8. * output.len() as f64 / budget;
            self.pressure = (self.pressure + 1.55 * ratio.max(0.55).log2()).clamp(0., 18.);
        } else if cut {
            self.pressure = 0.;
        }
        if self.paired {
            std::mem::swap(&mut self.planes, &mut self.prior);
        }
        std::thread::scope(|scope| {
            for (ch, p) in self.planes.iter_mut().enumerate() {
                let (blocks, cnt, mv) = (&recon, &counts, &vectors);
                scope.spawn(move || {
                    p.load(blocks, cols, ch);
                    deblock::apply(p, cols, mv, cnt, qp, ch != 0);
                    p.extend();
                });
            }
        });
        self.input = std::mem::replace(&mut self.previous_input, src);
        self.recon = recon;
        self.counts = counts;
        self.vectors = std::mem::replace(&mut self.motion, vectors);
        self.age += 1;
        (output, idr)
    }
}

#[cfg(test)]
mod verification {
    use super::*;
    #[test]
    #[ignore = "needs the independent FFmpeg test decoder on PATH"]
    fn reconstructed_reference_matches_decoder() {
        let (w, h) = (192, 160);
        let mut stream = Stream::new(w, h, 30.).unwrap();
        let config = stream.config();
        let mut annex = vec![];
        let mut reference = vec![];
        let start = [0, 0, 0, 1];
        let s = config[7] as usize;
        annex.extend(start);
        annex.extend(&config[8..8 + s]);
        annex.extend(start);
        annex.extend(&config[11 + s..11 + s + config[10 + s] as usize]);
        for frame in 0..16 {
            let mut bytes = vec![0; w * h * 3 / 2];
            for (i, c) in bytes.iter_mut().enumerate() {
                let y = i / w;
                let x = i % w;
                let sample =
                    |x: usize| (24 + ((x * 7 + y * 11 + (y / 9 + x / 11) * 27) % 200)) as u16;
                let a = x + frame / 2;
                *c = if y < h {
                    if (54..92).contains(&x) && frame % 4 >= 2 {
                        112
                    } else {
                        ((sample(a) + sample(a + frame % 2)) / 2) as u8
                    }
                } else {
                    (90 + ((x % 2) * 56 + (x / 4 + y / 4 + frame) % 28)) as u8
                };
            }
            let (data, _) = stream.encode(&bytes);
            let mut rest = data.as_slice();
            while !rest.is_empty() {
                let n = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
                annex.extend(start);
                annex.extend(&rest[4..n + 4]);
                rest = &rest[n + 4..];
            }
            for (ch, p) in stream.planes.iter().enumerate() {
                let scale = if ch == 0 { 1 } else { 2 };
                for y in 0..h / scale {
                    let k = p.index(0, y);
                    reference.extend_from_slice(&p.data[k..k + w / scale])
                }
            }
        }
        let path = std::env::temp_dir().join(format!("mortar-ref-{}.h264", std::process::id()));
        std::fs::write(&path, annex).unwrap();
        let output = std::process::Command::new("ffmpeg")
            .args(["-v", "warning", "-xerror", "-i"])
            .arg(&path)
            .args(["-pix_fmt", "yuv420p", "-f", "rawvideo", "-"])
            .output()
            .unwrap();
        std::fs::remove_file(path).unwrap();
        assert!(
            output.status.success() && output.stderr.is_empty(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(reference.len(), output.stdout.len());
        let len = w * h * 3 / 2;
        for (i, (a, b)) in reference.iter().zip(output.stdout).enumerate() {
            assert_eq!(
                *a,
                b,
                "frame {} offset {} x {} y {}",
                i / len,
                i % len,
                i % len % w,
                i % len / w
            );
        }
    }
}
