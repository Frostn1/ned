use std::{
    collections::HashMap, ffi::OsString, mem, os::windows::prelude::OsStringExt, path::PathBuf,
    ptr, sync::atomic::Ordering,
};

use tauri::{AppHandle, Emitter};
use winapi::{
    shared::{
        minwindef::{BOOL, DWORD, LPARAM, LRESULT, TRUE, UINT, WPARAM},
        windef::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, HDC, HMONITOR, HWND, LPRECT, POINT},
    },
    um::{
        combaseapi::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL},
        libloaderapi::GetModuleHandleW,
        objbase::COINIT_APARTMENTTHREADED,
        shobjidl_core::{CLSID_DesktopWallpaper, IDesktopWallpaper},
        wingdi::{
            CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits,
            SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
            DIB_RGB_COLORS, DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
            DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME, DISPLAYCONFIG_PATH_INFO,
            DISPLAYCONFIG_SOURCE_DEVICE_NAME, DISPLAYCONFIG_TARGET_DEVICE_NAME, HALFTONE,
            QDC_ONLY_ACTIVE_PATHS, SRCCOPY,
        },
        winuser::{
            CallNextHookEx, CreateWindowExW, DefWindowProcW, DispatchMessageW, EnumDisplayMonitors,
            GetCursorPos, GetDC, GetMessageW, GetMonitorInfoW, GetWindowLongPtrW, KillTimer,
            RegisterClassW, ReleaseDC, SetCursorPos, SetThreadDpiAwarenessContext, SetTimer,
            SetWindowLongPtrW, SetWindowsHookExW, SystemParametersInfoW, TranslateMessage,
            CREATESTRUCTW, GWLP_USERDATA, HC_ACTION, MONITORINFOEXW, MONITORINFOF_PRIMARY, MSG,
            MSLLHOOKSTRUCT, SPI_GETDESKWALLPAPER, WH_MOUSE_LL, WM_DISPLAYCHANGE, WM_DPICHANGED,
            WM_MOUSEMOVE, WM_NCCREATE, WM_SETTINGCHANGE, WM_TIMER, WNDCLASSW,
        },
    },
};

use super::{tuning, ENABLED, STATE};
use crate::{
    border::Border,
    edges::{route, Point},
    monitor::Monitor,
};

#[link(name = "user32")]
extern "system" {
    fn GetDisplayConfigBufferSizes(flags: u32, paths: *mut u32, modes: *mut u32) -> i32;
    fn QueryDisplayConfig(
        flags: u32,
        path_count: *mut u32,
        paths: *mut DISPLAYCONFIG_PATH_INFO,
        mode_count: *mut u32,
        modes: *mut winapi::um::wingdi::DISPLAYCONFIG_MODE_INFO,
        topology: *mut winapi::um::wingdi::DISPLAYCONFIG_TOPOLOGY_ID,
    ) -> i32;
    fn DisplayConfigGetDeviceInfo(
        header: *mut winapi::um::wingdi::DISPLAYCONFIG_DEVICE_INFO_HEADER,
    ) -> i32;
}

#[link(name = "shcore")]
extern "system" {
    fn GetDpiForMonitor(monitor: HMONITOR, dpi_type: i32, dpi_x: *mut u32, dpi_y: *mut u32) -> i32;
}

fn wide(value: &[u16]) -> String {
    let len = value.iter().position(|c| *c == 0).unwrap_or(value.len());
    OsString::from_wide(&value[..len])
        .to_string_lossy()
        .into_owned()
}

