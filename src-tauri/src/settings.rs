use std::{collections::HashSet, fs, path::Path};

use serde::{Deserialize, Serialize};

use crate::{
    edges::{Link, Tuning},
    monitor::Monitor,
};

pub(crate) const REFRESH_CHOICES: [u32; 3] = [1, 2, 5];
pub(crate) const MAX_INSET: i32 = 64;
pub(crate) const MAX_DEADZONE: i32 = 200;

#[cfg(target_os = "macos")]
pub(crate) const DEFAULT_HOTKEY: &str = "Cmd+Alt+N";
#[cfg(not(target_os = "macos"))]
pub(crate) const DEFAULT_HOTKEY: &str = "Ctrl+Alt+N";

/// One display as it was seen in a setup, so the Setups list can name displays that are unplugged now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Display {
    pub id: String,
    pub model: String,
}

/// A monitor setup ned has seen: the set of connected displays, keyed by their sorted ids.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Setup {
    pub key: String,
    pub name: String,
    pub displays: Vec<Display>,
}

/// What the user can change in Settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Prefs {
    pub hotkey: String,
    pub live_screens: bool,
    pub refresh_secs: u32,
    pub inset: i32,
    pub deadzone: i32,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs {
            hotkey: DEFAULT_HOTKEY.into(),
            live_screens: true,
            refresh_secs: 1,
            inset: Tuning::default().inset,
            deadzone: Tuning::default().deadzone,
        }
    }
}

impl Prefs {
    /// Values from an old or hand-edited file are pulled back into range instead of rejected.
    pub(crate) fn clean(mut self) -> Self {
        if !REFRESH_CHOICES.contains(&self.refresh_secs) {
            self.refresh_secs = *REFRESH_CHOICES
                .iter()
                .min_by_key(|choice| choice.abs_diff(self.refresh_secs))
                .unwrap();
        }
        self.inset = self.inset.clamp(0, MAX_INSET);
        self.deadzone = self.deadzone.clamp(0, MAX_DEADZONE);
        self.hotkey = self.hotkey.trim().to_string();
        self
    }

    pub(crate) fn tuning(&self) -> Tuning {
        Tuning {
            inset: self.inset,
            deadzone: self.deadzone,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Settings {
    #[serde(flatten)]
    pub prefs: Prefs,
    pub setups: Vec<Setup>,
    /// Set once ned has moved its tray icon out of the overflow, so a later choice by the user sticks.
    pub tray_promoted: bool,
}

/// A setup as the Settings view lists it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SetupView {
    pub key: String,
    pub name: String,
    pub displays: Vec<String>,
    pub portals: usize,
    pub current: bool,
}

pub(crate) fn read(path: &Path) -> Settings {
    let mut settings: Settings = fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    settings.prefs = settings.prefs.clean();
    settings
}

pub(crate) fn write(path: &Path, settings: &Settings) -> std::io::Result<()> {
    fs::create_dir_all(path.parent().expect("settings path has a parent"))?;
    fs::write(path, serde_json::to_string_pretty(settings)?)
}

pub(crate) fn key_of<'a>(ids: impl IntoIterator<Item = &'a str>) -> String {
    let mut ids: Vec<_> = ids.into_iter().collect();
    ids.sort_unstable();
    ids.dedup();
    ids.join("|")
}

fn default_name(models: &[String]) -> String {
    match models.len() {
        0 => "No displays".into(),
        1 => models[0].clone(),
        _ => models.join(" + "),
    }
}

impl Settings {
    /// Adds the connected displays as a setup the first time they are seen. True when anything changed.
    pub(crate) fn record(&mut self, monitors: &[Monitor]) -> bool {
        if monitors.is_empty() {
            return false;
        }
        let key = key_of(monitors.iter().map(|m| m.id.as_str()));
        let mut sorted: Vec<_> = monitors.iter().collect();
        sorted.sort_by_key(|m| (m.border.left, m.border.top));
        let displays: Vec<_> = sorted
            .iter()
            .map(|m| Display {
                id: m.id.clone(),
                model: m.model.clone(),
            })
            .collect();
        if let Some(setup) = self.setups.iter_mut().find(|s| s.key == key) {
            if setup.displays == displays {
                return false;
            }
            setup.displays = displays;
            return true;
        }
        let models: Vec<_> = displays.iter().map(|d| d.model.clone()).collect();
        self.setups.push(Setup {
            key,
            name: default_name(&models),
            displays,
        });
        true
    }

