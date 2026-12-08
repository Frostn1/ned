use std::collections::HashSet;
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

pub(crate) fn active_links(links: &[Link], connected: &HashSet<String>) -> Vec<Link> {
    links
        .iter()
        .filter(|link| connected.contains(&link.a.monitor) && connected.contains(&link.b.monitor))
        .cloned()
        .collect()
}

pub(crate) fn merge_links(stored: &[Link], ui: &[Link], connected: &HashSet<String>) -> Vec<Link> {
    ui.iter()
        .cloned()
        .chain(
            stored
                .iter()
                .filter(|link| {
                    !connected.contains(&link.a.monitor) || !connected.contains(&link.b.monitor)
                })
                .cloned(),
        )
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        border::Border,
        edges::{Edge, Side},
    };

    fn link(a: &str, b: &str) -> Link {
        let edge = |monitor: &str| Edge {
            monitor: monitor.into(),
            side: Side::Left,
            start: 0.0,
            end: 1.0,
        };
        Link {
            a: edge(a),
            b: edge(b),
            disabled: false,
        }
    }

    #[test]
    fn disconnected_portal_is_inactive_but_survives_save() {
        let stored = vec![link("a", "b")];
        let disconnected = HashSet::from(["a".into()]);
        assert!(active_links(&stored, &disconnected).is_empty());
        let saved = merge_links(&stored, &[], &disconnected);
        assert_eq!(saved, stored);
    }

    #[test]
    fn reconnected_portal_is_active_again() {
        let stored = vec![link("a", "b")];
        let disconnected = HashSet::from(["a".into()]);
        let saved = merge_links(&stored, &[], &disconnected);
        let reconnected = HashSet::from(["a".into(), "b".into()]);
        assert_eq!(active_links(&saved, &reconnected), stored);
    }

    #[test]
    fn saving_setup_b_does_not_drop_setup_a() {
        let setup_a = link("a", "b");
        let setup_b = link("c", "d");
        let connected = HashSet::from(["c".into(), "d".into()]);
        assert_eq!(
            merge_links(&[setup_a.clone()], &[setup_b.clone()], &connected),
            vec![setup_b, setup_a]
        );
    }

    #[test]
    fn new_setup_only_sees_links_whose_displays_are_present() {
        let links = vec![link("a", "b"), link("a", "gone")];
        let connected = HashSet::from(["a".into(), "b".into()]);
        assert_eq!(active_links(&links, &connected), vec![links[0].clone()]);
    }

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
                    disabled: false,
                },
                Link {
                    a: edge("unknown"),
                    b: edge("stable-1"),
                    disabled: false,
                },
            ],
        };
        write(&path, &config).unwrap();
        let monitors = [
            Monitor {
                id: "stable-1".into(),
                name: "Display 1".into(),
                model: "Display 1".into(),
                scale: 1.0,
                primary: true,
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
                model: "Display 2".into(),
                scale: 1.0,
                primary: false,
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
