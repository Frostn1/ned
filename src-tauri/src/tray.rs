//! The tray icon (Windows) or menu bar item (macOS) and its menu.

use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{TrayIcon, TrayIconBuilder},
    AppHandle, Manager, Wry,
};

pub(crate) const WEBSITE: &str = "https://ned-site.aui-svi.workers.dev";

pub(crate) struct Tray {
    icon: TrayIcon<Wry>,
    enable: CheckMenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
    pub menu: Menu<Wry>,
}

#[cfg(windows)]
mod art {
    pub(super) const WHITE: [&[u8]; 4] = [
        include_bytes!("../icons/tray/white-16.png"),
        include_bytes!("../icons/tray/white-20.png"),
        include_bytes!("../icons/tray/white-24.png"),
        include_bytes!("../icons/tray/white-32.png"),
    ];
    pub(super) const WHITE_OFF: [&[u8]; 4] = [
        include_bytes!("../icons/tray/white-16-off.png"),
        include_bytes!("../icons/tray/white-20-off.png"),
        include_bytes!("../icons/tray/white-24-off.png"),
        include_bytes!("../icons/tray/white-32-off.png"),
    ];
    pub(super) const BLACK: [&[u8]; 4] = [
        include_bytes!("../icons/tray/black-16.png"),
        include_bytes!("../icons/tray/black-20.png"),
        include_bytes!("../icons/tray/black-24.png"),
        include_bytes!("../icons/tray/black-32.png"),
    ];
    pub(super) const BLACK_OFF: [&[u8]; 4] = [
        include_bytes!("../icons/tray/black-16-off.png"),
        include_bytes!("../icons/tray/black-20-off.png"),
        include_bytes!("../icons/tray/black-24-off.png"),
        include_bytes!("../icons/tray/black-32-off.png"),
    ];
    pub(super) const SIZES: [u32; 4] = [16, 20, 24, 32];
}

#[cfg(windows)]
pub(crate) fn light_taskbar() -> bool {
    use std::{mem, ptr};
    use winapi::{
        shared::minwindef::DWORD,
        um::winreg::{RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER},
    };
    let path = wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    let value = wide("SystemUsesLightTheme");
    unsafe {
        let mut key = ptr::null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, path.as_ptr(), 0, 0x20019, &mut key) != 0 {
            return false;
        }
        let (mut kind, mut data, mut size): (DWORD, DWORD, DWORD) =
            (0, 0, mem::size_of::<DWORD>() as DWORD);
        let ok = RegQueryValueExW(
            key,
            value.as_ptr(),
            ptr::null_mut(),
            &mut kind,
            &mut data as *mut _ as *mut u8,
            &mut size,
        ) == 0;
        RegCloseKey(key);
        ok && kind == 4 && data == 1
    }
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

/// The small-icon size Windows draws tray icons at for the main display's scale.
#[cfg(windows)]
fn tray_size() -> u32 {
    use winapi::um::winuser::{GetDpiForSystem, GetSystemMetricsForDpi, SM_CXSMICON};
    let px = unsafe { GetSystemMetricsForDpi(SM_CXSMICON, GetDpiForSystem()) };
    if px > 0 {
        px as u32
    } else {
        16
    }
}

/// The monochrome glyph, dimmed while ned is off. On Windows it is white on a dark taskbar and
/// black on a light one, drawn for the exact tray size so it stays sharp.
pub(crate) fn icon(enabled: bool) -> Image<'static> {
    #[cfg(windows)]
    let bytes = {
        let set = match (light_taskbar(), enabled) {
            (false, true) => art::WHITE,
            (false, false) => art::WHITE_OFF,
            (true, true) => art::BLACK,
            (true, false) => art::BLACK_OFF,
        };
        let want = tray_size();
        let index = art::SIZES
            .iter()
            .position(|&size| size >= want)
            .unwrap_or(art::SIZES.len() - 1);
        set[index]
    };
    #[cfg(not(windows))]
    let bytes: &[u8] = if enabled {
        include_bytes!("../icons/tray/mac-template.png")
    } else {
        include_bytes!("../icons/tray/mac-template-off.png")
    };
    Image::from_bytes(bytes).expect("valid tray icon")
}

fn tooltip(enabled: bool) -> &'static str {
    if enabled {
        "ned"
    } else {
        "ned (off)"
    }
}

