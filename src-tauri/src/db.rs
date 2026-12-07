use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::edges::Link;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Config {
    pub enabled: bool,
    pub links: Vec<Link>,
}

impl Default for Config {
    fn default() -> Self {
        Config { enabled: true, links: vec![] }
    }
}

pub(crate) fn read(path: &Path) -> Config {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub(crate) fn write(path: &Path, config: &Config) -> std::io::Result<()> {
    fs::create_dir_all(path.parent().expect("config path has a parent"))?;
    fs::write(path, serde_json::to_string_pretty(config)?)
}
