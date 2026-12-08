use serde::{Deserialize, Serialize};

use crate::border::Border;
use crate::monitor::Monitor;

/// How far inside the target edge the cursor lands, so arriving does not count as leaving.
const INSET: i32 = 4;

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

/// Works both ways: leaving through `a` comes out of `b`, and leaving through `b` comes out of `a`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct Link {
    pub a: Edge,
    pub b: Edge,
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
fn leaves(b: &Border, e: &Edge, from: Point, to: Point) -> bool {
    let (first, last) = pixels(b, e);
    let a = along(e.side, to);
    if a < first || a > last {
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
fn map(src: &Border, exit: &Edge, p: Point, dst: &Border, entry: &Edge) -> Point {
    let (s_first, s_last) = pixels(src, exit);
    let (d_first, d_last) = pixels(dst, entry);
    let offset = (along(exit.side, p) - s_first) as i64;
    let s_range = (s_last - s_first).max(1) as i64;
    let mapped = d_first + ((offset * (d_last - d_first) as i64 + s_range / 2) / s_range) as i32;
    match entry.side {
        Side::Left => Point {
            x: dst.left + INSET,
            y: mapped,
        },
        Side::Right => Point {
            x: dst.right - 1 - INSET,
            y: mapped,
        },
        Side::Top => Point {
            x: mapped,
            y: dst.top + INSET,
        },
        Side::Bottom => Point {
            x: mapped,
            y: dst.bottom - 1 - INSET,
        },
    }
}

/// Where the cursor should jump for a move from `from` to `to`, if that move leaves a linked edge.
pub(crate) fn teleport(
    monitors: &[Monitor],
    links: &[Link],
    from: Point,
    to: Point,
) -> Option<Point> {
    let border = |id: &str| monitors.iter().find(|m| m.id == id).map(|m| &m.border);
    let source = monitors.iter().find(|m| contains(&m.border, from))?;
    for link in links {
        for (exit, entry) in [(&link.a, &link.b), (&link.b, &link.a)] {
            if exit.monitor != source.id || !leaves(&source.border, exit, from, to) {
                continue;
            }
            let dst = border(&entry.monitor)?;
            return Some(map(&source.border, exit, to, dst, entry));
        }
    }
    None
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
        }
    }

    fn p(x: i32, y: i32) -> Point {
        Point { x, y }
    }

    #[test]
    fn wraps_main_right_to_second_left_proportionally() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        let go = |y| teleport(&desk(), &links, p(2550, y), p(2559, y));
        assert_eq!(go(0), Some(p(-1920 + INSET, 139)));
        assert_eq!(go(1439), Some(p(-1920 + INSET, 139 + 1079)));
        assert_eq!(go(720), Some(p(-1920 + INSET, 139 + 540)));
    }

    #[test]
    fn link_works_in_reverse() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        let got = teleport(&desk(), &links, p(-1915, 139 + 540), p(-1920, 139 + 540));
        assert_eq!(got, Some(p(2559 - INSET, 720)));
    }

    #[test]
    fn moving_along_or_away_from_an_edge_does_not_jump() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        assert_eq!(teleport(&desk(), &links, p(2559, 100), p(2559, 110)), None);
        assert_eq!(teleport(&desk(), &links, p(2559, 100), p(2550, 100)), None);
        assert_eq!(teleport(&desk(), &links, p(2000, 100), p(2010, 100)), None);
    }

    #[test]
    fn landing_point_does_not_trigger_the_way_back() {
        let links = [link("main", Side::Right, "second", Side::Left)];
        let landed = teleport(&desk(), &links, p(2550, 720), p(2559, 720)).unwrap();
        let nudge = p(landed.x + 1, landed.y);
        assert_eq!(teleport(&desk(), &links, landed, nudge), None);
    }

    #[test]
    fn crossing_into_a_neighbour_is_caught() {
        // Main's left edge touches the second monitor between y=139 and y=1219.
        let links = [link("main", Side::Left, "main", Side::Right)];
        assert_eq!(
            teleport(&desk(), &links, p(2, 700), p(-3, 700)),
            Some(p(2559 - INSET, 700))
        );
    }

    #[test]
    fn horizontal_edge_maps_onto_vertical_edge() {
        let links = [link("main", Side::Top, "second", Side::Right)];
        let got = teleport(&desk(), &links, p(1280, 5), p(1280, 0));
        assert_eq!(got, Some(p(-1 - INSET, 139 + 540)));
        let got = teleport(&desk(), &links, p(2559, 5), p(2559, 0));
        assert_eq!(got, Some(p(-1 - INSET, 139 + 1079)));
    }

    #[test]
    fn partial_spans_map_onto_each_other() {
        // Lower half of main's right edge to the middle half of second's left edge.
        let links = [Link {
            a: end("main", Side::Right, 0.5, 1.0),
            b: end("second", Side::Left, 0.25, 0.75),
        }];
        let go = |y| teleport(&desk(), &links, p(2550, y), p(2559, y));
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
                b: end("second", Side::Left, 0.0, 1.0)
            }
        );
    }

    #[test]
    fn unlinked_edges_and_unknown_monitors_do_nothing() {
        let links = [link("main", Side::Right, "gone", Side::Left)];
        assert_eq!(teleport(&desk(), &links, p(2550, 720), p(2559, 720)), None);
        assert_eq!(teleport(&desk(), &[], p(2550, 720), p(2559, 720)), None);
    }
}
