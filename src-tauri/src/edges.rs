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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Edge {
    pub monitor: String,
    pub side: Side,
}

/// Works both ways: leaving through `a` comes out of `b`, and leaving through `b` comes out of `a`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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

/// Start and length of the edge, and the cursor's coordinate along it.
fn span(b: &Border, side: Side, p: Point) -> (i32, i32, i32) {
    match side {
        Side::Left | Side::Right => (b.top, b.bottom - b.top, p.y),
        Side::Top | Side::Bottom => (b.left, b.right - b.left, p.x),
    }
}

/// True when a move from `from` (inside `b`) to `to` goes out through `side`.
/// `to` may sit on the last pixel (Windows clamps at a dead edge) or beyond it (a neighbour monitor).
fn leaves(b: &Border, side: Side, from: Point, to: Point) -> bool {
    let (start, len, along) = span(b, side, to);
    if along < start || along >= start + len {
        return false;
    }
    match side {
        Side::Left => to.x <= b.left && to.x < from.x,
        Side::Right => to.x >= b.right - 1 && to.x > from.x,
        Side::Top => to.y <= b.top && to.y < from.y,
        Side::Bottom => to.y >= b.bottom - 1 && to.y > from.y,
    }
}

/// The point just inside `dst`'s `dst_side` at the same fraction along it as `p` is along `src`'s `src_side`.
fn map(src: &Border, src_side: Side, p: Point, dst: &Border, dst_side: Side) -> Point {
    let (s_start, s_len, along) = span(src, src_side, p);
    let (d_start, d_len, _) = span(dst, dst_side, p);
    let offset = (along - s_start) as i64;
    let mapped = d_start + ((offset * (d_len - 1) as i64 + (s_len - 1) as i64 / 2) / (s_len - 1).max(1) as i64) as i32;
    match dst_side {
        Side::Left => Point { x: dst.left + INSET, y: mapped },
        Side::Right => Point { x: dst.right - 1 - INSET, y: mapped },
        Side::Top => Point { x: mapped, y: dst.top + INSET },
        Side::Bottom => Point { x: mapped, y: dst.bottom - 1 - INSET },
    }
}

/// Where the cursor should jump for a move from `from` to `to`, if that move leaves a linked edge.
pub(crate) fn teleport(monitors: &[Monitor], links: &[Link], from: Point, to: Point) -> Option<Point> {
    let border = |name: &str| monitors.iter().find(|m| m.name == name).map(|m| &m.border);
    let source = monitors.iter().find(|m| contains(&m.border, from))?;
    for link in links {
        for (exit, entry) in [(&link.a, &link.b), (&link.b, &link.a)] {
            if exit.monitor != source.name || !leaves(&source.border, exit.side, from, to) {
                continue;
            }
            let dst = border(&entry.monitor)?;
            return Some(map(&source.border, exit.side, to, dst, entry.side));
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
            name: name.into(),
            border: Border { left, top, right: left + width, bottom: top + height },
            width,
            height,
        };
        vec![m("main", 0, 0, 2560, 1440), m("second", -1920, 139, 1920, 1080)]
    }

    fn link(am: &str, a: Side, bm: &str, b: Side) -> Link {
        Link {
            a: Edge { monitor: am.into(), side: a },
            b: Edge { monitor: bm.into(), side: b },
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
        assert_eq!(teleport(&desk(), &links, p(2, 700), p(-3, 700)), Some(p(2559 - INSET, 700)));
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
    fn unlinked_edges_and_unknown_monitors_do_nothing() {
        let links = [link("main", Side::Right, "gone", Side::Left)];
        assert_eq!(teleport(&desk(), &links, p(2550, 720), p(2559, 720)), None);
        assert_eq!(teleport(&desk(), &[], p(2550, 720), p(2559, 720)), None);
    }
}
