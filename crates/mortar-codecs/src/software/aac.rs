//! Stereo AAC-LC at 48 kHz. Sine windows, a radix-2 MDCT and spectral
//! escape coding. Each channel has an independent bounded bit allocation.
use super::Bits;
use std::f32::consts::PI;
type Complex = (f32, f32);
fn phase(t: f32) -> Complex {
    (t.cos(), t.sin())
}
fn mul((a, b): Complex, (c, d): Complex) -> Complex {
    (a * c - b * d, a * d + b * c)
}
// ISO/IEC 13818-7, Table A.12. The top bit is a length sentinel.
const ESC: [u16; 289] = [
    16, 38, 89, 189, 412, 454, 935, 1936, 1986, 2015, 4070, 4083, 8187, 4076, 8186, 8190, 1934, 37,
    17, 40, 84, 183, 194, 402, 431, 913, 933, 949, 1950, 1984, 1954, 1997, 4054, 430, 87, 39, 41,
    88, 185, 192, 398, 419, 440, 921, 940, 961, 1969, 1942, 1982, 1994, 413, 188, 85, 86, 90, 187,
    196, 401, 421, 446, 918, 942, 953, 1953, 1937, 1957, 2005, 404, 410, 182, 184, 186, 193, 396,
    411, 432, 451, 926, 939, 956, 1951, 1935, 1961, 1999, 403, 447, 190, 191, 195, 197, 414, 423,
    441, 916, 930, 954, 963, 1958, 1959, 1979, 2004, 415, 928, 399, 397, 400, 408, 422, 438, 452,
    927, 943, 959, 1945, 1983, 1972, 1993, 2023, 424, 950, 427, 420, 426, 434, 450, 453, 920, 932,
    952, 1932, 1956, 1988, 1990, 2013, 2024, 429, 1967, 914, 445, 444, 910, 919, 922, 931, 945,
    1933, 1944, 1975, 2003, 2001, 2011, 4061, 436, 2014, 937, 923, 924, 929, 938, 941, 947, 1931,
    1970, 1976, 1998, 2017, 2016, 4050, 4069, 439, 4067, 955, 936, 934, 944, 946, 951, 1947, 1946,
    1978, 1973, 2006, 4055, 2020, 4056, 4074, 442, 4072, 1952, 957, 948, 1930, 964, 1938, 1962,
    1968, 1980, 2007, 4052, 4060, 4059, 4053, 4080, 449, 4091, 1992, 1955, 1941, 1949, 1964, 1966,
    1989, 2008, 2018, 2022, 4068, 4071, 4064, 4073, 4087, 912, 4082, 1939, 958, 960, 1940, 1943,
    1965, 1987, 1985, 2002, 4058, 4057, 4063, 4075, 4084, 4090, 917, 4088, 1981, 1948, 1963, 1960,
    1971, 1977, 2000, 2019, 2021, 4066, 4062, 4077, 4081, 4089, 4092, 915, 8189, 2012, 1974, 1991,
    1996, 1995, 2009, 2010, 4051, 4065, 4078, 4079, 4085, 4086, 8188, 8191, 925, 962, 437, 417,
    406, 407, 405, 409, 416, 418, 428, 425, 433, 435, 443, 448, 911, 36,
];
pub struct Stream {
    prev: [[f32; 1024]; 2],
    pub kbps: usize,
    reservoir: i32,
    sequence: usize,
    energy: f32,
    input: Vec<Complex>,
    out: Vec<Complex>,
    twiddle: Vec<Complex>,
}
impl Stream {
    pub fn new() -> Self {
        let unit = PI / 1024.;
        Self {
            prev: [[0.; 1024]; 2],
            kbps: 160,
            reservoir: 0,
            sequence: 0,
            energy: 0.,
            input: (0..2048)
                .map(|n| {
                    let t = n as f32 * unit * 0.5;
                    let w = 65536. * (t + unit * 0.25).sin();
                    let (a, b) = phase(t);
                    (a * w, b * w)
                })
                .collect(),
            out: (0..1024)
                .map(|k| phase(512.5 * (k as f32 + 0.5) * unit))
                .collect(),
            twiddle: (0..1024).map(|k| phase(k as f32 * unit)).collect(),
        }
    }
    fn spectrum(&mut self, pcm: &[f32], ch: usize) -> [f32; 1024] {
        let mut buf = [0.; 2048];
        buf[..1024].copy_from_slice(&self.prev[ch]);
        for i in 0..1024 {
            buf[i + 1024] = pcm[2 * i + ch].clamp(-1., 1.)
        }
        self.prev[ch].copy_from_slice(&buf[1024..]);
        let short = self.sequence == 2;
        let size = if short { 128 } else { 1024 };
        let mut spec = [0.; 1024];
        for (j, band) in spec.chunks_exact_mut(size).enumerate() {
            let mut scratch = [(0., 0.); 2048];
            let stride = 1024 / size;
            let input = if short {
                &buf[448 + 128 * j..]
            } else {
                &buf[..]
            };
            let bits = (size * 2).ilog2();
            for i in 0..size * 2 {
                let mut x = input[i];
                let (a, b) = if short {
                    let t = i as f32 * PI / 256.;
                    let scale = 65536. * (t + PI / 512.).sin();
                    let (a, b) = phase(t);
                    (a * scale, b * scale)
                } else {
                    self.input[i]
                };
                // The long transition windows meet a bank of eight 128-bin
                // sine windows at the centre of the following overlap.
                if self.sequence == 1 && i >= 1024 || self.sequence == 3 && i < 1024 {
                    let k = if self.sequence == 1 { 2047 - i } else { i };
                    let desired = if k < 448 {
                        0.
                    } else if k < 576 {
                        ((k as f32 - 447.5) * PI / 256.).sin()
                    } else {
                        1.
                    };
                    x *= desired / ((k as f32 + 0.5) * PI / 2048.).sin();
                }
                scratch[i.reverse_bits() >> (usize::BITS - bits)] = (a * x, b * x);
            }
            for stage in 0..bits {
                let n = 1 << stage;
                for block in scratch[..2 * size].chunks_exact_mut(2 * n) {
                    for i in 0..n {
                        let (a, b) = block[i];
                        let (c, d) = mul(block[n + i], self.twiddle[i * (1024 / n)]);
                        block[i] = (a + c, b + d);
                        block[n + i] = (a - c, b - d);
                    }
                }
            }
            for (k, v) in band.iter_mut().enumerate() {
                let rot = if short {
                    phase(64.5 * (k as f32 + 0.5) * PI / 128.)
                } else {
                    self.out[k]
                };
                *v = mul(scratch[k], rot).0;
            }
            band[if stride == 1 { 864 } else { 112 }..].fill(0.);
        }
        spec
    }
    pub fn packet(&mut self, pcm: &[f32]) -> Vec<u8> {
        let mut bits = Bits::default();
        bits.push(1, 3);
        let mut attack = false;
        for chunk in pcm.chunks_exact(256) {
            let e = chunk.iter().map(|x| x * x).sum::<f32>() / 256.;
            attack |= e > 0.00015 && e > self.energy * 12.;
            self.energy = (self.energy * 0.52).max(e);
        }
        self.sequence = match (self.sequence, attack) {
            (1, _) | (2, true) => 2,
            (2, false) => 3,
            (_, true) => 1,
            _ => 0,
        };
        let mut l = self.spectrum(pcm, 0);
        let mut r = self.spectrum(pcm, 1);
        let short = self.sequence == 2;
        let windows = if short { 8 } else { 1 };
        let edges: &[usize] = if short { &SHORT } else { &SFB };
        let energy = |x: &[f32]| x.iter().map(|v| v * v).sum::<f32>();
        let side = l.iter().zip(&r).map(|(a, b)| (a - b).powi(2)).sum::<f32>();
        let ms = side < 0.55 * (energy(&l) + energy(&r));
        for (a, b) in l.iter_mut().zip(&mut r) {
            if ms {
                (*a, *b) = ((*a + *b) * 0.5, (*a - *b) * 0.5);
            }
            *a = a.signum() * a.abs().powf(0.75);
            *b = b.signum() * b.abs().powf(0.75);
        }
        let active = |x: &[f32]| {
            x.chunks_exact(1024 / windows)
                .map(|v| {
                    v.iter()
                        .rposition(|x| x.abs() > 0.01)
                        .map_or(0, |j| edges.partition_point(|&k| k <= j))
                })
                .max()
                .unwrap_or(0)
        };
        let n = active(&l).max(active(&r));
        let target = (self.kbps * 1024 / 48) as i32;
        let budget = (target
            + self
                .reservoir
                .min(if short { target / 3 } else { target / 8 }))
        .clamp(128, 6100) as usize;
        bits.push(1, 5); // channel pair, common window
        bits.push(self.sequence << 1, 4);
        bits.push(n, if short { 4 } else { 6 });
        bits.push(0, if short { 7 } else { 1 }); // independent groups on short blocks
        bits.push(if ms && n > 0 { 2 } else { 0 }, 2);
        let mut left = budget;
        let ratio = if ms {
            let a = energy(&l).sqrt();
            (a / (a + energy(&r).sqrt()).max(1.)).clamp(0.25, 0.94)
        } else {
            0.5
        };
        for (ch, x) in [l, r].iter().enumerate() {
            let share = if ch == 0 {
                (budget as f32 * ratio) as usize
            } else {
                left
            };
            let plan = masking(x, n, edges, windows);
            let mut lo = 95;
            let mut hi = 235;
            while lo < hi {
                let gain = (lo + hi) / 2;
                if channel(x, gain, &plan, n, None) > share {
                    lo = gain + 1
                } else {
                    hi = gain
                }
            }
            left = left.saturating_sub(channel(x, lo, &plan, n, Some(&mut bits)));
        }
        self.reservoir = (self.reservoir + target - bits.len as i32 - 3).clamp(0, 6144);
        bits.push(7, 3);
        bits.data
    }
}
const SFB: [usize; 47] = [
    0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72, 80, 88, 96, 108, 120, 132, 144, 160,
    176, 196, 216, 240, 264, 292, 320, 352, 384, 416, 448, 480, 512, 544, 576, 608, 640, 672, 704,
    736, 768, 800, 832, 864,
];
const SHORT: [usize; 14] = [0, 4, 8, 12, 16, 20, 28, 36, 44, 56, 68, 80, 96, 112];
struct Band {
    lo: usize,
    hi: usize,
    delta: i32,
    short: bool,
}
// Compare each band against nearby energy in Bark space. Limit scale-factor
// steps so the DPCM stream only needs the centre three Huffman entries.
fn masking(x: &[f32], n: usize, edges: &[usize], windows: usize) -> Vec<Band> {
    let mut plan = vec![];
    let size = 1024 / windows;
    for base in (0..1024).step_by(size) {
        let mut stats = vec![];
        for j in 0..n {
            let freq = (edges[j] + edges[j + 1]) as f32 * 12000. / size as f32;
            let bark = 13. * (freq * 0.00076).atan() + 3.5 * (freq / 7500.).powi(2).atan();
            let s = &x[base + edges[j]..base + edges[j + 1]];
            let energy = s.iter().map(|v| v.abs().powf(8. / 3.)).sum::<f32>() / s.len() as f32;
            stats.push((bark, energy));
        }
        for (j, &(z, e)) in stats.iter().enumerate() {
            let spread = stats
                .iter()
                .map(|(b, p)| p * 2f32.powf(-4. * (z - b).abs()))
                .sum::<f32>();
            let delta = if e < spread * 0.01 {
                2
            } else if e < spread * 0.25 {
                1
            } else if (4.0..=17.).contains(&z) {
                -1
            } else {
                0
            };
            plan.push(Band {
                lo: base + edges[j],
                hi: base + edges[j + 1],
                delta,
                short: windows == 8,
            });
        }
    }
    plan
}
fn channel(x: &[f32], gain: usize, plan: &[Band], n: usize, mut dst: Option<&mut Bits>) -> usize {
    let mut size = 0;
    let mut write = |v: usize, n: usize| {
        size += n;
        if let Some(d) = dst.as_deref_mut() {
            d.push(v, n)
        }
    };
    write(gain, 8);
    let mut prev = 0;
    let mut coded = vec![None; plan.len()];
    for (j, band) in plan.iter().enumerate() {
        let diff = (band.delta - prev).clamp(-1, 1);
        let mul = 2f32.powf((100. - (gain as i32 + prev + diff) as f32) * 0.1875);
        let peak = x[band.lo..band.hi]
            .iter()
            .map(|v| v.abs())
            .fold(0., f32::max)
            * mul;
        if peak > 8191. {
            return usize::MAX;
        }
        if peak + 0.4054 >= 1. {
            coded[j] = Some((mul, diff));
            prev += diff
        }
    }
    if n > 0 {
        let width = if plan[0].short { 3 } else { 5 };
        let escape = (1 << width) - 1;
        for window in coded.chunks_exact(n) {
            let mut i = 0;
            while i < n {
                let mut j = i + 1;
                while j < n && window[j].is_some() == window[i].is_some() {
                    j += 1
                }
                write(if window[i].is_some() { 11 } else { 0 }, 4);
                let mut run = j - i;
                while run >= escape {
                    write(escape, width);
                    run -= escape;
                }
                write(run, width);
                i = j;
            }
        }
    }
    for (_, diff) in coded.iter().flatten() {
        match *diff {
            -1 => write(4, 3),
            1 => write(10, 4),
            _ => write(0, 1),
        }
    }
    write(0, 3);
    for (band, flag) in plan.iter().zip(&coded) {
        let Some((mul, _)) = flag else { continue };
        let quant = |v: f32| ((v.abs() * mul + 0.4054) as usize).min(8191);
        for p in x[band.lo..band.hi].chunks_exact(2) {
            let a = quant(p[0]);
            let b = quant(p[1]);
            let code = ESC[a.min(16) * 17 + b.min(16)] as usize;
            write(code, code.ilog2() as usize);
            for (v, n) in p.iter().zip([a, b]) {
                if n != 0 {
                    write((*v < 0.) as usize, 1)
                }
            }
            for n in [a, b] {
                if n >= 16 {
                    let k = n.ilog2() as usize;
                    write((1 << (k - 3)) - 2, k - 3);
                    write(n, k)
                }
            }
        }
    }
    size
}

#[test]
fn silence_and_stereo_rates() {
    let rate = |silence: bool| {
        let mut enc = Stream::new();
        let mut seed = 3489987u32;
        let mut bytes = 0;
        for _ in 0..94 {
            let pcm: [f32; 2048] = std::array::from_fn(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                if silence {
                    0.
                } else {
                    (seed as i32) as f32 * 0.4 / i32::MAX as f32
                }
            });
            bytes += enc.packet(&pcm).len();
        }
        bytes as f32 * 8. * 48. / (94. * 1024.)
    };
    let quiet = rate(true);
    let full = rate(false);
    println!("AAC stereo silence {quiet:.3} kbps, broadband noise {full:.3} kbps");
    assert!(quiet <= 12.);
    assert!((140.0..=175.).contains(&full))
}

#[test]
fn attacks_switch_and_release() {
    let mut enc = Stream::new();
    let mut attack = [0.; 2048];
    attack[1500] = 1.;
    attack[1501] = 1.;
    for (signal, sequence) in [
        (&attack, 1),
        (&[0.; 2048], 2),
        (&[0.; 2048], 3),
        (&[0.; 2048], 0),
    ] {
        assert!(!enc.packet(signal).is_empty());
        assert_eq!(enc.sequence, sequence);
    }
}
