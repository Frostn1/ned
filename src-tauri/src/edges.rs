use serde::{Deserialize, Serialize};

use crate::border::Border;
use crate::monitor::Monitor;

/// How far inside the target edge the cursor lands by default, so arriving does not count as leaving.
#[cfg(test)]
const INSET: i32 = 4;

/// The user's crossing settings: how far inside the target edge the cursor lands, and how many
/// pixels next to each screen corner never teleport.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Tuning {
    pub inset: i32,
    pub deadzone: i32,
}

impl Default for Tuning {
    fn default() -> Self {
        Tuning {
            inset: 4,
            deadzone: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Side {
    Left,
    Right,
    Top,
    Bottom,
}

fn full_start() -> f64 {
    0.0
}

fn full_end() -> f64 {
    1.0
}

/// One end of a portal: the part of a monitor edge from `start` to `end`, as fractions along it
/// (left to right, top to bottom). Links saved before spans existed cover the whole edge.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Edge {
    pub monitor: String,
    pub side: Side,
    #[serde(default = "full_start")]
    pub start: f64,
    #[serde(default = "full_end")]
    pub end: f64,
}

fn is_false(value: &bool) -> bool {
    !value
}

/// Works both ways: leaving through `a` comes out of `b`, and leaving through `b` comes out of `a`.
/// A disabled link stays saved and drawn but never teleports.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Link {
    pub a: Edge,
    pub b: Edge,
    #[serde(default, skip_serializing_if = "is_false")]
    pub disabled: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Point {
    pub x: i32,
    pub y: i32,
}

// Borders are Win32 RECTs: right and bottom are one past the last pixel.
fn contains(b: &Border, p: Point) -> bool {
    p.x >= b.left && p.x < b.right && p.y >= b.top && p.y < b.bottom
}

/// First and last pixel of the portal end along its edge.
fn pixels(b: &Border, e: &Edge) -> (i32, i32) {
    let (first, len) = match e.side {
        Side::Left | Side::Right => (b.top, b.bottom - b.top),
        Side::Top | Side::Bottom => (b.left, b.right - b.left),
    };
    let at = |f: f64| first + (f.clamp(0.0, 1.0) * (len - 1) as f64).round() as i32;
    (at(e.start), at(e.end))
}

fn along(side: Side, p: Point) -> i32 {
    match side {
        Side::Left | Side::Right => p.y,
        Side::Top | Side::Bottom => p.x,
    }
}

/// True when a move from `from` (inside `b`) to `to` goes out through the portal end `e`.
/// `to` may sit on the last pixel (Windows clamps at a dead edge) or beyond it (a neighbour monitor).
/// The `deadzone` pixels at either end of the monitor edge never count, so screen corners stay reachable.
fn leaves(b: &Border, e: &Edge, from: Point, to: Point, deadzone: i32) -> bool {
    let (first, last) = pixels(b, e);
    let a = along(e.side, to);
    if a < first || a > last {
        return false;
    }
    let (edge_first, edge_last) = match e.side {
        Side::Left | Side::Right => (b.top, b.bottom - 1),
        Side::Top | Side::Bottom => (b.left, b.right - 1),
    };
    if deadzone > 0 && (a < edge_first + deadzone || a > edge_last - deadzone) {
        return false;
    }
    match e.side {
        Side::Left => to.x <= b.left && to.x < from.x,
        Side::Right => to.x >= b.right - 1 && to.x > from.x,
        Side::Top => to.y <= b.top && to.y < from.y,
        Side::Bottom => to.y >= b.bottom - 1 && to.y > from.y,
    }
}

/// The point just inside the portal end `entry` at the same fraction along it as `p` is along `exit`.
fn map(src: &Border, exit: &Edge, p: Point, dst: &Border, entry: &Edge, inset: i32) -> Point {
    let (s_first, s_last) = pixels(src, exit);
    let (d_first, d_last) = pixels(dst, entry);
    let offset = (along(exit.side, p) - s_first) as i64;
    let s_range = (s_last - s_first).max(1) as i64;
    let mapped = d_first + ((offset * (d_last - d_first) as i64 + s_range / 2) / s_range) as i32;
    match entry.side {
        Side::Left => Point {
            x: dst.left + inset,
            y: mapped,
        },
        Side::Right => Point {
            x: dst.right - 1 - inset,
            y: mapped,
        },
        Side::Top => Point {
            x: mapped,
            y: dst.top + inset,
        },
        Side::Bottom => Point {
            x: mapped,
            y: dst.bottom - 1 - inset,
        },
    }
}

/// Where the cursor should jump for a move from `from` to `to`, if that move leaves a linked edge.
/// Disabled links are skipped.
pub(crate) fn teleport(
    monitors: &[Monitor],
    links: &[Link],
    tuning: Tuning,
    from: Point,
    to: Point,
) -> Option<Point> {
    let border = |id: &str| monitors.iter().find(|m| m.id == id).map(|m| &m.border);
    let source = monitors.iter().find(|m| contains(&m.border, from))?;
    for link in links.iter().filter(|link| !link.disabled) {
        for (exit, entry) in [(&link.a, &link.b), (&link.b, &link.a)] {
            if exit.monitor != source.id
                || !leaves(&source.border, exit, from, to, tuning.deadzone)
            {
                continue;
            }
            let dst = border(&entry.monitor)?;
            return Some(map(&source.border, exit, to, dst, entry, tuning.inset));
        }
    }
    None
}

/// What the mouse hook does with a move: nothing at all while ned is switched off.
pub(crate) fn route(
    enabled: bool,
    monitors: &[Monitor],
    links: &[Link],
    tuning: Tuning,
    from: Point,
    to: Point,
) -> Option<Point> {
    if !enabled {
        return None;
    }
    teleport(monitors, links, tuning, from, to)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Sean's desk: main 2560x1440 at (0,0), second 1920x1080 at (-1920,139).
    fn desk() -> Vec<Monitor> {
        let m = |name: &str, left, top, width, height| Monitor {
            id: name.into(),
            name: name.into(),
            model: name.into(),
            scale: 1.0,
            primary: name == "main",
            border: Border {
                left,
                top,
                right: left + width,
                bottom: top + height,
            },
            width,
            height,
        };
        vec![
            m("main", 0, 0, 2560, 1440),
            m("second", -1920, 139, 1920, 1080),
        ]
    }

    fn end(monitor: &str, side: Side, start: f64, end: f64) -> Edge {
        Edge {
            monitor: monitor.into(),
            side,
            start,
            end,
        }
    }

    fn link(am: &str, a: Side, bm: &str, b: Side) -> Link {
        Link {
            a: end(am, a, 0.0, 1.0),
            b: end(bm, b, 0.0, 1.0),
            disabled: false,
        }
    }

    fn p(x: i32, y: i32) -> Point {
        Point { x, y }
    }

    const T: Tuning = Tuning {
        inset: INSET,
        deadzone: 0,
    };

    #[test]
    fn wraps_main_right_to_second_left_proportionally() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        let go = |y| teleport(&desk(), &links, T, p(2550, y), p(2559, y));
        assert_eq!(go(0), Some(p(-1920 + INSET, 139)));
        assert_eq!(go(1439), Some(p(-1920 + INSET, 139 + 1079)));
        assert_eq!(go(720), Some(p(-1920 + INSET, 139 + 540)));
    }

    #[test]
    fn link_works_in_reverse() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        let got = teleport(&desk(), &links, T, p(-1915, 139 + 540), p(-1920, 139 + 540));
        assert_eq!(got, Some(p(2559 - INSET, 720)));
    }

