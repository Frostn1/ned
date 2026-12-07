use std::io::Error;
use std::mem;
use std::ptr;

use std::ffi::OsString;
use std::os::windows::prelude::OsStringExt;

use winapi::shared::minwindef::{LPARAM, TRUE, BOOL};
use winapi::shared::windef::{HMONITOR, HDC, LPRECT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use winapi::um::winuser::{EnumDisplayMonitors, GetMonitorInfoW, MONITORINFOEXW, SetThreadDpiAwarenessContext};

use crate::border::Border;
use crate::monitor::Monitor;


unsafe extern "system" fn enumerate_monitors_callback(
    monitor: HMONITOR,
    _: HDC,
    _: LPRECT,
    userdata: LPARAM,
) -> BOOL {
    // Get the userdata where we will store the result
    let monitors = &mut *(userdata as *mut Vec<MONITORINFOEXW>);

    // Initialize the MONITORINFOEXW structure and get a pointer to it
    let mut monitor_info: MONITORINFOEXW = mem::zeroed();
    monitor_info.cbSize = mem::size_of::<MONITORINFOEXW>() as u32;
    let monitor_info_ptr = <*mut _>::cast(&mut monitor_info);

    // Call the GetMonitorInfoW win32 API
    let result = GetMonitorInfoW(monitor, monitor_info_ptr);
    if result == TRUE {
        // Push the information we received to userdata
        monitors.push(monitor_info);
    }

    TRUE
}

fn enumerate_monitors() -> Vec<MONITORINFOEXW> {
    // Define the vector where we will store the result
    let mut monitors = Vec::<MONITORINFOEXW>::new();
    let userdata = &mut monitors as *mut _;

    let result = unsafe {
        EnumDisplayMonitors(
            ptr::null_mut(),
            ptr::null(),
            Some(enumerate_monitors_callback),
            userdata as LPARAM,
        )
    };

    if result != TRUE {
        // Get the last error for the current thread.
        // This is analogous to calling the Win32 API GetLastError.
        panic!("Could not enumerate monitors: {}", Error::last_os_error());
    }

    monitors
}

/// Monitors in physical pixels, matching the coordinates the mouse hook sees.
pub(crate) fn list_monitors() -> Vec<Monitor> {
    unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    enumerate_monitors()
        .iter()
        .map(|monitor| {
            let len = monitor.szDevice.iter().position(|c| *c == 0).unwrap_or(monitor.szDevice.len());
            let r = monitor.rcMonitor;
            Monitor {
                name: OsString::from_wide(&monitor.szDevice[..len]).to_string_lossy().into_owned(),
                border: Border { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
                width: r.right - r.left,
                height: r.bottom - r.top,
            }
        })
        .collect()
}