fn display_ids() -> HashMap<String, (String, String)> {
    unsafe {
        let (mut path_count, mut mode_count) = (0, 0);
        if GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count) != 0
        {
            return HashMap::new();
        }
        let mut paths: Vec<DISPLAYCONFIG_PATH_INFO> = vec![mem::zeroed(); path_count as usize];
        let mut modes = vec![mem::zeroed(); mode_count as usize];
        if QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS,
            &mut path_count,
            paths.as_mut_ptr(),
            &mut mode_count,
            modes.as_mut_ptr(),
            ptr::null_mut(),
        ) != 0
        {
            return HashMap::new();
        }
        paths.truncate(path_count as usize);
        paths
            .into_iter()
            .filter_map(|path| {
                let mut source: DISPLAYCONFIG_SOURCE_DEVICE_NAME = mem::zeroed();
                source.header._type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
                source.header.size = mem::size_of_val(&source) as u32;
                source.header.adapterId = path.sourceInfo.adapterId;
                source.header.id = path.sourceInfo.id;
                let mut target: DISPLAYCONFIG_TARGET_DEVICE_NAME = mem::zeroed();
                target.header._type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
                target.header.size = mem::size_of_val(&target) as u32;
                target.header.adapterId = path.targetInfo.adapterId;
                target.header.id = path.targetInfo.id;
                if DisplayConfigGetDeviceInfo(&mut source.header) == 0
                    && DisplayConfigGetDeviceInfo(&mut target.header) == 0
                {
                    Some((
                        wide(&source.viewGdiDeviceName),
                        (
                            wide(&target.monitorDevicePath),
                            wide(&target.monitorFriendlyDeviceName),
                        ),
                    ))
                } else {
                    None
                }
            })
            .collect()
    }
}

unsafe extern "system" fn enumerate(monitor: HMONITOR, _: HDC, _: LPRECT, data: LPARAM) -> BOOL {
    let monitors = &mut *(data as *mut Vec<(HMONITOR, MONITORINFOEXW)>);
    let mut info: MONITORINFOEXW = mem::zeroed();
    info.cbSize = mem::size_of::<MONITORINFOEXW>() as u32;
    if GetMonitorInfoW(monitor, &mut info as *mut _ as *mut _) == TRUE {
        monitors.push((monitor, info));
    }
    TRUE
}

pub(crate) fn list_monitors() -> Vec<Monitor> {
    unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    let ids = display_ids();
    let mut infos: Vec<(HMONITOR, MONITORINFOEXW)> = Vec::new();
    if unsafe {
        EnumDisplayMonitors(
            ptr::null_mut(),
            ptr::null(),
            Some(enumerate),
            &mut infos as *mut _ as LPARAM,
        )
    } != TRUE
    {
        return Vec::new();
    }
    let mut monitors: Vec<_> = infos
        .into_iter()
        .enumerate()
        .map(|(index, (handle, info))| {
            let name = wide(&info.szDevice);
            let r = info.rcMonitor;
            let (mut dpi, mut dpi_y) = (96, 96);
            unsafe { GetDpiForMonitor(handle, 0, &mut dpi, &mut dpi_y) };
            let (id, model) = ids
                .get(&name)
                .cloned()
                .unwrap_or_else(|| (name.clone(), String::new()));
            Monitor {
                id,
                name,
                model: if model.is_empty() {
                    format!("Display {}", index + 1)
                } else {
                    model
                },
                scale: dpi as f64 / 96.0,
                primary: info.dwFlags & MONITORINFOF_PRIMARY != 0,
                border: Border {
                    left: r.left,
                    top: r.top,
                    right: r.right,
                    bottom: r.bottom,
                },
                width: r.right - r.left,
                height: r.bottom - r.top,
            }
        })
        .collect();
    crate::monitor::unique_models(&mut monitors);
    monitors
}

pub(crate) fn wallpaper(id: &str) -> Option<PathBuf> {
    unsafe {
        CoInitializeEx(ptr::null_mut(), COINIT_APARTMENTTHREADED);
        let mut desktop: *mut IDesktopWallpaper = ptr::null_mut();
        let mut value = ptr::null_mut();
        let monitor: Vec<u16> = id.encode_utf16().chain(Some(0)).collect();
        if CoCreateInstance(
            &CLSID_DesktopWallpaper,
            ptr::null_mut(),
            CLSCTX_ALL,
            &<IDesktopWallpaper as winapi::Interface>::uuidof(),
            &mut desktop as *mut _ as *mut _,
        ) >= 0
        {
            let ok = (*desktop).GetWallpaper(monitor.as_ptr(), &mut value) >= 0 && !value.is_null();
            (*desktop).Release();
            if ok {
                let len = (0..).take_while(|&i| *value.add(i) != 0).count();
                let path =
                    PathBuf::from(OsString::from_wide(std::slice::from_raw_parts(value, len)));
                CoTaskMemFree(value.cast());
                if !path.as_os_str().is_empty() {
                    return Some(path);
                }
            }
        }
        let mut value = [0u16; 32768];
        if SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            value.len() as u32,
            value.as_mut_ptr() as *mut _,
            0,
        ) == TRUE
        {
            let len = value.iter().position(|c| *c == 0).unwrap_or(value.len());
            let path = PathBuf::from(OsString::from_wide(&value[..len]));
            if !path.as_os_str().is_empty() {
                return Some(path);
            }
        }
    }
    None
}