    #[test]
    fn moving_along_or_away_from_an_edge_does_not_jump() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        assert_eq!(teleport(&desk(), &links, T, p(2559, 100), p(2559, 110)), None);
        assert_eq!(teleport(&desk(), &links, T, p(2559, 100), p(2550, 100)), None);
        assert_eq!(teleport(&desk(), &links, T, p(2000, 100), p(2010, 100)), None);
    }

    #[test]
    fn landing_point_does_not_trigger_the_way_back() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        let landed = teleport(&desk(), &links, T, p(2550, 720), p(2559, 720)).unwrap();
        let nudge = p(landed.x + 1, landed.y);
        assert_eq!(teleport(&desk(), &links, T, landed, nudge), None);
    }

    #[test]
    fn crossing_into_a_neighbour_is_caught() {
        // Main's left edge touches the second monitor between y=139 and y=1219.
        let links = [link("main", Side::Left, "main", Side::Right)];
        assert_eq!(
            teleport(&desk(), &links, T, p(2, 700), p(-3, 700)),
            Some(p(2559 - INSET, 700))
        );
    }

    #[test]
    fn horizontal_edge_maps_onto_vertical_edge() {
        let links = [link("main", Side::Top, "second", Side::Right)];
        let got = teleport(&desk(), &links, T, p(1280, 5), p(1280, 0));
        assert_eq!(got, Some(p(-1 - INSET, 139 + 540)));
        let got = teleport(&desk(), &links, T, p(2559, 5), p(2559, 0));
        assert_eq!(got, Some(p(-1 - INSET, 139 + 1079)));
    }

    #[test]
    fn partial_spans_map_onto_each_other() {
        // Lower half of main's right edge to the middle half of second's left edge.
        let links = [Link {
            a: end("main", Side::Right, 0.5, 1.0),
            b: end("second", Side::Left, 0.25, 0.75),
            disabled: false,
        }];
        let go = |y| teleport(&desk(), &links, T, p(2550, y), p(2559, y));
        assert_eq!(go(100), None, "upper half is not part of the portal");
        assert_eq!(go(720), Some(p(-1920 + INSET, 139 + 270)));
        assert_eq!(go(1439), Some(p(-1920 + INSET, 139 + 809)));
        assert_eq!(go(1080), Some(p(-1920 + INSET, 139 + 540)));
    }

    #[test]
    fn links_saved_before_spans_cover_the_whole_edge() {
        let old =
            r#"{"a":{"monitor":"main","side":"right"},"b":{"monitor":"second","side":"left"}}"#;
        let link: Link = serde_json::from_str(old).unwrap();
        assert_eq!(
            link,
            Link {
                a: end("main", Side::Right, 0.0, 1.0),
                b: end("second", Side::Left, 0.0, 1.0),
                disabled: false,
            }
        );
    }

    #[test]
    fn unlinked_edges_and_unknown_monitors_do_nothing() {
        let links = [link("main", Side::Right, "gone", Side::Left)];
        assert_eq!(teleport(&desk(), &links, T, p(2550, 720), p(2559, 720)), None);
        assert_eq!(teleport(&desk(), &[], T, p(2550, 720), p(2559, 720)), None);
    }

    #[test]
    fn disabled_portal_does_not_teleport_but_others_still_do() {
        let mut off = link("main", Side::Right, "second", Side::Left);
        off.disabled = true;
        let on = link("main", Side::Top, "second", Side::Bottom);
        let links = [off.clone(), on];
        assert_eq!(teleport(&desk(), &links, T, p(2550, 720), p(2559, 720)), None);
        assert_eq!(
            teleport(&desk(), &links, T, p(-1915, 679), p(-1920, 679)),
            None,
            "a disabled portal is off in both directions"
        );
        assert!(teleport(&desk(), &links, T, p(1280, 5), p(1280, 0)).is_some());
        assert!(route(true, &desk(), &links, T, p(1280, 5), p(1280, 0)).is_some());
        assert_eq!(route(true, &desk(), &[off], T, p(2550, 720), p(2559, 720)), None);
    }

    #[test]
    fn disabled_flag_round_trips_and_defaults_to_enabled() {
        let mut l = link("main", Side::Right, "second", Side::Left);
        assert!(!serde_json::to_string(&l).unwrap().contains("disabled"));
        l.disabled = true;
        let back: Link = serde_json::from_str(&serde_json::to_string(&l).unwrap()).unwrap();
        assert!(back.disabled);
    }

    #[test]
    fn switched_off_nothing_teleports() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        assert_eq!(route(false, &desk(), &links, T, p(2550, 720), p(2559, 720)), None);
        assert_eq!(
            route(true, &desk(), &links, T, p(2550, 720), p(2559, 720)),
            Some(p(-1920 + INSET, 139 + 540))
        );
    }

    #[test]
    fn inset_setting_moves_the_landing_point() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        let deep = Tuning {
            inset: 20,
            deadzone: 0,
        };
        assert_eq!(
            teleport(&desk(), &links, deep, p(2550, 720), p(2559, 720)),
            Some(p(-1920 + 20, 139 + 540))
        );
    }

    #[test]
    fn corner_deadzone_lets_the_cursor_reach_corners() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        let corners = Tuning {
            inset: INSET,
            deadzone: 40,
        };
        let go = |y| teleport(&desk(), &links, corners, p(2550, y), p(2559, y));
        assert_eq!(go(0), None);
        assert_eq!(go(39), None);
        assert!(go(40).is_some());
        assert!(go(1399).is_some());
        assert_eq!(go(1400), None);
        assert_eq!(go(1439), None);
    }
}
