//! A small append-only log in the app's log folder, which Settings > About can open.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_BYTES: u64 = 1 << 20;

static FILE: OnceLock<Mutex<PathBuf>> = OnceLock::new();

pub(crate) fn init(dir: PathBuf) {
    let _ = fs::create_dir_all(&dir);
    let _ = FILE.set(Mutex::new(dir.join("ned.log")));
}

/// `YYYY-MM-DD HH:MM:SS` in UTC, without pulling in a date crate.
fn stamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Civil-from-days, Howard Hinnant.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}",
        rem / 3600,
        rem / 60 % 60,
        rem % 60
    )
}

pub(crate) fn info(message: impl AsRef<str>) {
    let Some(path) = FILE.get() else { return };
    let Ok(path) = path.lock() else { return };
    if fs::metadata(&*path).map(|m| m.len() > MAX_BYTES).unwrap_or(false) {
        let _ = fs::rename(&*path, path.with_extension("old.log"));
    }
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&*path) {
        let _ = writeln!(file, "{} {}", stamp(secs), message.as_ref());
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn stamps_are_utc_calendar_times() {
        assert_eq!(super::stamp(0), "1970-01-01 00:00:00");
        assert_eq!(super::stamp(951_782_400), "2000-02-29 00:00:00");
        assert_eq!(super::stamp(1_796_687_999), "2026-12-07 23:59:59");
    }
}