pub(crate) fn capture(id: &str) -> Option<image::DynamicImage> {
    let monitor = list_monitors()
        .into_iter()
        .find(|monitor| monitor.id == id)?;
    let width = 480u32;
    let height =
        ((monitor.height as f64 * width as f64 / monitor.width as f64).round() as u32).max(1);
    unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let screen = GetDC(ptr::null_mut());
        if screen.is_null() {
            return None;
        }
        let memory = CreateCompatibleDC(screen);
        let bitmap = CreateCompatibleBitmap(screen, width as i32, height as i32);
        if memory.is_null() || bitmap.is_null() {
            if !bitmap.is_null() {
                DeleteObject(bitmap.cast());
            }
            if !memory.is_null() {
                DeleteDC(memory);
            }
            ReleaseDC(ptr::null_mut(), screen);
            return None;
        }
        let old = SelectObject(memory, bitmap.cast());
        SetStretchBltMode(memory, HALFTONE);
        let copied = StretchBlt(
            memory,
            0,
            0,
            width as i32,
            height as i32,
            screen,
            monitor.border.left,
            monitor.border.top,
            monitor.width,
            monitor.height,
            SRCCOPY,
        );
        let mut info: BITMAPINFO = mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: mem::size_of::<BITMAPINFOHEADER>() as DWORD,
            biWidth: width as i32,
            biHeight: -(height as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..mem::zeroed()
        };
        let mut pixels = vec![0u8; width as usize * height as usize * 4];
        SelectObject(memory, old);
        let lines = if copied == TRUE {
            GetDIBits(
                memory,
                bitmap,
                0,
                height,
                pixels.as_mut_ptr().cast(),
                &mut info,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };
        DeleteObject(bitmap.cast());
        DeleteDC(memory);
        ReleaseDC(ptr::null_mut(), screen);
        if lines != height as i32 {
            return None;
        }
        for pixel in pixels.chunks_exact_mut(4) {
            pixel.swap(0, 2);
        }
        image::RgbaImage::from_raw(width, height, pixels).map(image::DynamicImage::ImageRgba8)
    }
}

unsafe extern "system" fn on_mouse(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION && wparam == WM_MOUSEMOVE as WPARAM {
        let to = (*(lparam as *const MSLLHOOKSTRUCT)).pt;
        let mut from = POINT { x: 0, y: 0 };
        GetCursorPos(&mut from);
        if let Ok(state) = STATE.try_read() {
            if let Some(p) = route(
                ENABLED.load(Ordering::Relaxed),
                &state.0,
                &state.1,
                tuning(),
                Point {
                    x: from.x,
                    y: from.y,
                },
                Point { x: to.x, y: to.y },
            ) {
                SetCursorPos(p.x, p.y);
                return 1;
            }
        }
    }
    CallNextHookEx(ptr::null_mut(), code, wparam, lparam)
}

pub(crate) fn start(app: AppHandle) {
    start_hook(Some(app));
}

fn start_hook(app: Option<AppHandle>) {
    std::thread::spawn(move || unsafe {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let hook = SetWindowsHookExW(
            WH_MOUSE_LL,
            Some(on_mouse),
            GetModuleHandleW(ptr::null()),
            0,
        );
        assert!(
            !hook.is_null(),
            "SetWindowsHookExW failed: {}",
            std::io::Error::last_os_error()
        );
        let class_name: Vec<u16> = "ned-display-watcher\0".encode_utf16().collect();
        let class = WNDCLASSW {
            lpfnWndProc: Some(display_window_proc),
            hInstance: GetModuleHandleW(ptr::null()),
            lpszClassName: class_name.as_ptr(),
            ..mem::zeroed()
        };
        RegisterClassW(&class);
        let app_ptr = app
            .map(|app| Box::into_raw(Box::new(app)))
            .unwrap_or(ptr::null_mut());
        let window = CreateWindowExW(
            0,
            class_name.as_ptr(),
            class_name.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            class.hInstance,
            app_ptr.cast(),
        );
        assert!(
            !window.is_null(),
            "CreateWindowExW failed: {}",
            std::io::Error::last_os_error()
        );
        let mut msg: MSG = mem::zeroed();
        while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    });
}

