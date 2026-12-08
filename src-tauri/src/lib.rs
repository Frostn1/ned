mod border;
mod db;
mod edges;
mod monitor;
mod platform;

use crate::{db::Config, monitor::Monitor};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{io::Cursor, path::PathBuf, sync::atomic::Ordering};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem},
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
    teleport: CheckMenuItem<tauri::Wry>,
    autostart: CheckMenuItem<tauri::Wry>,
}

fn config_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .expect("no app data folder")
        .join("links.json")
}

fn current(app: &AppHandle) -> Snapshot {
    let monitors = platform::list_monitors();
    let config = db::read(&config_path(app), &monitors);
    Snapshot { monitors, config }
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
    let snapshot = current(&app);
    apply(&snapshot);
    if let Some(items) = app.try_state::<TrayItems>() {
        let _ = items.teleport.set_checked(snapshot.config.enabled);
    }
    snapshot
}

#[tauri::command]
fn save(app: AppHandle, config: Config) -> Result<(), String> {
    let snapshot = Snapshot {
        monitors: platform::list_monitors(),
        config,
    };
    apply(&snapshot);
    if let Some(items) = app.try_state::<TrayItems>() {
        let _ = items.teleport.set_checked(snapshot.config.enabled);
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
            get_autostart,
            set_autostart,
            wallpaper
        ])
        .setup(|app| {
            let snapshot = current(app.handle());
            apply(&snapshot);
            platform::start(app.handle().clone());
            let open = MenuItem::with_id(app, "open", "Open ned", true, None::<&str>)?;
            let teleport = CheckMenuItem::with_id(
                app,
                "teleport",
                "Teleport on",
                true,
                snapshot.config.enabled,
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
            let menu = Menu::with_items(app, &[&open, &teleport, &autostart, &quit])?;
            app.manage(TrayItems {
                teleport: teleport.clone(),
                autostart: autostart.clone(),
            });
            TrayIconBuilder::new()
                .icon(app.default_window_icon().expect("app icon").clone())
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
                    "teleport" => {
                        let mut snapshot = current(app);
                        snapshot.config.enabled = !snapshot.config.enabled;
                        apply(&snapshot);
                        let _ = db::write(&config_path(app), &snapshot.config);
                        if let Some(items) = app.try_state::<TrayItems>() {
                            let _ = items.teleport.set_checked(snapshot.config.enabled);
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
                })
                .build(app)?;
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
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