    /// Portals saved before setups were tracked belong to no setup yet. Each group of displays they
    /// join becomes an earlier setup, so they show up in the list and can be deleted.
    pub(crate) fn adopt(&mut self, links: &[Link]) -> bool {
        let known: HashSet<&str> = self
            .setups
            .iter()
            .flat_map(|s| s.displays.iter().map(|d| d.id.as_str()))
            .collect();
        let mut groups: Vec<HashSet<String>> = Vec::new();
        for link in links {
            if known.contains(link.a.monitor.as_str()) && known.contains(link.b.monitor.as_str()) {
                continue;
            }
            let ends = [link.a.monitor.clone(), link.b.monitor.clone()];
            let (mut touching, rest): (Vec<_>, Vec<_>) = groups
                .into_iter()
                .partition(|g| ends.iter().any(|e| g.contains(e)));
            let mut merged: HashSet<String> = ends.into_iter().collect();
            for group in touching.drain(..) {
                merged.extend(group);
            }
            groups = rest;
            groups.push(merged);
        }
        let added = !groups.is_empty();
        for group in groups {
            let mut ids: Vec<_> = group.into_iter().collect();
            ids.sort();
            let key = key_of(ids.iter().map(String::as_str));
            if self.setups.iter().any(|s| s.key == key) {
                continue;
            }
            self.setups.push(Setup {
                key,
                name: "Earlier setup".into(),
                displays: ids
                    .into_iter()
                    .enumerate()
                    .map(|(i, id)| Display {
                        id,
                        model: format!("Display {}", i + 1),
                    })
                    .collect(),
            });
        }
        added
    }

    pub(crate) fn rename(&mut self, key: &str, name: &str) -> bool {
        let name = name.trim();
        match self.setups.iter_mut().find(|s| s.key == key) {
            Some(setup) if !name.is_empty() => {
                setup.name = name.chars().take(60).collect();
                true
            }
            _ => false,
        }
    }

    /// Forgets a setup that is not connected now, with the portals only it had.
    /// Returns the links to keep. A portal stays while another remembered setup still has both its displays.
    pub(crate) fn delete(
        &mut self,
        key: &str,
        links: &[Link],
        current: &str,
    ) -> Option<Vec<Link>> {
        if key == current {
            return None;
        }
        let index = self.setups.iter().position(|s| s.key == key)?;
        let removed = self.setups.remove(index);
        let ids = |s: &Setup| s.displays.iter().map(|d| d.id.clone()).collect::<HashSet<_>>();
        let gone = ids(&removed);
        let others: Vec<_> = self.setups.iter().map(ids).collect();
        let current: HashSet<String> = current.split('|').map(String::from).collect();
        Some(
            links
                .iter()
                .filter(|link| {
                    let ends = [&link.a.monitor, &link.b.monitor];
                    let in_removed = ends.iter().all(|e| gone.contains(*e));
                    let elsewhere = others
                        .iter()
                        .chain(Some(&current))
                        .any(|set| ends.iter().all(|e| set.contains(*e)));
                    !in_removed || elsewhere
                })
                .cloned()
                .collect(),
        )
    }

    pub(crate) fn views(&self, links: &[Link], current: &str) -> Vec<SetupView> {
        let mut views: Vec<_> = self
            .setups
            .iter()
            .map(|setup| {
                let ids: HashSet<&str> = setup.displays.iter().map(|d| d.id.as_str()).collect();
                SetupView {
                    key: setup.key.clone(),
                    name: setup.name.clone(),
                    displays: setup.displays.iter().map(|d| d.model.clone()).collect(),
                    portals: links
                        .iter()
                        .filter(|l| {
                            ids.contains(l.a.monitor.as_str()) && ids.contains(l.b.monitor.as_str())
                        })
                        .count(),
                    current: setup.key == current,
                }
            })
            .collect();
        views.sort_by_key(|v| !v.current);
        views
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        border::Border,
        edges::{Edge, Side},
    };

    fn monitor(id: &str, left: i32) -> Monitor {
        Monitor {
            id: id.into(),
            name: id.into(),
            model: format!("Model {id}"),
            scale: 1.0,
            primary: left == 0,
            border: Border {
                left,
                top: 0,
                right: left + 100,
                bottom: 100,
            },
            width: 100,
            height: 100,
        }
    }