unsafe extern "system" fn display_window_proc(
    window: HWND,
    message: UINT,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == WM_NCCREATE {
        let create = &*(lparam as *const CREATESTRUCTW);
        SetWindowLongPtrW(window, GWLP_USERDATA, create.lpCreateParams as isize);
    }
    if message == WM_DISPLAYCHANGE
        || message == WM_SETTINGCHANGE
        || message == WM_DPICHANGED
        || message == WM_TIMER
    {
        if message == WM_TIMER {
            KillTimer(window, 1);
        }
        let monitors = list_monitors();
        let mut state = STATE.write().unwrap();
        if state.0 != monitors {
            state.0 = monitors;
            let app_ptr = GetWindowLongPtrW(window, GWLP_USERDATA) as *const AppHandle;
            if !app_ptr.is_null() {
                let _ = (*app_ptr).emit("monitors-changed", ());
            }
        }
        if message != WM_TIMER {
            SetTimer(window, 1, 500, None);
        }
        return 0;
    }
    DefWindowProcW(window, message, wparam, lparam)
}

pub(crate) fn permission() -> bool {
    true
}
pub(crate) fn request_permission() -> bool {
    true
}
pub(crate) fn screen_capture_allowed() -> bool {
    true
}
pub(crate) fn request_screen_capture() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edges::{Edge, Link, Side};
    use std::time::Duration;
    use winapi::um::winuser::{SendInput, INPUT, INPUT_MOUSE, MOUSEEVENTF_MOVE};

    #[test]
    #[ignore = "needs the visible desktop"]
    fn capture_grabs_each_monitor() {
        for monitor in list_monitors() {
            let image = capture(&monitor.id).expect("capture failed").to_luma8();
            assert_eq!(image.width(), 480);
            let first = image.as_raw()[0];
            assert!(
                image.as_raw().iter().any(|&p| p != first),
                "{} came back blank",
                monitor.name
            );
        }
    }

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
            let mut input: INPUT = mem::zeroed();
            input.type_ = INPUT_MOUSE;
            let mi = input.u.mi_mut();
            mi.dx = 50;
            mi.dwFlags = MOUSEEVENTF_MOVE;
            assert_eq!(SendInput(1, &mut input, mem::size_of::<INPUT>() as i32), 1);
        }
        std::thread::sleep(Duration::from_millis(300));
        cursor()
    }

    #[test]
    #[ignore]
    fn mouse_crossing_a_portal_lands_on_the_other_end() {
        let monitors = list_monitors();
        let primary = monitors
            .iter()
            .find(|m| m.border.left == 0 && m.border.top == 0)
            .unwrap()
            .clone();
        let target = monitors
            .iter()
            .find(|m| m.id != primary.id)
            .unwrap_or(&primary)
            .clone();
        let a = Edge {
            monitor: primary.id.clone(),
            side: Side::Right,
            start: 0.5,
            end: 1.0,
        };
        let b = Edge {
            monitor: target.id.clone(),
            side: Side::Left,
            start: 0.0,
            end: 0.5,
        };
        super::super::set_state(
            monitors,
            vec![Link {
                a,
                b,
                disabled: false,
            }],
        );
        ENABLED.store(true, Ordering::Relaxed);
        start_hook(None);
        std::thread::sleep(Duration::from_millis(300));
        let _restore = RestoreCursor(cursor());
        let (p, t) = (&primary.border, &target.border);
        let (ph, th) = (p.bottom - p.top, t.bottom - t.top);
        let landed = push_right_from(p.right - 10, p.top + ph * 3 / 4);
        let expected_y = t.top + th / 4;
        assert_eq!(landed.x, t.left + 4);
        assert!((landed.y - expected_y).abs() <= 2);
        let outside = push_right_from(p.right - 10, p.top + ph / 4);
        assert_eq!(outside.x, p.right - 1);
    }
}
