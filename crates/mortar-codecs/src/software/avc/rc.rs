use super::{transform::satd, Mb};
#[derive(Clone, Copy, Debug, Default)]
pub enum Quality {
    Draft,
    #[default]
    Balanced,
    High,
    Archival,
    Custom {
        crf: u8,
        kbps: u32,
    },
}
impl Quality {
    pub fn parse(s: &str) -> Result<Self, String> {
        match s {
            "Draft" => Ok(Self::Draft),
            "Balanced" => Ok(Self::Balanced),
            "High" => Ok(Self::High),
            "Archival" => Ok(Self::Archival),
            _ => Err("Unknown quality".into()),
        }
    }
    pub fn crf(self) -> usize {
        match self {
            Self::Custom { crf, .. } => crf.clamp(14, 36) as usize,
            Self::Draft => 30,
            Self::Balanced => 22,
            Self::High => 19,
            Self::Archival => 16,
        }
    }
}
pub fn analyze(data: &[Mb], prev: &[Mb], avg: &mut f64, quality: Quality) -> (usize, bool) {
    let mut cuts = 0;
    let mut sum = 0i64;
    for (i, m) in data.iter().enumerate() {
        let v = satd(std::array::from_fn(|j| {
            m[(j / 4) * 64 + (j % 4) * 4] as i32 - 128
        }));
        sum += v as i64;
        if !prev.is_empty()
            && (0..16)
                .map(|j| {
                    let k = (j / 4) * 64 + (j % 4) * 4;
                    m[k].abs_diff(prev[i][k]) as i32
                })
                .sum::<i32>()
                > 16 * 40
        {
            cuts += 1
        }
    }
    let c = (sum as f64 / data.len() as f64 + 1.).powf(0.6);
    if *avg == 0. {
        *avg = c
    }
    let change = (6. * (c / *avg).log2()).clamp(-3., 4.).round() as i32;
    *avg = 0.88 * *avg + 0.12 * c;
    (
        (quality.crf() as i32 + change).clamp(14, 36) as usize,
        cuts * 5 > data.len() * 3,
    )
}
