use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::{edges::Link, monitor::Monitor};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Config {
    pub enabled: bool,
    pub links: Vec<Link>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            enabled: true,
            links: vec![],
        }
    }
}

pub(crate) fn read(path: &Path, monitors: &[Monitor]) -> Config {
    let mut config: Config = fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut migrated = false;
    for edge in config
        .links
        .iter_mut()
        .flat_map(|link| [&mut link.a, &mut link.b])
    {
        if let Some(monitor) = monitors
            .iter()
            .find(|monitor| monitor.name == edge.monitor && monitor.id != edge.monitor)
        {
            edge.monitor.clone_from(&monitor.id);
            migrated = true;
        }
    }
    if migrated {
        let _ = write(path, &config);
    }
    config
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        border::Border,
        edges::{Edge, Side},
    };

    #[test]
    fn migrates_monitor_names_only() {
        let path = std::env::temp_dir().join(format!("ned-migration-{}.json", std::process::id()));
        let edge = |monitor: &str| Edge {
            monitor: monitor.into(),
            side: Side::Left,
            start: 0.0,
            end: 1.0,
        };
        let config = Config {
            enabled: true,
            links: vec![
                Link {
                    a: edge("Display 1"),
                    b: edge("stable-2"),
                },
                Link {
                    a: edge("unknown"),
                    b: edge("stable-1"),
                },
            ],
        };
        write(&path, &config).unwrap();
        let monitors = [
            Monitor {
                id: "stable-1".into(),
                name: "Display 1".into(),
                border: Border {
                    left: 0,
                    top: 0,
                    right: 1,
                    bottom: 1,
                },
                width: 1,
                height: 1,
            },
            Monitor {
                id: "stable-2".into(),
                name: "Display 2".into(),
                border: Border {
                    left: 1,
                    top: 0,
                    right: 2,
                    bottom: 1,
                },
                width: 1,
                height: 1,
            },
        ];
        let migrated = read(&path, &monitors);
        assert_eq!(migrated.links[0].a.monitor, "stable-1");
        assert_eq!(migrated.links[0].b.monitor, "stable-2");
        assert_eq!(migrated.links[1].a.monitor, "unknown");
        assert_eq!(migrated.links[1].b.monitor, "stable-1");
        std::fs::remove_file(path).unwrap();
    }
}

pub(crate) fn write(path: &Path, config: &Config) -> std::io::Result<()> {
    fs::create_dir_all(path.parent().expect("config path has a parent"))?;
    fs::write(path, serde_json::to_string_pretty(config)?)
}
