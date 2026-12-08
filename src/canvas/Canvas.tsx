import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Edge, Link, Monitor, Side } from "../types/monitor";
import { PORTAL_COLOURS, colourIndices, linkKeys, nextColour } from "./colours";
import {
  type EdgeLines, type EdgeRef, type Pt, type Rect, type Span, type Spot,
  MIN_SPAN, NORMAL, SIDES, add, boxOf, clamp, cutsPath, dist, edgeLine, freeGaps, gapAt, lerp, onEdge,
  placeEnd, project, room, separate, slideBoth, snapEdge, sub, usedSpans, withEnd,
} from "./geometry";
import { type History, emptyHistory, record, redo, undo } from "./history";
import { type RouteEnd, type RouteEnv, build, candidates, chooseFamily, polyPath, resample } from "./routing";
import { type Camera, type Size, baseScale, fit, panBy, toCanvas, viewBox, wheelPans, wheelZoom, zoomAround } from "./view";

type Offsets = Record<string, Pt>;
type End = "a" | "b";
type Snapshot = { links: Link[]; ids: number[] };
type Mode =
  | { kind: "connect"; from: Spot; to: Pt; target: (Spot & { gap: Span }) | null }
  | { kind: "move"; link: number; end: End; orig: Link[]; offset: number; cursor: Pt; target: Spot | null; placed: Edge | null; moved: boolean }
  | { kind: "resize"; link: number; end: End; which: "start" | "end"; orig: Link[]; draft: Link[] }
  | { kind: "slide"; link: number; orig: Link[]; grab: Pt; draft: Link[] }
  | { kind: "panel"; id: string; grab: Pt; orig: Pt; before: Offsets }
  | { kind: "knife"; from: Pt; to: Pt }
  | { kind: "pan"; last: Pt };

const GRIP_RADIUS = 14;
const SNAP_RADIUS = 32;
const CLEARANCE = 28;
const LANE_GAP = 14;
const TWEEN_MS = 120;
const CUT_COLOUR = "#f87171";
const IDLE_EDGE = "#3a3d44";

const pct = (f: number) => Math.round(f * 100);
const describe = (e: Edge, monitors: Monitor[]) =>
  `${monitors.find((m) => m.id === e.monitor)?.model ?? e.monitor} ${e.side}` + (e.start > 0 || e.end < 1 ? ` ${pct(e.start)}-${pct(e.end)}%` : "");
// Displays numbered left to right, top to bottom, as Windows does in its own display settings.
const shortName = (e: Edge, monitors: Monitor[]) => {
  const order = [...monitors].sort((p, q) => p.border.left - q.border.left || p.border.top - q.border.top);
  return `${order.findIndex((m) => m.id === e.monitor) + 1} ${e.side}`;
};
const sameLinks = (p: Link[], q: Link[]) => JSON.stringify(p) === JSON.stringify(q);
const setupKey = (monitors: Monitor[]) =>
  "ned.layout." + monitors.map((m) => `${m.id}@${m.border.left},${m.border.top},${m.width}x${m.height}`).sort().join(";");
const store = {
  get<T>(key: string, fallback: T): T {
    try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
  },
  set(key: string, value: unknown) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked: the layout just isn't kept */ }
  },
};

let measureCtx: CanvasRenderingContext2D | null = null;
function textWidth(text: string, font: string) {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * 7;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}
const SANS = `"Inter", "Segoe UI Variable", -apple-system, system-ui, sans-serif`;
const MONO = `ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`;

type Props = {
  monitors: Monitor[];
  links: Link[];
  enabled: boolean;
  hidden: boolean;
  onSave: (links: Link[]) => void;
  captures: Record<string, string | null>;
  wallpapers: Record<string, string | null>;
};

