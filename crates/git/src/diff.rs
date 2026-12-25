//! Line diff: trims common ends, splits on lines unique to both sides, then runs Myers in the gaps.
use std::collections::HashMap;

/// A changed region as `[old_start, old_len, new_start, new_len]`, in zero-based lines.
pub type Hunk = [u32; 4];

/// Above this many edits in one gap, the gap is reported as replaced instead of searched further.
const MAX_EDITS: usize = 1500;
/// Each unique line splits the text again, so an odd enough text could otherwise use up the stack.
const MAX_SPLITS: usize = 200;

pub fn diff(a: &[u8], b: &[u8]) -> Vec<Hunk> {
    let mut ids: HashMap<&[u8], u32> = HashMap::new();
    let mut intern = |text| -> Vec<u32> {
        lines(text)
            .into_iter()
            .map(|l| {
                let next = ids.len() as u32;
                *ids.entry(l).or_insert(next)
            })
            .collect()
    };
    let (a, b) = (intern(a), intern(b));
    let mut out = Vec::new();
    split(&a, &b, 0, 0, 0, &mut out);
    let mut merged: Vec<Hunk> = Vec::new();
    for h in out {
        match merged.last_mut() {
            Some(p) if p[0] + p[1] == h[0] && p[2] + p[3] == h[2] => {
                p[1] += h[1];
                p[3] += h[3];
            }
            _ => merged.push(h),
        }
    }
    merged
}

/// Lines without their terminator, so a change of line ending alone is not a difference.
fn lines(text: &[u8]) -> Vec<&[u8]> {
    let mut v: Vec<&[u8]> = text.split(|&c| c == b'\n').map(|l| l.strip_suffix(b"\r").unwrap_or(l)).collect();
    if v.last().is_some_and(|l| l.is_empty()) {
        v.pop();
    }
    v
}

fn split(mut a: &[u32], mut b: &[u32], mut ao: usize, mut bo: usize, depth: usize, out: &mut Vec<Hunk>) {
    let pre = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    a = &a[pre..];
    b = &b[pre..];
    ao += pre;
    bo += pre;
    let post = a.iter().rev().zip(b.iter().rev()).take_while(|(x, y)| x == y).count();
    a = &a[..a.len() - post];
    b = &b[..b.len() - post];
    if a.is_empty() || b.is_empty() {
        if !a.is_empty() || !b.is_empty() {
            out.push([ao as u32, a.len() as u32, bo as u32, b.len() as u32]);
        }
        return;
    }
    let anchors = unique_anchors(a, b);
    if anchors.is_empty() || depth > MAX_SPLITS {
        return myers(a, b, ao, bo, out);
    }
    let (mut pa, mut pb) = (0, 0);
    for (x, y) in anchors {
        split(&a[pa..x], &b[pb..y], ao + pa, bo + pb, depth + 1, out);
        pa = x + 1;
        pb = y + 1;
    }
    split(&a[pa..], &b[pb..], ao + pa, bo + pb, depth + 1, out);
}

/// Lines that occur once on each side, kept in the longest order both sides agree on.
fn unique_anchors(a: &[u32], b: &[u32]) -> Vec<(usize, usize)> {
    let mut seen: HashMap<u32, (u32, u32, usize)> = HashMap::new();
    for &x in a {
        seen.entry(x).or_default().0 += 1;
    }
    for (j, &y) in b.iter().enumerate() {
        if let Some(e) = seen.get_mut(&y) {
            e.1 += 1;
            e.2 = j;
        }
    }
    let pairs: Vec<(usize, usize)> =
        a.iter().enumerate().filter_map(|(i, x)| seen.get(x).filter(|e| e.0 == 1 && e.1 == 1).map(|e| (i, e.2))).collect();
    let mut tails: Vec<usize> = Vec::new();
    let mut prev = vec![usize::MAX; pairs.len()];
    for i in 0..pairs.len() {
        let k = tails.partition_point(|&t| pairs[t].1 < pairs[i].1);
        if k > 0 {
            prev[i] = tails[k - 1];
        }
        if k == tails.len() {
            tails.push(i)
        } else {
            tails[k] = i
        }
    }
    let mut chain = Vec::new();
    let mut at = tails.last().copied().unwrap_or(usize::MAX);
    while at != usize::MAX {
        chain.push(pairs[at]);
        at = prev[at];
    }
    chain.reverse();
    chain
}