    fn link(a: &str, b: &str) -> Link {
        let edge = |monitor: &str, side| Edge {
            monitor: monitor.into(),
            side,
            start: 0.0,
            end: 1.0,
        };
        Link {
            a: edge(a, Side::Right),
            b: edge(b, Side::Left),
            disabled: false,
        }
    }

    #[test]
    fn records_each_setup_once_with_its_displays_left_to_right() {
        let mut settings = Settings::default();
        assert!(settings.record(&[monitor("b", 100), monitor("a", 0)]));
        assert!(!settings.record(&[monitor("a", 0), monitor("b", 100)]));
        assert_eq!(settings.setups.len(), 1);
        assert_eq!(settings.setups[0].key, "a|b");
        assert_eq!(settings.setups[0].name, "Model a + Model b");
        assert!(settings.record(&[monitor("a", 0)]));
        assert_eq!(settings.setups.len(), 2);
    }

    #[test]
    fn counts_portals_and_marks_the_current_setup() {
        let mut settings = Settings::default();
        settings.record(&[monitor("a", 0), monitor("b", 100)]);
        settings.record(&[monitor("c", 0)]);
        let links = [link("a", "b"), link("a", "a"), link("c", "c"), link("a", "c")];
        let views = settings.views(&links, "c");
        assert_eq!(views[0].key, "c");
        assert!(views[0].current);
        assert_eq!(views[0].portals, 1);
        assert_eq!(views[1].portals, 2);
        assert!(!views[1].current);
    }

    #[test]
    fn deleting_a_setup_drops_only_its_own_portals() {
        let mut settings = Settings::default();
        settings.record(&[monitor("a", 0), monitor("b", 100)]);
        settings.record(&[monitor("a", 0)]);
        settings.record(&[monitor("c", 0)]);
        let links = vec![link("a", "b"), link("a", "a"), link("c", "c")];
        assert_eq!(settings.delete("c", &links, "c"), None, "the current setup stays");
        let kept = settings.delete("a|b", &links, "c").unwrap();
        assert_eq!(kept, vec![link("a", "a"), link("c", "c")]);
        assert_eq!(settings.setups.len(), 2);
    }

    #[test]
    fn rename_trims_and_ignores_blank_names() {
        let mut settings = Settings::default();
        settings.record(&[monitor("a", 0)]);
        assert!(settings.rename("a", "  Desk  "));
        assert_eq!(settings.setups[0].name, "Desk");
        assert!(!settings.rename("a", "   "));
        assert!(!settings.rename("missing", "x"));
        assert_eq!(settings.setups[0].name, "Desk");
    }

    #[test]
    fn portals_from_before_setups_become_earlier_setups() {
        let mut settings = Settings::default();
        settings.record(&[monitor("a", 0)]);
        let links = [link("a", "a"), link("x", "y"), link("y", "z"), link("q", "q")];
        assert!(settings.adopt(&links));
        assert_eq!(settings.setups.len(), 3);
        assert!(settings.setups.iter().any(|s| s.key == "x|y|z"));
        assert!(settings.setups.iter().any(|s| s.key == "q"));
        assert!(!settings.adopt(&links));
    }

    #[test]
    fn out_of_range_prefs_are_pulled_back() {
        let prefs = Prefs {
            hotkey: " Ctrl+Alt+N ".into(),
            live_screens: false,
            refresh_secs: 4,
            inset: -3,
            deadzone: 9000,
        }
        .clean();
        assert_eq!(prefs.refresh_secs, 5);
        assert_eq!(prefs.inset, 0);
        assert_eq!(prefs.deadzone, MAX_DEADZONE);
        assert_eq!(prefs.hotkey, "Ctrl+Alt+N");
    }

    #[test]
    fn settings_round_trip_and_missing_fields_default() {
        let settings: Settings = serde_json::from_str(r#"{"inset": 9}"#).unwrap();
        assert_eq!(settings.prefs.inset, 9);
        assert_eq!(settings.prefs.refresh_secs, 1);
        assert!(settings.prefs.live_screens);
        let path = std::env::temp_dir().join(format!("ned-settings-{}.json", std::process::id()));
        write(&path, &settings).unwrap();
        assert_eq!(read(&path), settings);
        std::fs::remove_file(path).unwrap();
    }
}
