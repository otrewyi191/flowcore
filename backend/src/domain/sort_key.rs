//! Fractional base-62 digits in SQLite BINARY order. Generated keys never
//! end in zero, so even a key and its extension have a usable open interval.
const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
pub const MAX_LEN: usize = 64;

fn digit(value: u8) -> usize {
    DIGITS.binary_search(&value).expect("base62 sort_key")
}

pub fn between(left: Option<&str>, right: Option<&str>) -> String {
    let left = left.unwrap_or("").as_bytes();
    let mut upper = right.map(str::as_bytes);
    let mut key = String::new();
    loop {
        let i = key.len();
        let lo = left.get(i).map_or(0, |&c| digit(c));
        let hi = upper.and_then(|v| v.get(i)).map_or(62, |&c| digit(c));
        if hi > lo + 1 {
            key.push(DIGITS[(lo + hi) / 2] as char);
            return key;
        }
        key.push(DIGITS[lo] as char);
        // Adjacent digits: staying on the left makes the suffix unbounded above.
        if lo < hi {
            upper = None;
        }
    }
}

pub fn spaced(index: usize, count: usize) -> String {
    let mut n = (62_u128.pow(10) / (count as u128 + 1)) * (index as u128 + 1);
    let mut bytes = [b'V'; 11];
    for c in bytes[..10].iter_mut().rev() {
        *c = DIGITS[(n % 62) as usize];
        n /= 62;
    }
    String::from_utf8(bytes.to_vec()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_intervals() {
        for (a, b) in [
            ("", "1"),
            ("", "0001"),
            ("a", "a01"),
            ("a", "a1"),
            ("09z", "0A"),
            ("Vzz", "W"),
        ] {
            let mid = between(Some(a), Some(b));
            assert!(a < mid.as_str() && mid.as_str() < b);
            assert!(!mid.ends_with('0'));
        }
        assert_eq!(between(None, None), "V");
        assert!(between(Some("zz"), None).as_str() > "zz");
    }

    #[test]
    fn distant_and_dense_keys() {
        let mut keys: Vec<_> = (0..1000).map(|i| spaced(i, 1000)).collect();
        assert!(keys.windows(2).all(|w| w[0] < w[1]));
        for _ in 0..500 {
            let mid = between(Some(&keys[0]), Some(&keys[1]));
            assert!(keys[0] < mid && mid < keys[1]);
            keys[1] = mid;
        }
        assert!(keys[1].len() > MAX_LEN);
    }
}
