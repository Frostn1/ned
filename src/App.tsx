import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Menu } from "@tauri-apps/api/menu";
import { getCurrentWindow, LogicalPosition } from "@tauri-apps/api/window";
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import appIcon from "../src-tauri/icons/32x32.png";
import "./index.css";
import Settings, { usePrefs } from "./Settings";
import { Config, Edge, Link, Monitor, Side } from "./types/monitor";

type Pt = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };
type Offsets = Record<string, Pt>;
type Spot = { monitor: string; side: Side; f: number };
type Drag =
  | { kind: "connect"; from: Spot; to: Pt }
  | { kind: "handle"; link: number; end: "a" | "b"; which: "start" | "end" }
  | { kind: "slide"; link: number; end: "a" | "b"; grab: number; orig: Edge }
  | { kind: "monitor"; id: string; grab: Pt; orig: Pt };

const BRAND = "#38bdf8";
const PORTAL_COLOURS = [BRAND, "#f2c063", "#5fd0a0", "#e58bb8", "#a99cf0", "#9cc96b"];
const SIDES: Side[] = ["left", "right", "top", "bottom"];
const NORMAL: Record<Side, Pt> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };
const MIN_SPAN = 0.06;

const add = (p: Pt, q: Pt, k = 1) => ({ x: p.x + q.x * k, y: p.y + q.y * k });
const dist = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y);
const lerp = (p: Pt, q: Pt, t: number) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const onEdge = (e: { monitor: string; side: Side }, o: { monitor: string; side: Side }) =>
  e.monitor === o.monitor && e.side === o.side;
const pct = (f: number) => Math.round(f * 100);
const describe = (e: Edge, monitors: Monitor[]) =>
  `${monitors.find((m) => m.id === e.monitor)?.model ?? e.monitor} ${e.side}` +
  (e.start > 0 || e.end < 1 ? ` ${pct(e.start)}-${pct(e.end)}%` : "");

/** The monitor box as drawn: its real rectangle moved by the view offset and inset so neighbours' edges don't touch. */
function boxOf(m: Monitor, off: Pt | undefined): Rect {
  const g = Math.min(m.width, m.height) * 0.025;
  return { x: m.border.left + (off?.x ?? 0) + g, y: m.border.top + (off?.y ?? 0) + g, w: m.width - 2 * g, h: m.height - 2 * g };
}

/** Edge endpoints, ordered left to right / top to bottom like the fractions the hook uses.
 * Pulled back from the corners so two edges' handles never sit on the same spot. */
function edgeLine(r: Rect, side: Side): [Pt, Pt] {
  const c = Math.min(r.w, r.h) * 0.05;
  const [l, t, rt, b] = [r.x, r.y, r.x + r.w, r.y + r.h];
  return {
    left: [{ x: l, y: t + c }, { x: l, y: b - c }],
    right: [{ x: rt, y: t + c }, { x: rt, y: b - c }],
    top: [{ x: l + c, y: t }, { x: rt - c, y: t }],
    bottom: [{ x: l + c, y: b }, { x: rt - c, y: b }],
  }[side] as [Pt, Pt];
}

function project(p: Pt, [p0, p1]: [Pt, Pt]) {
  const d = { x: p1.x - p0.x, y: p1.y - p0.y };
  const f = clamp(((p.x - p0.x) * d.x + (p.y - p0.y) * d.y) / (d.x * d.x + d.y * d.y), 0, 1);
  return { f, d: dist(p, lerp(p0, p1, f)) };
}

/** Largest part of an edge no other portal uses. */
function freeSpan(edge: { monitor: string; side: Side }, links: Link[]): [number, number] {
  const used = links.flatMap((l) => [l.a, l.b]).filter((e) => onEdge(e, edge)).sort((p, q) => p.start - q.start);
  let best: [number, number] = [0, 0];
  let cursor = 0;
  for (const e of [...used, { start: 1, end: 1 }]) {
    if (e.start - cursor > best[1] - best[0]) best = [cursor, e.start];
    cursor = Math.max(cursor, e.end);
  }
  return best;
}

/** How far the end of a portal may grow before it meets another portal on the same edge. */
function room(links: Link[], li: number, end: "a" | "b"): [number, number] {
  const me = links[li][end];
  let lo = 0;
  let hi = 1;
  links.forEach((l, i) =>
    (["a", "b"] as const).forEach((k) => {
      if (i === li && k === end) return;
      const e = l[k];
      if (!onEdge(e, me)) return;
      if (e.end <= me.start + 1e-9) lo = Math.max(lo, e.end);
      if (e.start >= me.end - 1e-9) hi = Math.min(hi, e.start);
    }),
  );
  return [lo, hi];
}