export default function Canvas({ monitors, links, enabled, hidden, onSave, captures, wallpapers }: Props) {
  const [mode, setMode] = useState<Mode | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<(Spot & { gap: Span }) | null>(null);
  const [hoveredLink, setHoveredLink] = useState<number | null>(null);
  const [offsets, setOffsets] = useState<Offsets>({});
  const [layoutFor, setLayoutFor] = useState<string | null>(null);
  const [camera, setCamera] = useState<Camera>({ cx: 0, cy: 0, zoom: 1 });
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const [space, setSpace] = useState(false);
  const [menu, setMenu] = useState<(Pt & { link: number | null }) | null>(null);
  const [toast, setToast] = useState<number | null>(null);
  const [fresh, setFresh] = useState<number | null>(null);
  const [pulse, setPulse] = useState(false);
  const [picked, setPicked] = useState<Record<string, number>>(() => store.get("ned.colours", {}));
  const [, setFrame] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const ids = useRef<number[]>([]);
  const nextId = useRef(1);
  const history = useRef<History<Snapshot>>(emptyHistory());
  const families = useRef(new Map<number, string>());
  const shown = useRef(new Map<number, { shape: string; poly: Pt[] }>());
  const laneOf = useRef(new Map<number, number>());
  const tweens = useRef(new Map<number, { from: Pt[]; t0: number }>());
  const fittedFor = useRef<string | null>(null);
  const toastTimer = useRef<number>();
  const keyHandlers = useRef<{ down: (e: KeyboardEvent) => void; up: (e: KeyboardEvent) => void }>();
  const wheelHandler = useRef<(e: WheelEvent) => void>();

  // Every portal has an id that survives edits, so its route and colour follow it.
  if (ids.current.length !== links.length) ids.current = links.map(() => nextId.current++);
  const setup = setupKey(monitors);

  // Layout per display setup: restore it when the setup appears, fit the view to it.
  useLayoutEffect(() => {
    if (!monitors.length) return;
    setOffsets(store.get<Offsets>(setup, {}));
    setLayoutFor(setup);
  }, [setup]);

  // First launch with nothing linked: the edges pulse once so it's clear where to start.
  useEffect(() => {
    if (!monitors.length || store.get("ned.edgesShown", false)) return;
    store.set("ned.edgesShown", true);
    if (links.length === 0) setPulse(true);
  }, [monitors.length > 0]);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [monitors.length > 0]);

  const boxes = new Map(monitors.map((m) => [m.id, boxOf(m, offsets[m.id])]));
  const boxList = monitors.map((m) => boxes.get(m.id)!);
  const displays: Rect = boxList.length
    ? (() => {
        const x0 = Math.min(...boxList.map((r) => r.x)), y0 = Math.min(...boxList.map((r) => r.y));
        return { x: x0, y: y0, w: Math.max(...boxList.map((r) => r.x + r.w)) - x0, h: Math.max(...boxList.map((r) => r.y + r.h)) - y0 };
      })()
    : { x: 0, y: 0, w: 1, h: 1 };
  // 100% is set by the real arrangement, so moving panels around never rescales the view.
  const base = baseScale(
    monitors.length ? (() => {
      const r = monitors.map((m) => boxOf(m, undefined));
      const x0 = Math.min(...r.map((b) => b.x)), y0 = Math.min(...r.map((b) => b.y));
      return { x: x0, y: y0, w: Math.max(...r.map((b) => b.x + b.w)) - x0, h: Math.max(...r.map((b) => b.y + b.h)) - y0 };
    })() : displays,
    size,
  );
  const k = base * camera.zoom;
  const unit = 1 / k;
  const W = (px: number) => px * unit;
  const vb = viewBox(camera, base, size);

  const line = (e: EdgeRef) => {
    const box = boxes.get(e.monitor);
    return box ? edgeLine(box, e.side) : null;
  };
  const lines: EdgeLines = monitors.flatMap((m) => SIDES.map((side) => ({ ref: { monitor: m.id, side }, line: edgeLine(boxes.get(m.id)!, side) })));

  // What the canvas shows right now: a drag shows its draft until it's dropped.
  const draft: Link[] =
    mode?.kind === "resize" || mode?.kind === "slide" ? mode.draft
    : mode?.kind === "move" ? (mode.placed ? withEnd(mode.orig, mode.link, mode.end, mode.placed) : mode.orig)
    : links;
  const floating = mode?.kind === "move" && !mode.placed && mode.moved ? mode : null;

  const colourIdx = colourIndices(draft, picked);
  const colours = colourIdx.map((i) => PORTAL_COLOURS[i]);
  const newColourIdx = nextColour(colourIndices(links, picked));
  const newColour = PORTAL_COLOURS[newColourIdx];

  // Labels sit under each display; they move to the right end when a portal leaves the bottom edge under them.
  // When the view is zoomed out too far for the whole label, it drops the details, then the name.
  const labels = monitors.map((m) => {
    const r = boxes.get(m.id)!;
    const name = textWidth(m.model, `500 12px ${SANS}`);
    const main = m.primary ? 8 + textWidth("Main", `500 11px ${SANS}`) : 0;
    const full = W(name + 8 + textWidth(`${m.width} × ${m.height} · ${Math.round(m.scale * 100)}%`, `400 11px ${MONO}`) + main + 4);
    const detail = full <= r.w - W(4) ? 2 : W(name + 4) <= r.w - W(4) ? 1 : 0;
    const width = detail === 2 ? full : detail === 1 ? W(name + 4) : 0;
    const h = detail ? W(18) : 0;
    const below = r.y + r.h + W(10);
    const above = r.y - W(10) - h;
    // Where the label can go, best first: under the display, then over it, at either end.
    const spots = [
      { rect: { x: r.x + W(2), y: below, w: width, h }, anchor: "start" as const, side: "bottom" as const },
      { rect: { x: r.x + r.w - W(2) - width, y: below, w: width, h }, anchor: "end" as const, side: "bottom" as const },
      { rect: { x: r.x + W(2), y: above, w: width, h }, anchor: "start" as const, side: "top" as const },
      { rect: { x: r.x + r.w - W(2) - width, y: above, w: width, h }, anchor: "end" as const, side: "top" as const },
    ];
    // A spot is worse when another display covers it, or a portal leaves the edge right beside it.
    const blocks = (rect: Rect, side: Side) => draft.some((l) => (["a", "b"] as const).some((end) => {
      const e = l[end];
      if (e.monitor !== m.id || e.side !== side) return false;
      const [p0, p1] = edgeLine(r, side);
      const [x0, x1] = [lerp(p0, p1, e.start).x, lerp(p0, p1, e.end).x];
      return Math.max(x0, rect.x - W(6)) < Math.min(x1, rect.x + rect.w + W(6));
    }));
    const covered = (rect: Rect) => monitors.some((o) => {
      const b = o.id !== m.id && boxes.get(o.id)!;
      return !!b && rect.x < b.x + b.w + W(4) && b.x - W(4) < rect.x + rect.w && rect.y < b.y + b.h + W(4) && b.y - W(4) < rect.y + rect.h;
    });
    const score = (s: (typeof spots)[number]) => Number(covered(s.rect)) * 2 + Number(blocks(s.rect, s.side));
    const best = detail ? spots.reduce((p, q) => (score(q) < score(p) ? q : p)) : spots[0];
    return { rect: best.rect, anchor: best.anchor, detail };
  });

  // Routes. Each portal keeps its family while anything is being dragged, and only switches
  // otherwise when another family is clearly shorter; a switch eases over TWEEN_MS.
  const env: RouteEnv = { boxes: boxList, labels: labels.map((l) => l.rect), clearance: W(CLEARANCE), laneGap: W(LANE_GAP) };
  const locked = !!mode && mode.kind !== "connect" && mode.kind !== "knife" && mode.kind !== "pan";
  const now = performance.now();
  const endOf = (e: Edge): RouteEnd | null => {
    const ln = line(e);
    if (!ln) return null;
    return { p: lerp(ln[0], ln[1], (e.start + e.end) / 2), n: NORMAL[e.side], stable: lerp(ln[0], ln[1], 0.5), box: monitors.findIndex((m) => m.id === e.monitor) };
  };
  const chosen = draft.map((l, i) => {
    const a = endOf(l.a), b = endOf(l.b);
    if (!a || !b) return null;
    const id = ids.current[i];
    const list = candidates(env, a, b);
    const family = chooseFamily(list, families.current.get(id), locked);
    families.current.set(id, family);
    return { a, b, family, cost: list.find((c) => c.family === family)!.cost };
  });
  // Square routes each get their own lane, shortest innermost, so nested routes don't cross
  // and parallel runs stay LANE_GAP apart. Lanes hold still while something is dragged.
  const square = chosen.flatMap((c, i) => (c && c.family !== "direct" ? [i] : []));
  const lane = square.length;
  const lanes: number[] = draft.map(() => 0);
  const kept = locked && square.every((i) => laneOf.current.has(ids.current[i]));
  const order = kept
    ? [...square].sort((i, j) => laneOf.current.get(ids.current[i])! - laneOf.current.get(ids.current[j])!)
    : [...square].sort((i, j) => chosen[i]!.cost - chosen[j]!.cost || i - j);
  order.forEach((i, n) => {
    lanes[i] = n;
    laneOf.current.set(ids.current[i], n);
  });
  const routes = chosen.map((c, i) => {
    if (!c) return null;
    const id = ids.current[i];
    const route = build(env, c.family, c.a, c.b, lanes[i]);
    const target = resample(route.samples, 64);
    const prev = shown.current.get(id);
    const shape = `${c.family}/${lanes[i]}`;
    if (prev && prev.shape !== shape) tweens.current.set(id, { from: prev.poly, t0: now });
    const tw = tweens.current.get(id);
    let poly = target;
    let d = route.d;
    if (tw) {
      const t = (now - tw.t0) / TWEEN_MS;
      if (t >= 1) tweens.current.delete(id);
      else {
        const e = 1 - (1 - t) ** 3;
        poly = target.map((p, j) => lerp(tw.from[j], p, e));
        d = polyPath(poly);
      }
    }
    shown.current.set(id, { shape, poly });
    return { d, samples: route.samples };
  });
  const tweening = tweens.current.size > 0;
  useEffect(() => {
    if (!tweening) return;
    const raf = requestAnimationFrame(() => setFrame((n) => n + 1));
    return () => cancelAnimationFrame(raf);
  });

  const shapes = draft.map((l) => {
    const la = line(l.a), lb = line(l.b);
    if (!la || !lb) return null;
    return { a0: lerp(...la, l.a.start), a1: lerp(...la, l.a.end), b0: lerp(...lb, l.b.start), b1: lerp(...lb, l.b.end) };
  });

  // The fit frames the displays. Labels and routes keep a constant size on screen, so they get
  // a margin in screen pixels, which keeps the fit the same whatever the zoom it starts from.
  const fitPad = 24 + 30 + CLEARANCE + LANE_GAP * lane;
  const fitView = () => size.w > 0 && setCamera(fit(displays, base, size, fitPad));

  // A new display setup gets a fitted view once it has been measured.
  useEffect(() => {
    if (!monitors.length || size.w <= 0 || layoutFor !== setup || fittedFor.current === setup) return;
    fittedFor.current = setup;
    fitView();
  });

  function commit(next: Link[], nextIds = ids.current, before: Snapshot = { links, ids: ids.current }) {
    history.current = record(history.current, before);
    ids.current = nextIds;
    onSave(next);
  }

  function step(which: "undo" | "redo") {
    const res = (which === "undo" ? undo : redo)(history.current, { links, ids: ids.current });
    if (!res) return;
    history.current = res.history;
    ids.current = res.value.ids;
    setSelected(null);
    setToast(null);
    onSave(res.value.links);
  }

  function remove(i: number) {
    commit(links.filter((_, j) => j !== i), ids.current.filter((_, j) => j !== i));
    setSelected(null);
  }

  function rememberColour(next: Link[], idx: number, colour: number) {
    const key = linkKeys(next)[idx];
    if (picked[key] === colour) return;
    const p = { ...picked, [key]: colour };
    setPicked(p);
    store.set("ned.colours", p);
  }

  // Portals loaded from disk have no picked colour yet; pin the one they show now so later edits never recolour them.
  useEffect(() => {
    const keys = linkKeys(links);
    const shown = colourIndices(links, picked);
    const missing = keys.filter((k) => picked[k] === undefined);
    if (missing.length === 0) return;
    const p = { ...picked, ...Object.fromEntries(missing.map((k) => [k, shown[keys.indexOf(k)]])) };
    setPicked(p);
    store.set("ned.colours", p);
  }, [links]);

  function screenPt(e: { clientX: number; clientY: number }): Pt {
    const r = host.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  const canvasPt = (e: { clientX: number; clientY: number }) => toCanvas(camera, base, size, screenPt(e));

  /** The free part of an edge to link to: the one under `f`, or the nearest big enough one. */
  function targetGap(spot: Spot, ls: Link[]): Span | null {
    const gaps = freeGaps(usedSpans(ls, spot)).filter(([s, e]) => e - s >= MIN_SPAN - 1e-9);
    if (!gaps.length) return null;
    return gaps.reduce((best, g) => {
      const d = (s: Span) => (spot.f < s[0] ? s[0] - spot.f : spot.f > s[1] ? spot.f - s[1] : 0);
      return d(g) < d(best) ? g : best;
    });
  }

  function hoverAt(p: Pt): (Spot & { gap: Span }) | null {
    const spot = snapEdge(p, lines, W(GRIP_RADIUS));
    if (!spot) return null;
    const gap = gapAt(links, spot, spot.f);
    return gap && gap[1] - gap[0] >= MIN_SPAN - 1e-9 ? { ...spot, gap } : null;
  }

  const insideBox = (p: Pt) => monitors.find((m) => {
    const r = boxes.get(m.id)!;
    return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  });

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    setMenu(null);
    if (mode) return;
    if (e.button === 1 || (e.button === 0 && space)) {
      e.preventDefault();
      svg.current!.setPointerCapture(e.pointerId);
      return setMode({ kind: "pan", last: screenPt(e) });
    }
    if (e.button !== 0) return;
    const p = canvasPt(e);
    svg.current!.setPointerCapture(e.pointerId);
    if (e.ctrlKey) {
      setHover(null);
      return setMode({ kind: "knife", from: p, to: p });
    }
    const t = (e.target as Element).closest("[data-link]") as HTMLElement | SVGElement | null;
    if (t) {
      const link = Number(t.dataset.link);
      const end = t.dataset.end as End | undefined;
      setSelected(link);
      setHover(null);
      if (t.dataset.handle && end) return setMode({ kind: "resize", link, end, which: t.dataset.handle as "start" | "end", orig: links, draft: links });
      if (t.dataset.bar && end) {
        const edge = links[link][end];
        const offset = project(p, line(edge)!).f - (edge.start + edge.end) / 2;
        return setMode({ kind: "move", link, end, orig: links, offset, cursor: p, target: null, placed: edge, moved: false });
      }
      return setMode({ kind: "slide", link, orig: links, grab: p, draft: links });
    }
    const spot = hoverAt(p);
    if (spot) {
      setSelected(null);
      return setMode({ kind: "connect", from: spot, to: p, target: null });
    }
    setSelected(null);
    const hit = insideBox(p);
    if (hit) setMode({ kind: "panel", id: hit.id, grab: p, orig: offsets[hit.id] ?? { x: 0, y: 0 }, before: offsets });
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!mode) {
      const overLink = !!(e.target as Element).closest("[data-link]");
      return setHover(overLink || e.ctrlKey || space ? null : hoverAt(canvasPt(e)));
    }
    if (mode.kind === "pan") {
      const s = screenPt(e);
      setCamera((c) => panBy(c, base, s.x - mode.last.x, s.y - mode.last.y));
      return setMode({ ...mode, last: s });
    }
    const p = canvasPt(e);
    switch (mode.kind) {
      case "knife":
        if (!e.ctrlKey) return setMode(null);
        return setMode({ ...mode, to: p });
      case "connect": {
        const spot = snapEdge(p, lines, W(SNAP_RADIUS), (r) => !onEdge(r, mode.from) && !!targetGap({ ...r, f: 0.5 }, links));
        const gap = spot && targetGap(spot, links);
        return setMode({ ...mode, to: p, target: spot && gap ? { ...spot, gap } : null });
      }
      case "panel": {
        // Displays can touch, like real ones, but never overlap: the dragged one slides along its neighbours.
        const m = monitors.find((x) => x.id === mode.id)!;
        const want = { x: mode.orig.x + p.x - mode.grab.x, y: mode.orig.y + p.y - mode.grab.y };
        const rect = (x: Monitor, o: Pt | undefined) => ({ x: x.border.left + (o?.x ?? 0), y: x.border.top + (o?.y ?? 0), w: x.width, h: x.height });
        const push = separate(rect(m, want), monitors.filter((x) => x.id !== mode.id).map((x) => rect(x, offsets[x.id])));
        return setOffsets({ ...offsets, [mode.id]: add(want, push) });
      }
      case "resize": {
        const ls = mode.orig.map((l) => ({ ...l, a: { ...l.a }, b: { ...l.b } }));
        const edge = ls[mode.link][mode.end];
        const [lo, hi] = room(mode.orig, mode.link, mode.end);
        const f = project(p, line(edge)!).f;
        if (mode.which === "start") edge.start = clamp(f, lo, edge.end - MIN_SPAN);
        else edge.end = clamp(f, edge.start + MIN_SPAN, hi);
        return setMode({ ...mode, draft: ls });
      }
      case "slide": {
        const along = (end: End) => {
          const [p0, p1] = line(mode.orig[mode.link][end])!;
          const d = sub(p1, p0);
          const move = sub(p, mode.grab);
          return (move.x * d.x + move.y * d.y) / (d.x * d.x + d.y * d.y);
        };
        return setMode({ ...mode, draft: slideBoth(mode.orig, mode.link, (along("a") + along("b")) / 2) });
      }
      case "move": {
        const me = mode.orig[mode.link];
        const other = me[mode.end === "a" ? "b" : "a"];
        const target = snapEdge(p, lines, W(SNAP_RADIUS), (r) => !onEdge(r, other));
        const moved = mode.moved || dist(p, mode.cursor) > W(3);
        if (!target) return setMode({ ...mode, cursor: p, target: null, placed: null, moved });
        const home = onEdge(target, me[mode.end]);
        const centre = clamp(target.f - (home ? mode.offset : 0), 0, 1);
        const spot = { ...target, f: centre };
        return setMode({ ...mode, cursor: p, target: spot, placed: placeEnd(mode.orig, mode.link, mode.end, spot), moved });
      }
    }
  }

  function finish(e?: React.PointerEvent<SVGSVGElement>) {
    if (!mode) return;
    if (e && svg.current?.hasPointerCapture(e.pointerId)) svg.current.releasePointerCapture(e.pointerId);
    switch (mode.kind) {
      case "connect": {
        const t = mode.target;
        const fromGap = gapAt(links, mode.from, mode.from.f);
        if (t && fromGap) {
          const next = [...links, { a: { monitor: mode.from.monitor, side: mode.from.side, start: fromGap[0], end: fromGap[1] }, b: { monitor: t.monitor, side: t.side, start: t.gap[0], end: t.gap[1] } }];
          const id = nextId.current++;
          rememberColour(next, next.length - 1, newColourIdx);
          commit(next, [...ids.current, id]);
          setSelected(next.length - 1);
          setFresh(id);
        }
        break;
      }
      case "move":
        if (mode.placed && !sameLinks(draft, links)) {
          rememberColour(draft, mode.link, colourIdx[mode.link]);
          commit(draft);
        }
        break;
      case "resize":
      case "slide":
        if (!sameLinks(mode.draft, links)) commit(mode.draft);
        break;
      case "panel":
        if (Object.keys(offsets).length) store.set(setup, offsets);
        break;
      case "knife": {
        const hits = knifeHits(mode);
        if (hits.length) {
          commit(links.filter((_, i) => !hits.includes(i)), ids.current.filter((_, i) => !hits.includes(i)));
          setSelected(null);
          setToast(hits.length);
          window.clearTimeout(toastTimer.current);
          toastTimer.current = window.setTimeout(() => setToast(null), 5000);
        }
        break;
      }
    }
    setMode(null);
  }

  function cancel() {
    if (mode?.kind === "panel") setOffsets(mode.before);
    setMode(null);
  }

  function knifeHits(m: { from: Pt; to: Pt }) {
    if (dist(m.from, m.to) < W(2)) return [];
    return draft.flatMap((_, i) => {
      const s = shapes[i];
      const r = routes[i];
      if (!s || !r) return [];
      return cutsPath(m.from, m.to, r.samples) || cutsPath(m.from, m.to, [s.a0, s.a1]) || cutsPath(m.from, m.to, [s.b0, s.b1]) ? [i] : [];
    });
  }
  const cutting = mode?.kind === "knife" ? knifeHits(mode) : [];

  function resetLayout() {
    setMenu(null);
    localStorage.removeItem(setup);
    const from = offsets;
    const t0 = performance.now();
    const tick = (t1: number) => {
      const t = Math.min((t1 - t0) / 260, 1);
      const f = (1 - t) ** 3;
      setOffsets(Object.fromEntries(Object.entries(from).map(([n, o]) => [n, { x: o.x * f, y: o.y * f }])));
      if (t < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  keyHandlers.current = {
    down(e) {
      if (hidden) return;
      const typing = (e.target as Element)?.closest?.("input, textarea, select, [contenteditable]");
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === "Escape") {
        if (mode) cancel();
        else if (menu) setMenu(null);
        else setSelected(null);
        return;
      }
      if (e.key === " " && !e.repeat && !(e.target as Element)?.closest?.("button, label, [role=button]")) {
        e.preventDefault();
        setSpace(true);
        setHover(null);
        return;
      }
      if (mode) return;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        return step(e.shiftKey ? "redo" : "undo");
      }
      if (mod && e.key.toLowerCase() === "y") {
        e.preventDefault();
        return step("redo");
      }
      if ((mod && e.key === "0") || (!mod && !e.altKey && e.key.toLowerCase() === "f")) {
        e.preventDefault();
        return fitView();
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selected !== null && selected < links.length) remove(selected);
    },
    up(e) {
      if (e.key === " ") setSpace(false);
      if (e.key === "Control" && mode?.kind === "knife") setMode(null);
    },
  };

  wheelHandler.current = (e) => {
    e.preventDefault();
    if (mode && mode.kind !== "pan") return;
    if (wheelPans(e)) setCamera((c) => panBy(c, base, -e.deltaX, -e.deltaY));
    else {
      const s = screenPt(e);
      setCamera((c) => zoomAround(c, base, size, s, wheelZoom(e.deltaY, e.deltaMode)));
    }
  };

  useEffect(() => {
    const down = (e: KeyboardEvent) => keyHandlers.current?.down(e);
    const up = (e: KeyboardEvent) => keyHandlers.current?.up(e);
    const blur = () => { setSpace(false); setMode((m) => (m?.kind === "knife" ? null : m)); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => wheelHandler.current?.(e);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [monitors.length > 0]);

  const sel = selected !== null && selected < draft.length ? selected : null;
  const moved = Object.values(offsets).some((o) => Math.abs(o.x) + Math.abs(o.y) > 0.5);

  /** Free parts of every edge something could be dropped on, for the faint highlight while dragging. */
  const dropGaps: { ref: EdgeRef; gap: Span }[] =
    mode?.kind === "connect"
      ? lines.flatMap(({ ref }) => (onEdge(ref, mode.from) ? [] : freeGaps(usedSpans(links, ref)).filter(([s, e]) => e - s >= MIN_SPAN - 1e-9).map((gap) => ({ ref, gap }))))
      : mode?.kind === "move" && mode.moved
        ? (() => {
            const me = mode.orig[mode.link];
            const len = me[mode.end].end - me[mode.end].start;
            return lines.flatMap(({ ref }) => (onEdge(ref, me[mode.end === "a" ? "b" : "a"]) ? [] : freeGaps(usedSpans(mode.orig, ref, { link: mode.link, end: mode.end })).filter(([s, e]) => e - s >= len - 1e-9).map((gap) => ({ ref, gap }))));
          })()
        : [];

  const seg = (ref: EdgeRef, [s, e]: Span) => {
    const ln = line(ref)!;
    return [lerp(...ln, s), lerp(...ln, e)] as const;
  };

  const cursor =
    mode?.kind === "pan" ? "grabbing"
    : space ? "grab"
    : mode?.kind === "panel" ? "grabbing"
    : mode?.kind === "move" || mode?.kind === "slide" ? "grabbing"
    : mode?.kind === "knife" || mode?.kind === "connect" || hover ? "crosshair"
    : "default";

  return (
    <div className={`canvas ${enabled ? "" : "is-off"}`} hidden={hidden} onContextMenu={(e) => {
      e.preventDefault();
      if (mode) return;
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const hit = (e.target as Element).closest("[data-link]") as HTMLElement | null;
      setMenu({ x: e.clientX - r.left, y: e.clientY - r.top, link: hit ? Number(hit.dataset.link) : null });
    }}>
      <div ref={host} className="canvas-host">
        {monitors.length > 0 && size.w > 0 && (
          <svg
            ref={svg}
            className="canvas-svg"
            viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(e) => finish(e)}
            onPointerCancel={() => cancel()}
            onPointerLeave={() => !mode && (setHover(null), setHoveredLink(null))}
            onDoubleClick={(e) => {
              if (mode || (e.target as Element).closest("[data-link]")) return;
              if (!insideBox(canvasPt(e))) fitView();
            }}
            onAuxClick={(e) => e.preventDefault()}
            style={{ cursor }}
          >
            {monitors.map((m, mi) => {
              const r = boxes.get(m.id)!;
              const image = captures[m.id] || wallpapers[m.id];
              return (
                <g key={m.id}>
                  <defs><clipPath id={`screen-${mi}`}><rect x={r.x} y={r.y} width={r.w} height={r.h} rx={W(10)} /></clipPath></defs>
                  <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={W(10)} fill="#050506" stroke="#050506" strokeWidth={6} vectorEffect="non-scaling-stroke" />
                  <g clipPath={`url(#screen-${mi})`}>
                    <rect x={r.x} y={r.y} width={r.w} height={r.h} fill="#141518" />
                    {image && <image href={image} x={r.x} y={r.y} width={r.w} height={r.h} preserveAspectRatio="xMidYMid slice" />}
                    {image && <rect x={r.x} y={r.y} width={r.w} height={r.h} fill="#0a0a0b" fillOpacity={captures[m.id] ? 0.3 : 0.45} />}
                  </g>
                  <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={W(10)} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  {SIDES.map((side) => {
                    const [p0, p1] = edgeLine(r, side);
                    return <line key={side} className={pulse ? "edge-pulse" : undefined} x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke={IDLE_EDGE}
                      strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" onAnimationEnd={() => setPulse(false)} />;
                  })}
                </g>
              );
            })}

            {monitors.map((m, mi) => {
              const label = labels[mi];
              return label.detail > 0 && (
                <text key={m.id} className="monitor-name" x={label.anchor === "end" ? label.rect.x + label.rect.w : label.rect.x} y={label.rect.y + W(13)} textAnchor={label.anchor}
                    fill="#ededef" fontSize={W(12)} fontWeight={500} pointerEvents="none">
                    {m.model}
                    {label.detail > 1 && <tspan className="monitor-resolution" dx={W(8)} fill="#8a8f98" fontSize={W(11)} fontWeight={400}>{m.width} × {m.height} · {Math.round(m.scale * 100)}%</tspan>}
                    {label.detail > 1 && m.primary && <tspan className="main-label" dx={W(8)} fill="#c9cbd0" fontSize={W(11)} fontWeight={500}>Main</tspan>}
                </text>
              );
            })}

            {dropGaps.map(({ ref, gap }) => {
              const [p0, p1] = seg(ref, gap);
              return <line key={`${ref.monitor}:${ref.side}:${gap[0]}`} x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y}
                stroke={mode?.kind === "move" ? colours[mode.link] : newColour} strokeOpacity={0.35} strokeWidth={3} strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />;
            })}

            {routes.map((rt, i) => {
              const s = shapes[i];
              if (!rt || !s) return null;
              const id = ids.current[i];
              const on = sel === i;
              const cut = cutting.includes(i);
              const colour = cut ? CUT_COLOUR : colours[i];
              const float = floating && floating.link === i ? floating : null;
              const active = on || hoveredLink === i || (mode && "link" in mode && mode.link === i);
              return (
                <g key={id} className={[fresh === id && "portal-in", !enabled && "ned-off", links[i].disabled && "portal-disabled"].filter(Boolean).join(" ") || undefined} onAnimationEnd={() => setFresh(null)}
                  onPointerEnter={() => !mode && setHoveredLink(i)} onPointerLeave={() => !mode && setHoveredLink(null)}>
                  {!float && <>
                    <path d={rt.d} fill="none" stroke="transparent" strokeWidth={20} vectorEffect="non-scaling-stroke" data-link={i} style={{ cursor: "grab" }} />
                    <path d={rt.d} fill="none" stroke={colour} strokeOpacity={on || cut ? 1 : 0.85} strokeWidth={cut ? 4 : 3} strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />
                  </>}
                  {(["a", "b"] as const).map((end) => {
                    if (float && float.end === end) return null;
                    const [p0, p1] = end === "a" ? [s.a0, s.a1] : [s.b0, s.b1];
                    const vertical = draft[i][end].side === "left" || draft[i][end].side === "right";
                    const spanLength = dist(p0, p1);
                    const grips = [p0, p1].map((p) => vertical
                      ? { x: p.x - W(2), y: p.y - W(5), width: W(4), height: W(10) }
                      : { x: p.x - W(5), y: p.y - W(2), width: W(10), height: W(4) });
                    return (
                      <g key={end}>
                        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="transparent" strokeWidth={22} vectorEffect="non-scaling-stroke"
                          data-link={i} data-end={end} data-bar="1" style={{ cursor: mode ? undefined : "grab" }} />
                        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke={colour} strokeWidth={4} strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />
                        {(["start", "end"] as const).map((which) => {
                          const p = which === "start" ? p0 : p1;
                          const q = lerp(p0, p1, which === "start" ? Math.min(1, W(12) / spanLength) : Math.max(0, 1 - W(12) / spanLength));
                          return <line key={which} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="transparent" strokeWidth={22} vectorEffect="non-scaling-stroke"
                            data-link={i} data-end={end} data-handle={which} style={{ cursor: vertical ? "ns-resize" : "ew-resize" }} />;
                        })}
                        {active && !cut && grips.map((g, gi) => <rect key={gi} {...g} rx={W(2)} fill={colour} stroke="#0a0a0b" strokeWidth={1} vectorEffect="non-scaling-stroke" pointerEvents="none" />)}
                      </g>
                    );
                  })}
                </g>
              );
            })}

            {mode?.kind === "move" && mode.target && (() => {
              // The drop spot: bright when it fits, red when it would overlap.
              const me = mode.orig[mode.link][mode.end];
              const len = me.end - me.start;
              const span: Span = mode.placed ? [mode.placed.start, mode.placed.end] : (() => {
                const s = clamp(mode.target.f - len / 2, 0, 1 - len);
                return [s, s + len];
              })();
              const [p0, p1] = seg(mode.target, span);
              return <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke={mode.placed ? colours[mode.link] : CUT_COLOUR} strokeWidth={6}
                strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />;
            })()}

            {floating && (() => {
              // A picked-up end with nowhere valid under it: a live line from the other end to the cursor.
              const other = draft[floating.link][floating.end === "a" ? "b" : "a"];
              const ln = line(other)!;
              const from = lerp(...ln, (other.start + other.end) / 2);
              const to = floating.cursor;
              const kk = Math.min(dist(from, to) * 0.35, W(80));
              const c0 = add(from, NORMAL[other.side], kk);
              return <path d={`M${from.x} ${from.y} C${c0.x} ${c0.y} ${to.x} ${to.y} ${to.x} ${to.y}`} fill="none" stroke={colours[floating.link]}
                strokeWidth={3} strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />;
            })()}

            {hover && !mode && (() => {
              const [g0, g1] = seg(hover, hover.gap);
              const at = lerp(...line(hover)!, hover.f);
              const s = W(16);
              const arm = W(4);
              return (
                <g pointerEvents="none">
                  <line x1={g0.x} y1={g0.y} x2={g1.x} y2={g1.y} stroke={newColour} strokeOpacity={0.55} strokeWidth={3} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                  <rect x={at.x - s / 2} y={at.y - s / 2} width={s} height={s} rx={W(4)} fill="#141518" stroke={newColour} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                  <path d={`M${at.x - arm} ${at.y} H${at.x + arm} M${at.x} ${at.y - arm} V${at.y + arm}`} stroke={newColour} strokeWidth={1.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                </g>
              );
            })()}

            {mode?.kind === "connect" && (() => {
              const fromGap = gapAt(links, mode.from, mode.from.f);
              const [f0, f1] = fromGap ? seg(mode.from, fromGap) : [null, null];
              const from = lerp(...line(mode.from)!, mode.from.f);
              const t = mode.target;
              const target = t ? lerp(...line(t)!, clamp(t.f, t.gap[0], t.gap[1])) : mode.to;
              const kk = t ? Math.max(dist(from, target) * 0.35, W(30)) : Math.min(dist(from, target) * 0.35, W(80));
              const c0 = add(from, NORMAL[mode.from.side], kk);
              const c1 = t ? add(target, NORMAL[t.side as Side], kk) : target;
              const [t0, t1] = t ? seg(t, t.gap) : [null, null];
              return (
                <g pointerEvents="none">
                  {f0 && f1 && <line x1={f0.x} y1={f0.y} x2={f1.x} y2={f1.y} stroke={newColour} strokeWidth={4} strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
                  {t0 && t1 && <line x1={t0.x} y1={t0.y} x2={t1.x} y2={t1.y} stroke={newColour} strokeWidth={6} strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
                  <path d={`M${from.x} ${from.y} C${c0.x} ${c0.y} ${c1.x} ${c1.y} ${target.x} ${target.y}`} fill="none"
                    stroke={newColour} strokeWidth={3} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                </g>
              );
            })()}

            {mode?.kind === "knife" && (
              <line x1={mode.from.x} y1={mode.from.y} x2={mode.to.x} y2={mode.to.y} stroke="#ededef" strokeWidth={W(1.5)}
                strokeDasharray={`${W(6)} ${W(5)}`} strokeLinecap="round" pointerEvents="none" />
            )}
          </svg>
        )}
      </div>

      {menu && (
        <div className="canvas-menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()}>
          {menu.link !== null && (
            <button onClick={() => {
              commit(links.map((l, j) => (j === menu.link ? { ...l, disabled: !l.disabled } : l)));
              setMenu(null);
            }}>{links[menu.link]?.disabled ? "Enable portal" : "Disable portal"}</button>
          )}
          <button disabled={!moved} onClick={resetLayout}>Reset layout</button>
        </div>
      )}
      {menu && <div className="menu-scrim" onPointerDown={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMenu(null); }} />}

      {toast !== null && (
        <div className="cut-toast">
          <span>Cut {toast} portal{toast === 1 ? "" : "s"}</span>
          <span aria-hidden="true">·</span>
          <button className="text-button" onClick={() => step("undo")}>Undo</button>
        </div>
      )}

      {links.length === 0 && toast === null && <div className="empty-state"><strong>Link two edges</strong><span>Drag from any screen edge onto another edge. The cursor will cross between them.</span></div>}
      {links.length > 0 && (
        <footer className="command-bar">
          <ul className="portal-list">
            {links.map((l, i) => (
              <li key={ids.current[i]} className={`portal-chip ${sel === i ? "selected" : ""} ${l.disabled ? "is-disabled" : ""}`} role="button" tabIndex={0}
                style={{ "--portal": PORTAL_COLOURS[colourIndices(links, picked)[i]] } as CSSProperties}
                onClick={() => setSelected(i)} onKeyDown={(event) => { if (event.key === "Enter") setSelected(i); }}>
                <span className="chip-label" title={`${describe(l.a, monitors)} ↔ ${describe(l.b, monitors)}`}>{shortName(l.a, monitors)} ↔ {shortName(l.b, monitors)}</span>
                <button className="chip-delete" aria-label="Delete portal" onClick={(e) => { e.stopPropagation(); remove(i); }}>
                  <svg viewBox="0 0 10 10"><path d="m2 2 6 6m0-6-6 6" /></svg>
                </button>
              </li>
            ))}
          </ul>
          <div className="key-hints" aria-label="Keyboard and mouse shortcuts">
            <span><kbd>Del</kbd> Remove</span>
            <span><kbd>Esc</kbd> Cancel</span>
            <span><kbd>Ctrl-drag</kbd> Cut</span>
          </div>
        </footer>
      )}
    </div>
  );
}
