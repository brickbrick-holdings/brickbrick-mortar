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
    input: Vec<Complex>,
    out: Vec<Complex>,
    twiddle: Vec<Complex>,
}
impl Stream {
    pub fn new() -> Self {
        let unit = PI / 1024.;
        Self {
            prev: [[0.; 1024]; 2],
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
    fn spectrum(&mut self, pcm: &[f32], ch: usize) -> [f32; 864] {
        let mut v = [(0., 0.); 2048];
        for (i, &(a, b)) in self.input.iter().enumerate() {
            let x = if i < 1024 {
                self.prev[ch][i]
            } else {
                let x = pcm[(i - 1024) * 2 + ch].clamp(-1., 1.);
                self.prev[ch][i - 1024] = x;
                x
            };
            v[i.reverse_bits() >> (usize::BITS - 11)] = (a * x, b * x);
        }
        for stage in 0..11 {
            let n = 1 << stage;
            for block in v.chunks_exact_mut(2 * n) {
                for i in 0..n {
                    let (a, b) = block[i];
                    let (c, d) = mul(block[n + i], self.twiddle[i * (1024 / n)]);
                    block[i] = (a + c, b + d);
                    block[n + i] = (a - c, b - d);
                }
            }
        }
        std::array::from_fn(|k| {
            let x = mul(v[k], self.out[k]).0;
            x.signum() * x.abs().powf(0.75)
        })
    }
    pub fn packet(&mut self, pcm: &[f32]) -> Vec<u8> {
        let mut bits = Bits::default();
        bits.push(1, 3);
        bits.push(0, 5); // CPE 0, independent windows
        for ch in 0..2 {
            let x = self.spectrum(pcm, ch);
            let mut lo = 95;
            let mut hi = 235;
            while lo < hi {
                let gain = (lo + hi) / 2;
                if channel(&x, gain, None) > 2250 {
                    lo = gain + 1
                } else {
                    hi = gain
                }
            }
            channel(&x, lo, Some(&mut bits));
        }
        bits.push(7, 3);
        bits.data
    }
}
fn channel(x: &[f32], gain: usize, mut dst: Option<&mut Bits>) -> usize {
    let mut size = 0;
    let mut write = |v: usize, n: usize| {
        size += n;
        if let Some(d) = dst.as_deref_mut() {
            d.push(v, n)
        }
    };
    write(gain, 8);
    write(0, 4);
    write(46, 6);
    write(0, 1);
    write(11, 4);
    write(31, 5);
    write(15, 5);
    write(0, 46);
    write(0, 3);
    let mul = (2f32).powf((100. - gain as f32) * 0.1875);
    let quant = |v: f32| ((v.abs() * mul + 0.4054) as usize).min(8191);
    for p in x.chunks_exact(2) {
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
    size
}
