//! Residual blocks in reverse coefficient order, H.264 section 9.2.
use super::Bits;
include!("tables.rs");
fn code(b: &mut Bits, word: u32) {
    b.push(word as usize, word.ilog2() as usize)
}
pub fn block(b: &mut Bits, q: &[i32], nc: usize) -> u8 {
    let mut pos = [0usize; 16];
    let mut n = 0;
    for (j, &v) in q.iter().enumerate() {
        if v != 0 {
            pos[n] = j;
            n += 1
        }
    }
    let t = (0..n.min(3))
        .take_while(|i| q[pos[n - 1 - i]].abs() == 1)
        .count();
    let group = if q.len() == 4 {
        4
    } else {
        match nc {
            0..=1 => 0,
            2..=3 => 1,
            4..=7 => 2,
            _ => 3,
        }
    };
    code(b, TOKEN[group][4 * n + t]);
    if n == 0 {
        return 0;
    }
    for i in (n - t..n).rev() {
        b.push((q[pos[i]] < 0) as usize, 1)
    }
    let mut suffix = usize::from(n > 10 && t < 3);
    for i in (0..n - t).rev() {
        let v = q[pos[i]];
        let a = v.unsigned_abs() as usize;
        let lv = 2 * a - 2 + usize::from(v < 0) - 2 * usize::from(i == n - t - 1 && t < 3);
        let prefix = lv >> suffix;
        if prefix < 14 || (prefix == 14 && suffix > 0) {
            b.push(1, prefix + 1);
            b.push(lv, suffix);
        } else if suffix == 0 && lv < 30 {
            b.push(1, 15);
            b.push(lv - 14, 4);
        } else {
            let mut rem = lv - (15 << suffix) - if suffix == 0 { 15 } else { 0 };
            let mut k = 12;
            while rem >= 1 << k {
                rem -= 1 << k;
                k += 1
            }
            b.push(1, k + 4);
            b.push(rem, k);
        }
        suffix = suffix.max(1);
        if suffix < 6 && a > 3 << (suffix - 1) {
            suffix += 1
        }
    }
    let mut z = pos[n - 1] + 1 - n;
    if n < q.len() {
        code(
            b,
            if q.len() == 4 {
                DC_ZERO[n - 1][z]
            } else {
                ZERO[n - 1][z]
            },
        );
    }
    for j in (1..n).rev() {
        if z == 0 {
            break;
        }
        let run = pos[j] - pos[j - 1] - 1;
        code(b, RUN[z.min(7) - 1][run]);
        z -= run;
    }
    n as u8
}