fn myers(a: &[u32], b: &[u32], ao: usize, bo: usize, out: &mut Vec<Hunk>) {
    let (n, m) = (a.len() as isize, b.len() as isize);
    let max = ((n + m) as usize).min(MAX_EDITS) as isize;
    let mid = max + 1;
    let mut v = vec![0isize; (2 * max + 3) as usize];
    let mut trace: Vec<Vec<isize>> = Vec::new();
    for d in 0..=max {
        trace.push(v[(mid - d - 1).max(0) as usize..=(mid + d + 1) as usize].to_vec());
        let mut k = -d;
        while k <= d {
            let i = (mid + k) as usize;
            let mut x = if k == -d || (k != d && v[i - 1] < v[i + 1]) { v[i + 1] } else { v[i - 1] + 1 };
            while x < n && x - k < m && x - k >= 0 && a[x as usize] == b[(x - k) as usize] {
                x += 1;
            }
            v[i] = x;
            if x >= n && x - k >= m {
                return backtrack(&trace, d, n, m, ao, bo, out);
            }
            k += 2;
        }
    }
    out.push([ao as u32, n as u32, bo as u32, m as u32]);
}

fn backtrack(trace: &[Vec<isize>], d: isize, n: isize, m: isize, ao: usize, bo: usize, out: &mut Vec<Hunk>) {
    let (mut x, mut y) = (n, m);
    let mut edits = Vec::new();
    for d in (1..=d).rev() {
        let v = &trace[d as usize];
        let at = |k: isize| v[(k + d + 1) as usize];
        let k = x - y;
        let down = k == -d || (k != d && at(k - 1) < at(k + 1));
        let pk = if down { k + 1 } else { k - 1 };
        let px = at(pk);
        let py = px - pk;
        let (ox, oy) = (ao as isize + px, bo as isize + py);
        edits.push(if down { [ox as u32, 0, oy as u32, 1] } else { [ox as u32, 1, oy as u32, 0] });
        x = px;
        y = py;
    }
    edits.reverse();
    out.extend(edits);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply(a: &str, b: &str) -> usize {
        let hunks = diff(a.as_bytes(), b.as_bytes());
        let (al, bl) = (lines(a.as_bytes()), lines(b.as_bytes()));
        let (mut out, mut at) = (Vec::new(), 0usize);
        for h in &hunks {
            out.extend_from_slice(&al[at..h[0] as usize]);
            assert_eq!(out.len(), h[2] as usize);
            out.extend_from_slice(&bl[h[2] as usize..(h[2] + h[3]) as usize]);
            at = (h[0] + h[1]) as usize;
        }
        out.extend_from_slice(&al[at..]);
        assert_eq!(out, bl);
        hunks.iter().map(|h| (h[1] + h[3]) as usize).sum()
    }

    #[test]
    fn small_cases() {
        assert_eq!(apply("", ""), 0);
        assert_eq!(apply("a\nb\n", "a\nb\n"), 0);
        assert_eq!(apply("a\r\nb\r\n", "a\nb\n"), 0);
        assert_eq!(apply("", "a\n"), 1);
        assert_eq!(apply("a\nb\nc\n", "a\nc\n"), 1);
        assert_eq!(apply("a\na\nb\nb\na\n", "a\nb\na\nb\n"), 3);
    }

    #[test]
    fn random_cases_rebuild_the_new_text() {
        let mut s = 7u32;
        let mut r = |n: u32| {
            s = s.wrapping_mul(1664525).wrapping_add(1013904223);
            (s >> 16) % n
        };
        for i in 0..3000 {
            let mut make = |len| (0..len).map(|_| format!("{}\n", r(2 + i % 9))).collect::<String>();
            apply(&make(i % 23), &make((i * 7) % 29));
        }
    }

    #[test]
    fn huge_rewrite_stays_bounded() {
        let a: String = (0..20000).map(|i| format!("{}\n", i % 7)).collect();
        let b: String = (0..20000).map(|i| format!("{}\n", 9 + i % 5)).collect();
        apply(&a, &b);
    }
}
