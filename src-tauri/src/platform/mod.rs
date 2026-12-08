use std::sync::{
    atomic::{AtomicBool, AtomicI32, Ordering},
    RwLock,
};

use crate::{
    edges::{Link, Tuning},
    monitor::Monitor,
};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "macos")]
pub(crate) use macos::{
    capture, list_monitors, permission, request_permission, request_screen_capture,
    screen_capture_allowed, start, wallpaper,
};
#[cfg(windows)]
pub(crate) use windows::{
    capture, list_monitors, permission, request_permission, request_screen_capture,
    screen_capture_allowed, start, wallpaper,
};

pub(crate) static ENABLED: AtomicBool = AtomicBool::new(false);
pub(super) static STATE: RwLock<(Vec<Monitor>, Vec<Link>)> = RwLock::new((Vec::new(), Vec::new()));

pub(crate) fn set_state(monitors: Vec<Monitor>, links: Vec<Link>) {
    *STATE.write().unwrap() = (monitors, links);
}

static INSET: AtomicI32 = AtomicI32::new(4);
static DEADZONE: AtomicI32 = AtomicI32::new(0);

pub(crate) fn set_tuning(tuning: Tuning) {
    INSET.store(tuning.inset, Ordering::Relaxed);
    DEADZONE.store(tuning.deadzone, Ordering::Relaxed);
}

pub(super) fn tuning() -> Tuning {
    Tuning {
        inset: INSET.load(Ordering::Relaxed),
        deadzone: DEADZONE.load(Ordering::Relaxed),
    }
}