pub(crate) fn build(app: &AppHandle, enabled: bool, autostart: bool) -> tauri::Result<Tray> {
    let enable = CheckMenuItem::with_id(app, "enable", "Enable ned", true, enabled, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open ned", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
    let website = MenuItem::with_id(app, "website", "Website", true, None::<&str>)?;
    let start = CheckMenuItem::with_id(
        app,
        "autostart",
        "Start at login",
        true,
        autostart,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &enable,
            &PredefinedMenuItem::separator(app)?,
            &open,
            &settings,
            &website,
            &PredefinedMenuItem::separator(app)?,
            &start,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let builder = TrayIconBuilder::with_id("ned")
        .icon(icon(enabled))
        .tooltip(tooltip(enabled))
        .menu(&menu);
    // On Windows a left click opens the window and the menu is on right click; a Mac menu bar
    // item shows its menu on any click, like every other one there.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.show_menu_on_left_click(false);
    #[cfg(target_os = "macos")]
    let builder = builder.show_menu_on_left_click(true).icon_as_template(true);
    let icon = builder.build(app)?;
    Ok(Tray {
        icon,
        enable,
        autostart: start,
        menu,
    })
}

/// Brings the icon and both check marks in line with the saved state.
pub(crate) fn refresh(app: &AppHandle, enabled: bool) {
    if let Some(tray) = app.try_state::<Tray>() {
        let _ = tray.icon.set_icon(Some(icon(enabled)));
        #[cfg(target_os = "macos")]
        let _ = tray.icon.set_icon_as_template(true);
        let _ = tray.icon.set_tooltip(Some(tooltip(enabled)));
        let _ = tray.enable.set_checked(enabled);
    }
}

/// Registers the icon again so Explorer picks up a changed promotion.
#[cfg(windows)]
pub(crate) fn reshow(app: &AppHandle) {
    if let Some(tray) = app.try_state::<Tray>() {
        let _ = tray.icon.set_visible(false);
        let _ = tray.icon.set_visible(true);
    }
}

pub(crate) fn set_autostart_checked(app: &AppHandle, on: bool) {
    if let Some(tray) = app.try_state::<Tray>() {
        let _ = tray.autostart.set_checked(on);
    }
}

/// Windows 11 puts new tray icons in the overflow. The first time ned's icon is registered it is
/// promoted onto the taskbar, once; if the user later hides it, that choice is kept.
#[cfg(windows)]
pub(crate) fn promote() -> bool {
    use std::ptr;
    use winapi::um::winreg::{
        RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
        HKEY_CURRENT_USER,
    };
    const KEY_ALL: u32 = 0xF003F;
    let exe = match std::env::current_exe() {
        Ok(path) => path.to_string_lossy().to_lowercase(),
        Err(_) => return false,
    };
    let root = wide("Control Panel\\NotifyIconSettings");
    unsafe {
        let mut settings = ptr::null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, root.as_ptr(), 0, KEY_ALL, &mut settings) != 0 {
            return false;
        }
        let mut found = false;
        for index in 0.. {
            let mut name = [0u16; 256];
            let mut len = name.len() as u32;
            if RegEnumKeyExW(
                settings,
                index,
                name.as_mut_ptr(),
                &mut len,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
            ) != 0
            {
                break;
            }
            let mut key = ptr::null_mut();
            if RegOpenKeyExW(settings, name.as_ptr(), 0, KEY_ALL, &mut key) != 0 {
                continue;
            }
            let mut path = [0u16; 1024];
            let mut size = (path.len() * 2) as u32;
            let read = RegQueryValueExW(
                key,
                wide("ExecutablePath").as_ptr(),
                ptr::null_mut(),
                ptr::null_mut(),
                path.as_mut_ptr().cast(),
                &mut size,
            ) == 0;
            let stored = String::from_utf16_lossy(&path[..(size as usize / 2)])
                .trim_end_matches('\0')
                .to_lowercase();
            if read && same_exe(&stored, &exe) {
                found = true;
                let one: u32 = 1;
                RegSetValueExW(
                    key,
                    wide("IsPromoted").as_ptr(),
                    0,
                    4,
                    &one as *const u32 as *const u8,
                    4,
                );
            }
            RegCloseKey(key);
        }
        RegCloseKey(settings);
        found
    }
}

/// Explorer stores paths under a known folder as `{GUID}\rest`, so those match on the rest.
#[cfg(windows)]
fn same_exe(stored: &str, exe: &str) -> bool {
    if stored == exe {
        return true;
    }
    match stored.strip_prefix('{').and_then(|s| s.split_once('}')) {
        Some((_, rest)) if rest.starts_with('\\') => exe.ends_with(rest),
        _ => false,
    }
}

/// Swaps the icon between white and black when the taskbar switches between dark and light.
#[cfg(windows)]
pub(crate) fn watch_taskbar(app: AppHandle) {
    use std::ptr;
    use winapi::um::winreg::{
        RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY_CURRENT_USER,
    };
    std::thread::spawn(move || unsafe {
        let path = wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
        let mut key = ptr::null_mut();
        if RegOpenKeyExW(HKEY_CURRENT_USER, path.as_ptr(), 0, 0x20019, &mut key) != 0 {
            return;
        }
        let mut light = light_taskbar();
        // REG_NOTIFY_CHANGE_LAST_SET, waiting synchronously.
        while RegNotifyChangeKeyValue(key, 0, 4, ptr::null_mut(), 0) == 0 {
            let now = light_taskbar();
            if now != light {
                light = now;
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let enabled = crate::enabled(&handle);
                    refresh(&handle, enabled);
                });
            }
        }
        RegCloseKey(key);
    });
}

#[cfg(all(test, windows))]
mod tests {
    use super::same_exe;

    #[test]
    fn matches_known_folder_paths() {
        let exe = r"c:\users\me\appdata\local\ned\ned.exe";
        assert!(same_exe(exe, exe));
        assert!(same_exe(
            r"{f1b32785-6fba-4fcf-9d55-7b8e7f157091}\ned\ned.exe",
            exe
        ));
        assert!(!same_exe(r"{f1b32785-6fba-4fcf-9d55-7b8e7f157091}\other\ned.exe", exe));
        assert!(!same_exe(r"c:\program files\ned\ned.exe", exe));
    }
}
