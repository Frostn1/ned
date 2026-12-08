mod applog;
mod border;
mod db;
mod edges;
mod monitor;
mod platform;
mod settings;
mod tray;

use crate::{
    db::Config,
    monitor::Monitor,
    settings::{Prefs, SetupView},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    collections::HashSet,
    io::Cursor,
    path::PathBuf,
    str::FromStr,
    sync::{atomic::Ordering, Mutex},
};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;

const GITHUB: &str = "https://github.com/Frostn1/ned";

#[derive(Serialize)]
struct Snapshot {
    monitors: Vec<Monitor>,
    config: Config,
}

/// Settings as the Settings view shows them.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsView {
    prefs: Prefs,
    default_hotkey: &'static str,
    /// Why the saved hotkey is not active, when another app holds it.
    hotkey_error: Option<String>,
    autostart: bool,
    setups: Vec<SetupView>,
}

/// The settings file, behind one lock so the tray, the hotkey and the window never race on it.
struct Store(Mutex<settings::Settings>);

/// Set when the saved hotkey could not be registered at startup.
struct HotkeyError(Mutex<Option<String>>);

/// Where ned keeps its files. `NED_DATA_DIR` points a test run at its own folder.
fn data_dir(app: &AppHandle) -> PathBuf {
    std::env::var_os("NED_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| app.path().app_data_dir().expect("no app data folder"))
}

fn log_dir(app: &AppHandle) -> PathBuf {
    if std::env::var_os("NED_DATA_DIR").is_some() {
        return data_dir(app).join("logs");
    }
    app.path()
        .app_log_dir()
        .unwrap_or_else(|_| data_dir(app).join("logs"))
}

fn config_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("links.json")
}

fn settings_path(app: &AppHandle) -> PathBuf {
    data_dir(app).join("settings.json")
}

fn stored(app: &AppHandle) -> Snapshot {
    let monitors = platform::list_monitors();
    let config = db::read(&config_path(app), &monitors);
    Snapshot { monitors, config }
}

fn current_key(monitors: &[Monitor]) -> String {
    settings::key_of(monitors.iter().map(|m| m.id.as_str()))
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

pub(crate) fn enabled(_app: &AppHandle) -> bool {
    platform::ENABLED.load(Ordering::Relaxed)
}

fn write_settings(app: &AppHandle, settings: &settings::Settings) {
    if let Err(error) = settings::write(&settings_path(app), settings) {
        applog::info(format!("could not save settings: {error}"));
    }
}

/// Notes the connected displays as a setup, and gives portals from before setups were tracked one.
fn record_setup(app: &AppHandle, snapshot: &Snapshot) {
    let Some(store) = app.try_state::<Store>() else {
        return;
    };
    let mut settings = store.0.lock().unwrap();
    let recorded = settings.record(&snapshot.monitors);
    let adopted = settings.adopt(&snapshot.config.links);
    if recorded || adopted {
        write_settings(app, &settings);
        let _ = app.emit("settings-changed", ());
    }
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        #[cfg(target_os = "macos")]
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    }
}

fn open_settings(app: &AppHandle) {
    show(app);
    let _ = app.emit("open-settings", ());
}

/// Switches all teleporting on or off, from the window, the tray or the hotkey.
fn set_enabled_now(app: &AppHandle, on: bool) {
    let mut snapshot = stored(app);
    snapshot.config.enabled = on;
    apply(&snapshot);
    if let Err(error) = db::write(&config_path(app), &snapshot.config) {
        applog::info(format!("could not save on/off: {error}"));
    }
    tray::refresh(app, on);
    applog::info(if on { "ned on" } else { "ned off" });
    let _ = app.emit("config-changed", ());
}

fn set_autostart_now(app: &AppHandle, on: bool) -> Result<(), String> {
    (if on {
        app.autolaunch().enable()
    } else {
        app.autolaunch().disable()
    })
    .map_err(|e| e.to_string())?;
    tray::set_autostart_checked(app, on);
    applog::info(format!("start at login {}", if on { "on" } else { "off" }));
    let _ = app.emit("settings-changed", ());
    Ok(())
}

