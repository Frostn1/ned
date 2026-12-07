use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::RwLock;

use winapi::shared::minwindef::{LPARAM, LRESULT, WPARAM};
use winapi::shared::windef::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, POINT};
use winapi::um::libloaderapi::GetModuleHandleW;
use winapi::um::winuser::{
    CallNextHookEx, GetCursorPos, GetMessageW, SetCursorPos, SetThreadDpiAwarenessContext,
    SetWindowsHookExW, HC_ACTION, MSG, MSLLHOOKSTRUCT, WH_MOUSE_LL, WM_MOUSEMOVE,
};

use crate::edges::{teleport, Link, Point};
use crate::monitor::Monitor;

pub(crate) static ENABLED: AtomicBool = AtomicBool::new(false);
static STATE: RwLock<(Vec<Monitor>, Vec<Link>)> = RwLock::new((Vec::new(), Vec::new()));

pub(crate) fn set_state(monitors: Vec<Monitor>, links: Vec<Link>) {
    *STATE.write().unwrap() = (monitors, links);
}

// Windows silently drops a low-level hook that is slow to return, so this never blocks:
// if the state is being replaced, the move passes through untouched.
unsafe extern "system" fn on_mouse(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION && wparam == WM_MOUSEMOVE as WPARAM && ENABLED.load(Ordering::Relaxed) {
        let to = (*(lparam as *const MSLLHOOKSTRUCT)).pt;
        let mut from = POINT { x: 0, y: 0 };
        GetCursorPos(&mut from);
        if let Ok(state) = STATE.try_read() {
            let jump = teleport(&state.0, &state.1, Point { x: from.x, y: from.y }, Point { x: to.x, y: to.y });
            if let Some(p) = jump {
                SetCursorPos(p.x, p.y);
                // Swallow the original move, or Windows applies it after our jump.
                return 1;
            }
        }
    }
    CallNextHookEx(ptr::null_mut(), code, wparam, lparam)
}

/// Installs the mouse hook on its own thread, which pumps messages for the life of the process.
pub(crate) fn start() {
    std::thread::spawn(|| unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let hook = SetWindowsHookExW(WH_MOUSE_LL, Some(on_mouse), GetModuleHandleW(ptr::null()), 0);
        assert!(!hook.is_null(), "SetWindowsHookExW failed: {}", std::io::Error::last_os_error());
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edges::{Edge, Side};
    use crate::enum_monitors::list_monitors;
    use std::time::Duration;
    use winapi::um::winuser::{SendInput, INPUT, INPUT_MOUSE, MOUSEEVENTF_MOVE};

    struct RestoreCursor(POINT);
    impl Drop for RestoreCursor {
        fn drop(&mut self) {
            unsafe { SetCursorPos(self.0.x, self.0.y) };
        }
    }

    fn cursor() -> POINT {
        let mut p = POINT { x: 0, y: 0 };
        unsafe { GetCursorPos(&mut p) };
        p
    }

    fn push_right_from(x: i32, y: i32) -> POINT {
        unsafe {
            SetCursorPos(x, y);
            let mut input: INPUT = std::mem::zeroed();
            input.type_ = INPUT_MOUSE;
            let mi = input.u.mi_mut();
            mi.dx = 50;
            mi.dwFlags = MOUSEEVENTF_MOVE;
            assert_eq!(SendInput(1, &mut input, std::mem::size_of::<INPUT>() as i32), 1);
        }
        std::thread::sleep(Duration::from_millis(300));
        cursor()
    }

    // Moves the real cursor, so it is opt-in: cargo test -- --ignored --test-threads=1
    #[test]
    #[ignore]
    fn mouse_crossing_a_portal_lands_on_the_other_end() {
        let monitors = list_monitors();
        let primary = monitors.iter().find(|m| m.border.left == 0 && m.border.top == 0).unwrap().clone();
        // Two-monitor desk: primary's right edge to the other's far left. One monitor: wrap onto itself.
        let target = monitors.iter().find(|m| m.name != primary.name).unwrap_or(&primary).clone();
        // The lower half of primary's right edge leads to the upper half of target's left edge.
        let a = Edge { monitor: primary.name.clone(), side: Side::Right, start: 0.5, end: 1.0 };
        let b = Edge { monitor: target.name.clone(), side: Side::Left, start: 0.0, end: 0.5 };
        set_state(monitors, vec![Link { a, b }]);
        ENABLED.store(true, Ordering::Relaxed);
        start();
        std::thread::sleep(Duration::from_millis(300));

        let _restore = RestoreCursor(cursor());
        let (p, t) = (&primary.border, &target.border);
        let (ph, th) = (p.bottom - p.top, t.bottom - t.top);

        let landed = push_right_from(p.right - 10, p.top + ph * 3 / 4);
        let expected_y = t.top + th / 4;
        assert_eq!(landed.x, t.left + 4, "landed at ({}, {})", landed.x, landed.y);
        assert!((landed.y - expected_y).abs() <= 2, "landed at ({}, {}), expected y {}", landed.x, landed.y, expected_y);

        let outside = push_right_from(p.right - 10, p.top + ph / 4);
        assert_eq!(outside.x, p.right - 1, "the upper half is not part of the portal");
    }
}
