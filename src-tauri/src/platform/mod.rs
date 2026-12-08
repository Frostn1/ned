use std::sync::{atomic::AtomicBool, RwLock};

use crate::{edges::Link, monitor::Monitor};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "macos")]
pub(crate) use macos::{list_monitors, permission, request_permission, start, wallpaper};
#[cfg(windows)]
pub(crate) use windows::{list_monitors, permission, request_permission, start, wallpaper};

pub(crate) static ENABLED: AtomicBool = AtomicBool::new(false);
pub(super) static STATE: RwLock<(Vec<Monitor>, Vec<Link>)> = RwLock::new((Vec::new(), Vec::new()));

pub(crate) fn set_state(monitors: Vec<Monitor>, links: Vec<Link>) {
    *STATE.write().unwrap() = (monitors, links);
}