function App() {
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [config, setConfig] = useState<Config>({ enabled: true, links: [] });
  const [offsets, setOffsets] = useState<Offsets>({});
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<Spot | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [fresh, setFresh] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [wallpapers, setWallpapers] = useState<Record<string, string | null>>({});
  const [captures, setCaptures] = useState<Record<string, string | null>>({});
  const [hoveredLink, setHoveredLink] = useState<number | null>(null);
  const [permission, setPermission] = useState<boolean | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const prefs = usePrefs();
  const [unit, setUnit] = useState(1);
  const [maximized, setMaximized] = useState(false);
  const svg = useRef<SVGSVGElement>(null);
  const frozenView = useRef<string | null>(null);
  const isWindows = navigator.userAgent.includes("Windows");
  const isMac = navigator.userAgent.includes("Macintosh");

  function reload() {
    return invoke<{ monitors: Monitor[]; config: Config }>("load").then((s) => {
      setMonitors(s.monitors);
      setConfig(s.config);
      Promise.all(s.monitors.map((m) => invoke<string | null>("wallpaper", { id: m.id }).then((value) => [m.id, value] as const)))
        .then((entries) => setWallpapers(Object.fromEntries(entries)));
    });
  }

  useEffect(() => {
    reload();
    invoke<boolean>("permission").then(setPermission);
    const unlisten = Promise.all([
      listen("monitors-changed", reload),
      listen("config-changed", reload),
      listen("open-settings", () => setShowSettings(true)),
    ]);
    return () => { unlisten.then((stops) => stops.forEach((stop) => stop())); };
  }, []);

  useEffect(() => {
    if (!isWindows) return;
    const appWindow = getCurrentWindow();
    const update = () => appWindow.isMaximized().then(setMaximized);
    update();
    const unlisten = appWindow.onResized(update);
    return () => { unlisten.then((stop) => stop()); };
  }, [isWindows]);

  useEffect(() => {
    if (permission !== false) return;
    const timer = window.setInterval(() => invoke<boolean>("permission").then(setPermission), 2000);
    return () => window.clearInterval(timer);
  }, [permission]);

  useEffect(() => {
    if (!prefs.liveScreens || showSettings) {
      setCaptures({});
      return;
    }
    let stopped = false;
    let running = false;
    let timer: number | undefined;
    const tick = async () => {
      if (stopped || running || document.visibilityState !== "visible") return;
      running = true;
      try {
        const entries = await Promise.all(monitors.map((m) => invoke<string | null>("capture", { id: m.id }).then((value) => [m.id, value] as const)));
        if (!stopped) setCaptures(Object.fromEntries(entries));
      } finally {
        running = false;
        if (!stopped && document.visibilityState === "visible") timer = window.setTimeout(tick, prefs.refreshSecs * 1000);
      }
    };
    const visibilityChanged = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", visibilityChanged);
    tick();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [monitors, prefs.liveScreens, prefs.refreshSecs, showSettings]);

  function save(next: Config) {
    setConfig(next);
    invoke("save", { config: next });
  }

  function remove(i: number) {
    save({ ...config, links: config.links.filter((_, j) => j !== i) });
    setSelected(null);
  }

  function setEnabled(on: boolean) {
    setConfig({ ...config, enabled: on });
    invoke("set_enabled", { on });
  }

  function portalMenu(i: number, at: LogicalPosition) {
    const off = !!config.links[i]?.disabled;
    Menu.new({
      items: [{
        id: "toggle-portal",
        text: off ? "Enable portal" : "Disable portal",
        action: () => save({ ...config, links: config.links.map((l, j) => (j === i ? { ...l, disabled: !off } : l)) }),
      }],
    }).then((menu) => menu.popup(at));
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "," && (isMac ? e.metaKey : e.ctrlKey)) {
        e.preventDefault();
        setShowSettings((open) => !open);
        return;
      }
      if (showSettings) {
        if (e.key === "Escape" && !(e.target as Element).closest("input")) setShowSettings(false);
        return;
      }
      if (e.key === "Escape") {
        setDrag(null);
        setSelected(null);
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selected !== null) remove(selected);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const boxes = new Map(monitors.map((m) => [m.id, boxOf(m, offsets[m.id])]));
  const line = (e: { monitor: string; side: Side }) => {
    const box = boxes.get(e.monitor);
    return box ? edgeLine(box, e.side) : null;
  };

  // Everything, curves included, has to fit the canvas; the view stays still while something is dragged.
  const all = [...boxes.values()];
  const minX = Math.min(...all.map((r) => r.x));
  const minY = Math.min(...all.map((r) => r.y));
  const maxX = Math.max(...all.map((r) => r.x + r.w));
  const maxY = Math.max(...all.map((r) => r.y + r.h));
  const centre = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };

  /** Control points of the curve between two edge points, bowed round the monitors when the ends face away from each other. */
  function controls(p: Pt, n: Pt, q: Pt, m: Pt, between: Pt): [Pt, Pt] {
    const k = Math.min(Math.max(dist(p, q) * 0.35, (maxX - minX) * 0.05), (maxY - minY) * 0.45);
    const towards = (q.x - p.x) * n.x + (q.y - p.y) * n.y;
    if (towards >= 0) return [add(p, n, k), add(q, m, k)];
    const perp = n.x !== 0 ? { x: 0, y: -1 } : { x: -1, y: 0 };
    // The bow side comes from the whole edges, so resizing a span never flips the curve.
    const sign = perp.y !== 0 ? (between.y > centre.y + 1 ? -1 : 1) : between.x > centre.x + 1 ? -1 : 1;
    const dir = { x: perp.x * sign, y: perp.y * sign };
    const mid = lerp(p, q, 0.5);
    const toBound = dir.y < 0 ? mid.y - minY : dir.y > 0 ? maxY - mid.y : dir.x < 0 ? mid.x - minX : maxX - mid.x;
    const lift = toBound * 1.2 + k * 0.4;
    const out = k + lift * 0.3;
    return [add(add(p, n, out), dir, lift), add(add(q, m, out), dir, lift)];
  }

  const bez = (p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number) => {
    const u = 1 - t;
    return {
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    };
  };

  function routedLine(p: Pt, n: Pt, q: Pt, m: Pt, stableP: Pt, stableQ: Pt) {
    const gaps = all.flatMap((a, i) => all.slice(i + 1).map((b) => {
      const dx = Math.max(a.x - b.x - b.w, b.x - a.x - a.w, 0);
      const dy = Math.max(a.y - b.y - b.h, b.y - a.y - a.h, 0);
      return Math.hypot(dx, dy);
    })).filter((v) => v > 0);
    const gap = Math.max(6, (gaps.length ? Math.min(...gaps) : 12) / 2);
    const margin = Math.max(12, gap, Math.max(maxX - minX, maxY - minY) * 0.06);
    const ring = { left: minX - margin, top: minY - margin, right: maxX + margin, bottom: maxY + margin };
    const escapes = (normal: Pt): Side[] => {
      const perpendicular = { x: -normal.y, y: normal.x };
      return [normal, perpendicular, { x: -perpendicular.x, y: -perpendicular.y }]
        .map((dir) => dir.x < 0 ? "left" : dir.x > 0 ? "right" : dir.y < 0 ? "top" : "bottom");
    };
    const land = (start: Pt, side: Side) => side === "left" || side === "right"
      ? { x: side === "left" ? ring.left : ring.right, y: start.y }
      : { x: start.x, y: side === "top" ? ring.top : ring.bottom };
    const perimeter = 2 * (ring.right - ring.left + ring.bottom - ring.top);
    const ringPosition = (point: Pt, side: Side) => ({
      top: point.x - ring.left,
      right: ring.right - ring.left + point.y - ring.top,
      bottom: 2 * (ring.right - ring.left) + ring.bottom - ring.top - point.x + ring.left,
      left: perimeter - point.y + ring.top,
    })[side];
    const ringPoint = (position: number): Pt => {
      const width = ring.right - ring.left;
      const height = ring.bottom - ring.top;
      const t = ((position % perimeter) + perimeter) % perimeter;
      if (t <= width) return { x: ring.left + t, y: ring.top };
      if (t <= width + height) return { x: ring.right, y: ring.top + t - width };
      if (t <= 2 * width + height) return { x: ring.right - t + width + height, y: ring.bottom };
      return { x: ring.left, y: ring.bottom - t + 2 * width + height };
    };
    const ringWalk = (start: Pt, startSide: Side, end: Pt, endSide: Side, clockwise: boolean) => {
      const from = ringPosition(start, startSide);
      let to = ringPosition(end, endSide);
      if (clockwise && to < from) to += perimeter;
      if (!clockwise && to > from) to -= perimeter;
      const width = ring.right - ring.left;
      const height = ring.bottom - ring.top;
      const baseCorners = [0, width, width + height, 2 * width + height];
      const corners = baseCorners.flatMap((corner) => [corner - perimeter, corner, corner + perimeter])
        .filter((corner) => clockwise ? corner > from && corner < to : corner < from && corner > to)
        .sort((a, b) => clockwise ? a - b : b - a)
        .map(ringPoint);
      return [start, ...corners, end];
    };
    const clean = (values: Pt[]) => values.filter((v, i) => !i || dist(v, values[i - 1]) > 1e-6).filter((v, i, points) => {
      if (!i || i === points.length - 1) return true;
      const before = points[i - 1];
      const after = points[i + 1];
      return !((before.x === v.x && v.x === after.x) || (before.y === v.y && v.y === after.y));
    });
    const build = (start: Pt, startNormal: Pt, end: Pt, endNormal: Pt, first: Side, second: Side, clockwise: boolean) => {
      const a = add(start, startNormal, gap);
      const b = add(end, endNormal, gap);
      const u = land(a, first);
      const v = land(b, second);
      return clean([start, a, ...ringWalk(u, first, v, second, clockwise), b, end]);
    };
    const crossesBox = (a: Pt, b: Pt, r: Rect) => {
      const left = r.x + 1;
      const right = r.x + r.w - 1;
      const top = r.y + 1;
      const bottom = r.y + r.h - 1;
      if (a.x === b.x) return a.x > left && a.x < right && Math.max(Math.min(a.y, b.y), top) < Math.min(Math.max(a.y, b.y), bottom);
      return a.y > top && a.y < bottom && Math.max(Math.min(a.x, b.x), left) < Math.min(Math.max(a.x, b.x), right);
    };
    const choices = escapes(n).flatMap((first) => escapes(m).flatMap((second) => [true, false].map((clockwise) => {
      const points = build(stableP, n, stableQ, m, first, second, clockwise);
      return { first, second, clockwise, points, length: points.slice(1).reduce((sum, point, i) => sum + dist(points[i], point), 0) };
    }))).filter(({ points }) => points.slice(1).every((point, i) => all.every((r) => !crossesBox(points[i], point, r))));
    const choice = choices.reduce((best, next) => next.length < best.length ? next : best);
    const points = build(p, n, q, m, choice.first, choice.second, choice.clockwise);
    const P = (v: Pt) => `${v.x} ${v.y}`;
    let path = `M${P(points[0])}`;
    const samples = [points[0]];
    for (let i = 1; i < points.length - 1; i++) {
      const radius = Math.min(margin * 2, dist(points[i - 1], points[i]) / 2, dist(points[i], points[i + 1]) / 2);
      // A route can fold back on itself (both escapes land on the same point), leaving no room to round.
      if (radius < 1e-6) {
        path += ` L${P(points[i])}`;
        samples.push(points[i]);
        continue;
      }
      const before = add(points[i], { x: points[i - 1].x - points[i].x, y: points[i - 1].y - points[i].y }, radius / dist(points[i - 1], points[i]));
      const after = add(points[i], { x: points[i + 1].x - points[i].x, y: points[i + 1].y - points[i].y }, radius / dist(points[i + 1], points[i]));
      path += ` L${P(before)} Q${P(points[i])} ${P(after)}`;
      samples.push(before, ...Array.from({ length: 5 }, (_, j) => {
        const t = (j + 1) / 5;
        const u = 1 - t;
        return { x: u * u * before.x + 2 * u * t * points[i].x + t * t * after.x, y: u * u * before.y + 2 * u * t * points[i].y + t * t * after.y };
      }));
    }
    path += ` L${P(points[points.length - 1])}`;
    samples.push(points[points.length - 1]);
    return { path, samples };
  }

  function portalShape(l: Link) {
    const la = line(l.a);
    const lb = line(l.b);
    if (!la || !lb) return null;
    const [a0, a1, b0, b1] = [lerp(...la, l.a.start), lerp(...la, l.a.end), lerp(...lb, l.b.start), lerp(...lb, l.b.end)];
    const [na, nb] = [NORMAL[l.a.side], NORMAL[l.b.side]];
    const [ma, mb] = [lerp(a0, a1, 0.5), lerp(b0, b1, 0.5)];
    const [c0, c1] = controls(ma, na, mb, nb, lerp(lerp(...la, 0.5), lerp(...lb, 0.5), 0.5));
    const P = (p: Pt) => `${p.x} ${p.y}`;
    const cubicSamples = Array.from({ length: 41 }, (_, i) => bez(ma, c0, c1, mb, i / 40));
    const blocked = cubicSamples.some((p) => all.some((r) => p.x > r.x + 1 && p.x < r.x + r.w - 1 && p.y > r.y + 1 && p.y < r.y + r.h - 1));
    const stableA = lerp(...la, 0.5);
    const stableB = lerp(...lb, 0.5);
    const routed = blocked ? routedLine(ma, na, mb, nb, stableA, stableB) : null;
    const centreLine = routed?.path ?? `M${P(ma)} C${P(c0)} ${P(c1)} ${P(mb)}`;
    return { a0, a1, b0, b1, ma, mb, c0, c1, centreLine, samples: routed?.samples ?? cubicSamples };
  }

  const shapes = config.links.map(portalShape);
  // A portal's colour comes from the edges it joins, not its place in the list, so deleting
  // one portal never recolours the others; portals on the same pair of edges take the next free colour.
  const colours = config.links.reduce<string[]>((used, l) => {
    const key = [l.a, l.b].map((e) => `${e.monitor}:${e.side}`).sort().join("|");
    let h = 0;
    for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    let k = h % PORTAL_COLOURS.length;
    for (let n = 0; n < PORTAL_COLOURS.length && used.includes(PORTAL_COLOURS[k]); n++) k = (k + 1) % PORTAL_COLOURS.length;
    return [...used, PORTAL_COLOURS[k]];
  }, []);
  const curvePts = shapes.flatMap((s) => s?.samples ?? []);
  const vx0 = Math.min(minX, ...curvePts.map((p) => p.x));
  const vy0 = Math.min(minY, ...curvePts.map((p) => p.y));
  const vx1 = Math.max(maxX, ...curvePts.map((p) => p.x));
  const vy1 = Math.max(maxY, ...curvePts.map((p) => p.y));
  const pad = Math.max(vx1 - vx0, vy1 - vy0) * 0.06;
  const liveView = `${vx0 - pad} ${vy0 - pad} ${vx1 - vx0 + 2 * pad} ${vy1 - vy0 + 2 * pad}`;
  if (!drag) frozenView.current = liveView;
  const viewBox = frozenView.current ?? liveView;

  // Screen pixels to canvas units, so handles and hit areas keep their size whatever the zoom.
  useLayoutEffect(() => {
    const el = svg.current;
    if (!el) return;
    const measure = () => {
      const m = el.getScreenCTM();
      if (m) setUnit(1 / m.a);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewBox, monitors.length]);

  function toCanvas(e: React.PointerEvent): Pt {
    const m = svg.current!.getScreenCTM()!.inverse();
    return { x: m.a * e.clientX + m.c * e.clientY + m.e, y: m.b * e.clientX + m.d * e.clientY + m.f };
  }

  function nearestEdge(p: Pt, except?: { monitor: string; side: Side }): Spot | null {
    let best: (Spot & { d: number }) | null = null;
    for (const m of monitors) {
      for (const side of SIDES) {
        if (except && onEdge({ monitor: m.id, side }, except)) continue;
        const { f, d } = project(p, line({ monitor: m.id, side })!);
        if (!best || d < best.d) best = { monitor: m.id, side, f, d };
      }
    }
    return best && best.d < 16 * unit ? best : null;
  }

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    const p = toCanvas(e);
    const t = (e.target as Element).closest("[data-link]") as HTMLElement | null;
    svg.current!.setPointerCapture(e.pointerId);
    if (t) {
      const link = Number(t.dataset.link);
      const end = t.dataset.end as "a" | "b" | undefined;
      setSelected(link);
      if (t.dataset.handle && end) return setDrag({ kind: "handle", link, end, which: t.dataset.handle as "start" | "end" });
      if (t.dataset.bar && end) {
        const edge = config.links[link][end];
        return setDrag({ kind: "slide", link, end, grab: project(p, line(edge)!).f, orig: edge });
      }
      return;
    }
    const spot = nearestEdge(p);
    if (spot) {
      setSelected(null);
      return setDrag({ kind: "connect", from: spot, to: p });
    }
    const hit = monitors.find((m) => {
      const r = boxes.get(m.id)!;
      return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
    });
    setSelected(null);
    if (hit) setDrag({ kind: "monitor", id: hit.id, grab: p, orig: offsets[hit.id] ?? { x: 0, y: 0 } });
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const p = toCanvas(e);
    if (!drag) return setHover(nearestEdge(p));
    if (drag.kind === "connect") {
      setDrag({ ...drag, to: p });
      setHover(nearestEdge(p, drag.from));
    } else if (drag.kind === "monitor") {
      setOffsets({ ...offsets, [drag.id]: { x: drag.orig.x + p.x - drag.grab.x, y: drag.orig.y + p.y - drag.grab.y } });
    } else {
      const links = config.links.map((l) => ({ ...l, a: { ...l.a }, b: { ...l.b } }));
      const edge = links[drag.link][drag.end];
      const [lo, hi] = room(config.links, drag.link, drag.end);
      const f = project(p, line(edge)!).f;
      if (drag.kind === "handle" && drag.which === "start") edge.start = clamp(f, lo, edge.end - MIN_SPAN);
      if (drag.kind === "handle" && drag.which === "end") edge.end = clamp(f, edge.start + MIN_SPAN, hi);
      if (drag.kind === "slide") {
        const len = drag.orig.end - drag.orig.start;
        edge.start = clamp(drag.orig.start + f - drag.grab, lo, hi - len);
        edge.end = edge.start + len;
      }
      setConfig({ ...config, links });
    }
  }

  function onPointerUp(e: React.PointerEvent<SVGSVGElement>) {
    if (drag?.kind === "connect") {
      const to = nearestEdge(toCanvas(e), drag.from);
      if (to) {
        const [as, ae] = freeSpan(drag.from, config.links);
        const [bs, be] = freeSpan(to, config.links);
        if (ae - as < MIN_SPAN || be - bs < MIN_SPAN) {
          setMessage("That part of the edge already has a portal. Shrink it or drop on a free part.");
          window.setTimeout(() => setMessage(null), 3000);
          setDrag(null);
          return;
        }
        const a: Edge = { monitor: drag.from.monitor, side: drag.from.side, start: as, end: ae };
        const b: Edge = { monitor: to.monitor, side: to.side, start: bs, end: be };
        save({ ...config, links: [...config.links, { a, b }] });
        setSelected(config.links.length);
        setFresh(config.links.length);
      }
    } else if (drag?.kind === "handle" || drag?.kind === "slide") {
      save(config);
    }
    setDrag(null);
  }

  const moved = Object.values(offsets).some((o) => Math.abs(o.x) + Math.abs(o.y) > 0.5);

  function resetLayout() {
    const from = offsets;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min((now - t0) / 260, 1);
      const k = (1 - t) ** 3;
      setOffsets(Object.fromEntries(Object.entries(from).map(([n, o]) => [n, { x: o.x * k, y: o.y * k }])));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const fromSpan = drag?.kind === "connect" ? freeSpan(drag.from, config.links) : null;
  const toSpan = hover ? freeSpan(hover, config.links) : null;
  const hoverBlocked = !!fromSpan && !!toSpan && (fromSpan[1] - fromSpan[0] < MIN_SPAN || toSpan[1] - toSpan[0] < MIN_SPAN);

  const sel = selected !== null && selected < config.links.length ? selected : null;
  const W = (px: number) => px * unit;

  return (
    <div className={`app-shell ${isWindows ? "windows" : isMac ? "macos" : ""}`}>
      <header className="app-header" data-tauri-drag-region onDoubleClick={(event) => {
        if (isWindows && !(event.target as Element).closest("button, label")) getCurrentWindow().toggleMaximize();
      }}>
        <div className="brand" data-tauri-drag-region><img src={appIcon} alt="" /><span className="wordmark">ned</span></div>
        <div className="header-actions">
          {moved && (
            <span className="view-note">
              Moved in this view only. Windows' display arrangement is unchanged.{" "}
              <button className="text-button" onClick={resetLayout}>
                Reset view
              </button>
            </span>
          )}
          <label className="toggle-label" title={config.enabled ? "ned is on" : "ned is off"}>
            <input type="checkbox" className="toggle-input" checked={config.enabled} aria-label="ned on"
              onChange={(e) => setEnabled(e.target.checked)} />
            <span className="toggle-track" aria-hidden="true"><span /></span>
          </label>
          <button className={`icon-button ${showSettings ? "active" : ""}`} title={`Settings (${isMac ? "⌘," : "Ctrl+,"})`} aria-label="Settings"
            aria-pressed={showSettings} onClick={() => setShowSettings(!showSettings)}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.9 1.5h2.2l.4 1.8 1.2.5 1.6-1 1.6 1.6-1 1.6.5 1.2 1.8.4v2.2l-1.8.4-.5 1.2 1 1.6-1.6 1.6-1.6-1-1.2.5-.4 1.8H6.9l-.4-1.8-1.2-.5-1.6 1-1.6-1.6 1-1.6-.5-1.2-1.8-.4V6.9l1.8-.4.5-1.2-1-1.6 1.6-1.6 1.6 1 1.2-.5z" /><circle cx="8" cy="8" r="2.1" /></svg>
          </button>
        </div>
        {isWindows && <div className="window-controls">
          <button aria-label="Minimize" onClick={() => getCurrentWindow().minimize()}><svg viewBox="0 0 10 10"><path d="M1 5.5h8" /></svg></button>
          <button aria-label={maximized ? "Restore" : "Maximize"} onClick={() => getCurrentWindow().toggleMaximize()}><svg viewBox="0 0 10 10">{maximized ? <><path d="M3 3V1.5h5.5V7H7" /><rect x="1.5" y="3" width="5.5" height="5.5" /></> : <rect x="1.5" y="1.5" width="7" height="7" />}</svg></button>
          <button className="close" aria-label="Close" onClick={() => getCurrentWindow().close()}><svg viewBox="0 0 10 10"><path d="m1.5 1.5 7 7m0-7-7 7" /></svg></button>
        </div>}
      </header>

      {permission === false && (
        <div className="permission-banner">
          <span>ned needs Accessibility access to move the cursor.</span>
          <button className="text-button" onClick={() => invoke("request_permission").then(() => invoke<boolean>("permission")).then(setPermission)}>Open settings</button>
        </div>
      )}

      {showSettings && <Settings />}
      <div className={`canvas ${config.enabled ? "" : "is-off"}`} hidden={showSettings}>
        {monitors.length > 0 && (
          <svg
            ref={svg}
            className="canvas-svg"
            viewBox={viewBox}
            preserveAspectRatio="xMidYMid meet"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={() => !drag && setHover(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              const t = (e.target as Element).closest("[data-link]") as HTMLElement | null;
              if (t) portalMenu(Number(t.dataset.link), new LogicalPosition(e.clientX, e.clientY));
            }}
            style={{ cursor: drag?.kind === "monitor" ? "grabbing" : hover ? "crosshair" : "default" }}
          >
            <defs>
              <linearGradient id="monitor-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#17181b" />
                <stop offset="1" stopColor="#121315" />
              </linearGradient>
            </defs>
            {monitors.map((m, monitorIndex) => {
              const r = boxes.get(m.id)!;
              return (
                <g key={m.id}>
                  <defs><clipPath id={`screen-${monitorIndex}`}><rect x={r.x} y={r.y} width={r.w} height={r.h} rx={W(10)} /></clipPath></defs>
                  <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={W(10)} fill="#050506" stroke="#050506" strokeWidth={6} vectorEffect="non-scaling-stroke" />
                  <g clipPath={`url(#screen-${monitorIndex})`}>
                    <rect x={r.x} y={r.y} width={r.w} height={r.h} fill="url(#monitor-fill)" />
                    {(captures[m.id] || wallpapers[m.id]) && <image href={(captures[m.id] || wallpapers[m.id])!} x={r.x} y={r.y} width={r.w} height={r.h} preserveAspectRatio="xMidYMid slice" />}
                    {(captures[m.id] || wallpapers[m.id]) && <rect x={r.x} y={r.y} width={r.w} height={r.h} fill="#0a0a0b" fillOpacity={captures[m.id] ? 0.3 : 0.45} />}
                    <rect x={r.x} y={r.y} width={r.w} height={r.h} fill="none" stroke="rgba(0,0,0,.28)" strokeWidth={W(8)} />
                  </g>
                  <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={W(10)} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  <text className="monitor-name" x={r.x + W(2)} y={r.y + r.h + W(22)} fill="#ededef" fontSize={W(12)} fontWeight={500}>
                    {m.model}
                    <tspan className="monitor-resolution" dx={W(8)} fill="#8a8f98" fontSize={W(11)} fontWeight={400}>{m.width} × {m.height} · {Math.round(m.scale * 100)}%</tspan>
                    {m.primary && <tspan className="main-label" dx={W(8)} fill="#c9cbd0" fontSize={W(11)} fontWeight={500}>Main</tspan>}
                  </text>
                  {SIDES.map((side) => {
                    const edge = { monitor: m.id, side };
                    const [p0, p1] = line(edge)!;
                    const lit = hover && onEdge(hover, edge);
                    return (
                      <line key={side} x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke={lit ? "#8a8f98" : "#3a3d44"}
                        strokeWidth={lit ? 5 : 2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                    );
                  })}
                </g>
              );
            })}

            <g className={config.enabled ? undefined : "ned-off"}>
            {shapes.map((s, i) => {
              if (!s) return null;
              const on = sel === i;
              return (
                <g key={i} className={[fresh === i && "portal-in", config.links[i].disabled && "portal-disabled"].filter(Boolean).join(" ") || undefined} onPointerEnter={() => setHoveredLink(i)} onPointerLeave={() => setHoveredLink(null)}>
                  <path d={s.centreLine} fill="none" stroke="transparent" strokeWidth={24} vectorEffect="non-scaling-stroke"
                    data-link={i} style={{ cursor: "pointer" }} />
                  <path d={s.centreLine} fill="none" stroke={colours[i]} strokeOpacity={0.18} strokeWidth={12}
                    strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />
                  <path d={s.centreLine} fill="none" stroke={colours[i]} strokeOpacity={on ? 1 : 0.85} strokeWidth={4}
                    strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />
                  <path d={s.centreLine} fill="none" stroke={colours[i]} strokeWidth={5} pathLength={100} strokeDasharray="2.5 95 2.5"
                    strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />
                  {(["a", "b"] as const).map((end) => {
                    const [p0, p1] = end === "a" ? [s.a0, s.a1] : [s.b0, s.b1];
                    const vertical = config.links[i][end].side === "left" || config.links[i][end].side === "right";
                    const spanLength = dist(p0, p1);
                    return (
                      <g key={end}>
                        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="transparent" strokeWidth={26} vectorEffect="non-scaling-stroke"
                          data-link={i} data-end={end} data-bar="1" style={{ cursor: "grab" }} />
                        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke={colours[i]} strokeWidth={4} strokeLinecap="round"
                          vectorEffect="non-scaling-stroke" pointerEvents="none" />
                        {(["start", "end"] as const).map((which) => {
                          const p = which === "start" ? p0 : p1;
                          const q = lerp(p0, p1, which === "start" ? Math.min(1, W(14) / spanLength) : Math.max(0, 1 - W(14) / spanLength));
                          return <line key={which} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="transparent" strokeWidth={26} vectorEffect="non-scaling-stroke" data-link={i} data-end={end} data-handle={which} style={{ cursor: vertical ? "ns-resize" : "ew-resize" }} />;
                        })}
                        {(on || hoveredLink === i || (drag && "link" in drag && drag.link === i)) && [p0, p1].map((p, gripIndex) => vertical
                          ? <rect key={gripIndex} x={p.x - W(2)} y={p.y - W(5)} width={W(4)} height={W(10)} rx={W(2)} fill={colours[i]} stroke="#0a0a0b" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />
                          : <rect key={gripIndex} x={p.x - W(5)} y={p.y - W(2)} width={W(10)} height={W(4)} rx={W(2)} fill={colours[i]} stroke="#0a0a0b" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />)}
                      </g>
                    );
                  })}
                </g>
              );
            })}
            </g>
            {hoverBlocked && hover && (() => {
              const [p0, p1] = line(hover)!;
              return <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="#f87171" strokeOpacity={0.8} strokeWidth={5}
                strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />;
            })()}

            {drag?.kind === "connect" &&
              (() => {
                const from = lerp(...line(drag.from)!, drag.from.f);
                const target = hover ? lerp(...line(hover)!, hover.f) : drag.to;
                const k = hover ? Math.max(dist(from, target) * 0.35, W(30)) : Math.min(dist(from, target) * 0.35, W(80));
                const c0 = add(from, NORMAL[drag.from.side], k);
                const c1 = hover ? add(target, NORMAL[hover.side], k) : target;
                return (
                  <g pointerEvents="none">
                    <path d={`M${from.x} ${from.y} C${c0.x} ${c0.y} ${c1.x} ${c1.y} ${target.x} ${target.y}`} fill="none"
                      stroke={BRAND} strokeWidth={4} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                    <path d={`M${from.x} ${from.y} C${c0.x} ${c0.y} ${c1.x} ${c1.y} ${target.x} ${target.y}`} fill="none"
                      stroke="#ededef" strokeOpacity={0.2} strokeWidth={4} className="flow" vectorEffect="non-scaling-stroke" />
                  </g>
                );
              })()}
          </svg>
        )}
        {(message || hoverBlocked) && <div className="refusal-toast">{message ?? "That edge has no free part left."}</div>}
        {config.links.length === 0 && <div className="empty-state"><strong>Link two edges</strong><span>Drag from any screen edge onto another edge. The cursor will cross between them.</span></div>}
        {config.links.length > 0 && <footer className="command-bar">
        <ul className="portal-list">
          {config.links.map((l, i) => (
            <li key={i}
              className={`portal-chip ${sel === i ? "selected" : ""} ${l.disabled ? "is-disabled" : ""}`}
              role="button" tabIndex={0}
              style={{ "--portal": colours[i] } as CSSProperties}
              onClick={() => setSelected(i)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setSelected(i); }}>
              <span className="chip-label" title={`${describe(l.a, monitors)} ↔ ${describe(l.b, monitors)}`}>{describe(l.a, monitors)} ↔ {describe(l.b, monitors)}</span>
              <button className="chip-delete" aria-label="Delete portal"
                onClick={(e) => { e.stopPropagation(); remove(i); }}>
                <svg viewBox="0 0 10 10"><path d="m2 2 6 6m0-6-6 6" /></svg>
              </button>
            </li>
          ))}
        </ul>
        <div className="key-hints" aria-label="Keyboard and mouse shortcuts">
          <span><kbd>Del</kbd> Remove</span>
          <span><kbd>Esc</kbd> Cancel</span>
        </div>
        </footer>}
      </div>
    </div>
  );
}

export default App;
