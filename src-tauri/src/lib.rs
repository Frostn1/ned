mod border;
mod db;
mod edges;
mod enum_monitors;
mod hook;
mod monitor;

use std::path::PathBuf;
use std::sync::atomic::Ordering;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::db::Config;
use crate::enum_monitors::list_monitors;
use crate::monitor::Monitor;

#[derive(Serialize)]
struct Snapshot {
    monitors: Vec<Monitor>,
    config: Config,
}

fn config_path(app: &AppHandle) -> PathBuf {
    app.path().app_data_dir().expect("no app data folder").join("links.json")
}

fn apply(config: &Config) -> Vec<Monitor> {
    let monitors = list_monitors();
    hook::set_state(monitors.clone(), config.links.clone());
    hook::ENABLED.store(config.enabled, Ordering::Relaxed);
    monitors
}

/// Re-reads the monitor layout too, so the UI picks up a display change on open.
#[tauri::command]
fn load(app: AppHandle) -> Snapshot {
    let config = db::read(&config_path(&app));
    Snapshot { monitors: apply(&config), config }
}

#[tauri::command]
fn save(app: AppHandle, config: Config) -> Result<(), String> {
    apply(&config);
    db::write(&config_path(&app), &config).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![load, save])
        .setup(|app| {
            apply(&db::read(&config_path(app.handle())));
            hook::start();
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
