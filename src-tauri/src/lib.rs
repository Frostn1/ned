mod border;
mod db;
mod edges;
mod monitor;
mod platform;

use crate::{db::Config, monitor::Monitor};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{collections::HashSet, io::Cursor, path::PathBuf, sync::atomic::Ordering};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
};
use tauri_plugin_autostart::ManagerExt;

#[derive(Serialize)]
struct Snapshot {
    monitors: Vec<Monitor>,
    config: Config,
}

struct TrayItems {
    pause: CheckMenuItem<tauri::Wry>,
    autostart: CheckMenuItem<tauri::Wry>,
}

#[cfg(windows)]
fn light_taskbar() -> bool {
    use std::{mem, ptr};
    use winapi::{
        shared::minwindef::DWORD,
        um::winreg::{RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER},
    };
    let path: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize\0"
        .encode_utf16()
        .collect();
    let value: Vec<u16> = "SystemUsesLightTheme\0".encode_utf16().collect();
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

fn tray_icon() -> tauri::image::Image<'static> {
    #[cfg(windows)]
    let bytes = if light_taskbar() {
        include_bytes!("../icons/tray-dark.png").as_slice()
    } else {
        include_bytes!("../icons/tray-light.png").as_slice()
    };
    #[cfg(not(windows))]
    let bytes = include_bytes!("../icons/tray-dark.png").as_slice();
    tauri::image::Image::from_bytes(bytes).expect("valid tray icon")
}

fn config_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("no app data folder")
        .join("links.json")
}

fn stored(app: &AppHandle) -> Snapshot {
    let monitors = platform::list_monitors();
    let config = db::read(&config_path(app), &monitors);
    Snapshot { monitors, config }
}

fn active(mut snapshot: Snapshot) -> Snapshot {
    let connected = snapshot
        .monitors
        .iter()
        .map(|monitor| monitor.id.clone())
        .collect();
    snapshot.config.links = db::active_links(&snapshot.config.links, &connected);
    snapshot
}

fn apply(snapshot: &Snapshot) {
    platform::set_state(snapshot.monitors.clone(), snapshot.config.links.clone());
    platform::ENABLED.store(snapshot.config.enabled, Ordering::Relaxed);
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
        #[cfg(target_os = "macos")]
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    }
}

#[tauri::command]
fn load(app: AppHandle) -> Snapshot {
    let stored = stored(&app);
    apply(&stored);
    if let Some(items) = app.try_state::<TrayItems>() {
        let _ = items.pause.set_checked(!stored.config.enabled);
    }
    active(stored)
}

#[tauri::command]
fn save(app: AppHandle, config: Config) -> Result<(), String> {
    let mut snapshot = stored(&app);
    let connected: HashSet<_> = snapshot
        .monitors
        .iter()
        .map(|monitor| monitor.id.clone())
        .collect();
    snapshot.config.enabled = config.enabled;
    snapshot.config.links = db::merge_links(&snapshot.config.links, &config.links, &connected);
    apply(&snapshot);
    if let Some(items) = app.try_state::<TrayItems>() {
        let _ = items.pause.set_checked(!snapshot.config.enabled);
    }
    db::write(&config_path(&app), &snapshot.config).map_err(|e| e.to_string())
}

#[tauri::command]
fn permission() -> bool {
    platform::permission()
}

#[tauri::command]
fn request_permission() -> bool {
    platform::request_permission()
}

#[tauri::command]
fn screen_capture_allowed() -> bool {
    platform::screen_capture_allowed()
}

#[tauri::command]
fn request_screen_capture() -> bool {
    platform::request_screen_capture()
}

#[tauri::command]
fn capture(id: String) -> Option<String> {
    let image = platform::capture(&id)?;
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 70)
        .encode_image(&image)
        .ok()?;
    Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)))
}

#[tauri::command]
fn wallpaper(id: String) -> Option<String> {
    let path = platform::wallpaper(&id)?;
    let image = image::open(path).ok()?;
    let image = if image.width() > 640 {
        image.resize(640, u32::MAX, image::imageops::FilterType::Lanczos3)
    } else {
        image
    };
    let mut jpeg = Cursor::new(Vec::new());
    image.write_to(&mut jpeg, image::ImageFormat::Jpeg).ok()?;
    Some(format!(
        "data:image/jpeg;base64,{}",
        STANDARD.encode(jpeg.into_inner())
    ))
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autostart(app: AppHandle, on: bool) -> Result<(), String> {
    (if on {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    })
    .map_err(|e| e.to_string())?;
    if let Some(items) = app.try_state::<TrayItems>() {
        let _ = items.autostart.set_checked(on);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    // Dev, worker and QA copies set NED_INSTANCE so they keep their own links.json and never touch the installed app's.
    if let Ok(instance) = std::env::var("NED_INSTANCE") {
        context.config_mut().identifier = format!("com.ned.app.{instance}");
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .invoke_handler(tauri::generate_handler![
            load,
            save,
            permission,
            request_permission,
            screen_capture_allowed,
            request_screen_capture,
            capture,
            get_autostart,
            set_autostart,
            wallpaper
        ])
        .setup(|app| {
            let snapshot = stored(app.handle());
            apply(&snapshot);
            platform::start(app.handle().clone());
            let open = MenuItem::with_id(app, "open", "Open ned", true, None::<&str>)?;
            let pause = CheckMenuItem::with_id(
                app,
                "pause",
                "Pause",
                true,
                !snapshot.config.enabled,
                None::<&str>,
            )?;
            let autostart = CheckMenuItem::with_id(
                app,
                "autostart",
                "Start at login",
                true,
                app.autolaunch().is_enabled().unwrap_or(false),
                None::<&str>,
            )?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&open, &pause, &autostart, &separator, &quit])?;
            app.manage(TrayItems {
                pause: pause.clone(),
                autostart: autostart.clone(),
            });
            #[allow(unused_mut)]
            let mut tray = TrayIconBuilder::new()
                .icon(tray_icon())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        show(tray.app_handle());
                    }
                })
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show(app),
                    "pause" => {
                        let mut snapshot = stored(app);
                        snapshot.config.enabled = !snapshot.config.enabled;
                        apply(&snapshot);
                        let _ = db::write(&config_path(app), &snapshot.config);
                        if let Some(items) = app.try_state::<TrayItems>() {
                            let _ = items.pause.set_checked(!snapshot.config.enabled);
                        }
                        let _ = app.emit("config-changed", ());
                    }
                    "autostart" => {
                        let on = !app.autolaunch().is_enabled().unwrap_or(false);
                        let _ = if on {
                            app.autolaunch().enable()
                        } else {
                            app.autolaunch().disable()
                        };
                        if let Some(items) = app.try_state::<TrayItems>() {
                            let _ = items.autostart.set_checked(on);
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });
            #[cfg(target_os = "macos")]
            {
                tray = tray.icon_as_template(true);
            }
            tray.build(app)?;
            if std::env::args().any(|arg| arg == "--hidden") {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
                #[cfg(target_os = "macos")]
                let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                #[cfg(target_os = "macos")]
                let _ = window
                    .app_handle()
                    .set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
        })
        .run(context)
        .expect("error while running tauri application");
}