fn register_hotkey(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    let shortcut = Shortcut::from_str(hotkey).map_err(|_| format!("{hotkey} is not a shortcut"))?;
    let shortcuts = app.global_shortcut();
    let _ = shortcuts.unregister_all();
    shortcuts
        .register(shortcut)
        .map_err(|_| format!("{hotkey} is taken by another app"))
}

#[tauri::command]
fn load(app: AppHandle) -> Snapshot {
    let stored = stored(&app);
    apply(&stored);
    tray::refresh(&app, stored.config.enabled);
    record_setup(&app, &stored);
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
    tray::refresh(&app, snapshot.config.enabled);
    record_setup(&app, &snapshot);
    let _ = app.emit("settings-changed", ());
    db::write(&config_path(&app), &snapshot.config).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_enabled(app: AppHandle, on: bool) {
    set_enabled_now(&app, on);
}

#[tauri::command]
fn get_settings(app: AppHandle) -> SettingsView {
    let snapshot = stored(&app);
    let store = app.state::<Store>();
    let settings = store.0.lock().unwrap();
    SettingsView {
        prefs: settings.prefs.clone(),
        default_hotkey: settings::DEFAULT_HOTKEY,
        hotkey_error: app.state::<HotkeyError>().0.lock().unwrap().clone(),
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        setups: settings.views(&snapshot.config.links, &current_key(&snapshot.monitors)),
    }
}

/// Saves Settings changes and puts them into effect at once. A hotkey that cannot be registered
/// is refused and the old one stays.
#[tauri::command]
fn set_prefs(app: AppHandle, prefs: Prefs) -> Result<Prefs, String> {
    let prefs = prefs.clean();
    let store = app.state::<Store>();
    let mut settings = store.0.lock().unwrap();
    if prefs.hotkey != settings.prefs.hotkey {
        if let Err(error) = register_hotkey(&app, &prefs.hotkey) {
            let _ = register_hotkey(&app, &settings.prefs.hotkey);
            return Err(error);
        }
        applog::info(format!("hotkey {}", prefs.hotkey));
        *app.state::<HotkeyError>().0.lock().unwrap() = None;
    }
    platform::set_tuning(prefs.tuning());
    settings.prefs = prefs.clone();
    write_settings(&app, &settings);
    drop(settings);
    let _ = app.emit("settings-changed", ());
    Ok(prefs)
}

#[tauri::command]
fn rename_setup(app: AppHandle, key: String, name: String) -> bool {
    let store = app.state::<Store>();
    let mut settings = store.0.lock().unwrap();
    let renamed = settings.rename(&key, &name);
    if renamed {
        write_settings(&app, &settings);
        drop(settings);
        let _ = app.emit("settings-changed", ());
    }
    renamed
}

#[tauri::command]
fn delete_setup(app: AppHandle, key: String) -> Result<(), String> {
    let mut snapshot = stored(&app);
    let store = app.state::<Store>();
    let mut settings = store.0.lock().unwrap();
    let links = settings
        .delete(&key, &snapshot.config.links, &current_key(&snapshot.monitors))
        .ok_or("The connected setup cannot be deleted")?;
    applog::info(format!(
        "deleted setup with {} portals",
        snapshot.config.links.len() - links.len()
    ));
    snapshot.config.links = links;
    db::write(&config_path(&app), &snapshot.config).map_err(|e| e.to_string())?;
    write_settings(&app, &settings);
    drop(settings);
    let _ = app.emit("settings-changed", ());
    let _ = app.emit("config-changed", ());
    Ok(())
}

/// Opens one of ned's own pages in the browser.
#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let allowed = [tray::WEBSITE, GITHUB]
        .iter()
        .any(|base| url == *base || url.starts_with(&format!("{base}/")));
    if !allowed {
        return Err("not one of ned's pages".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_logs(app: AppHandle) -> Result<(), String> {
    let dir = log_dir(&app);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Shows the tray menu over the window, where the tray itself cannot be reached (QA screenshots).
#[tauri::command]
fn show_tray_menu(app: AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("no window")?;
    let tray = app.state::<tray::Tray>();
    window
        .popup_menu_at(&tray.menu, tauri::LogicalPosition::new(24.0, 44.0))
        .map_err(|e| e.to_string())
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
    set_autostart_now(&app, on)
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => show(app),
        "settings" => open_settings(app),
        "enable" => set_enabled_now(app, !enabled(app)),
        "website" => {
            let _ = app.opener().open_url(tray::WEBSITE, None::<&str>);
        }
        "autostart" => {
            let on = !app.autolaunch().is_enabled().unwrap_or(false);
            if let Err(error) = set_autostart_now(app, on) {
                applog::info(format!("start at login failed: {error}"));
                tray::set_autostart_checked(app, !on);
            }
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

/// The Mac app menu, so Settings… sits under ned with ⌘, like every Mac app, and text fields get Edit.
#[cfg(target_os = "macos")]
fn mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, Some("Cmd+,"))?;
    let ned = Submenu::with_items(
        app,
        "ned",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About ned"), Some(AboutMetadata::default()))?,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some("Quit ned"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&ned, &edit, &window])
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
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, event| {
                    if event.state() == ShortcutState::Pressed {
                        set_enabled_now(app, !enabled(app));
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            load,
            save,
            set_enabled,
            get_settings,
            set_prefs,
            rename_setup,
            delete_setup,
            open_url,
            open_logs,
            show_tray_menu,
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
            let handle = app.handle().clone();
            applog::init(log_dir(&handle));
            applog::info(format!(
                "ned {} starting",
                app.package_info().version
            ));
            let settings = settings::read(&settings_path(&handle));
            platform::set_tuning(settings.prefs.tuning());
            let hotkey_error = register_hotkey(&handle, &settings.prefs.hotkey).err();
            if let Some(error) = &hotkey_error {
                applog::info(format!("hotkey not registered: {error}"));
            }
            app.manage(HotkeyError(Mutex::new(hotkey_error)));
            let promoted = settings.tray_promoted;
            app.manage(Store(Mutex::new(settings)));
            let snapshot = stored(&handle);
            apply(&snapshot);
            record_setup(&handle, &snapshot);
            platform::start(handle.clone());
            let tray = tray::build(
                &handle,
                snapshot.config.enabled,
                handle.autolaunch().is_enabled().unwrap_or(false),
            )?;
            app.manage(tray);
            app.on_menu_event(|app, event| on_menu(app, event.id().as_ref()));
            app.on_tray_icon_event(|app, event| {
                #[cfg(not(target_os = "macos"))]
                if matches!(
                    event,
                    tauri::tray::TrayIconEvent::Click {
                        button: tauri::tray::MouseButton::Left,
                        button_state: tauri::tray::MouseButtonState::Up,
                        ..
                    }
                ) {
                    show(app);
                }
                #[cfg(target_os = "macos")]
                let _ = (app, event);
            });
            #[cfg(target_os = "macos")]
            app.set_menu(mac_menu(&handle)?)?;
            #[cfg(windows)]
            {
                tray::watch_taskbar(handle.clone());
                if !promoted {
                    let handle = handle.clone();
                    std::thread::spawn(move || {
                        // Explorer writes the icon's settings key a moment after it first appears.
                        for _ in 0..20 {
                            std::thread::sleep(std::time::Duration::from_millis(500));
                            if tray::promote() {
                                applog::info("tray icon promoted out of the overflow");
                                let store = handle.state::<Store>();
                                let mut settings = store.0.lock().unwrap();
                                settings.tray_promoted = true;
                                write_settings(&handle, &settings);
                                drop(settings);
                                let again = handle.clone();
                                let _ = handle.run_on_main_thread(move || tray::reshow(&again));
                                return;
                            }
                        }
                    });
                }
            }
            #[cfg(not(windows))]
            let _ = promoted;
            if std::env::args().any(|arg| arg == "--hidden") {
                #[cfg(target_os = "macos")]
                let _ = handle.set_activation_policy(tauri::ActivationPolicy::Accessory);
            } else {
                show(&handle);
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
