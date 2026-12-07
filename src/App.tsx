import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./index.css";
import { Config, Edge, Link, Monitor, Side } from "./types/monitor";

type Pt = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };
type Offsets = Record<string, Pt>;
type Spot = { monitor: string; side: Side; f: number };
type Drag =
  | { kind: "connect"; from: Spot; to: Pt }
  | { kind: "handle"; link: number; end: "a" | "b"; which: "start" | "end" }
  | { kind: "slide"; link: number; end: "a" | "b"; grab: number; orig: Edge }
  | { kind: "monitor"; name: string; grab: Pt; orig: Pt };

const BRAND = "#38bdf8";
const SIDES: Side[] = ["left", "right", "top", "bottom"];
const NORMAL: Record<Side, Pt> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };
const MIN_SPAN = 0.06;

const add = (p: Pt, q: Pt, k = 1) => ({ x: p.x + q.x * k, y: p.y + q.y * k });
const dist = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y);
const lerp = (p: Pt, q: Pt, t: number) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const onEdge = (e: { monitor: string; side: Side }, o: { monitor: string; side: Side }) =>
  e.monitor === o.monitor && e.side === o.side;
const displayName = (name: string) => name.replace(/^\\\\\.\\DISPLAY/, "Display ");
const pct = (f: number) => Math.round(f * 100);
const describe = (e: Edge) =>
  `${displayName(e.monitor)} ${e.side}` + (e.start > 0 || e.end < 1 ? ` ${pct(e.start)}–${pct(e.end)}%` : "");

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

/** Largest part of an edge no other portal uses, or the whole edge if the free parts are too small. */
function freeSpan(edge: { monitor: string; side: Side }, links: Link[]): [number, number] {
  const used = links.flatMap((l) => [l.a, l.b]).filter((e) => onEdge(e, edge)).sort((p, q) => p.start - q.start);
  let best: [number, number] = [0, 0];
  let cursor = 0;
  for (const e of [...used, { start: 1, end: 1 }]) {
    if (e.start - cursor > best[1] - best[0]) best = [cursor, e.start];
    cursor = Math.max(cursor, e.end);
  }
  return best[1] - best[0] >= 0.15 ? best : [0, 1];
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
  const [unit, setUnit] = useState(1);
  const svg = useRef<SVGSVGElement>(null);
  const frozenView = useRef<string | null>(null);

  useEffect(() => {
    invoke<{ monitors: Monitor[]; config: Config }>("load").then((s) => {
      setMonitors(s.monitors);
      setConfig(s.config);
    });
  }, []);

  function save(next: Config) {
    setConfig(next);
    invoke("save", { config: next });
  }

  function remove(i: number) {
    save({ ...config, links: config.links.filter((_, j) => j !== i) });
    setSelected(null);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrag(null);
        setSelected(null);
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selected !== null) remove(selected);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const boxes = new Map(monitors.map((m) => [m.name, boxOf(m, offsets[m.name])]));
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
    const k = Math.max(dist(p, q) * 0.35, (maxX - minX) * 0.05);
    const towards = (q.x - p.x) * n.x + (q.y - p.y) * n.y;
    if (towards >= 0) return [add(p, n, k), add(q, m, k)];
    const perp = n.x !== 0 ? { x: 0, y: -1 } : { x: -1, y: 0 };
    // The bow side comes from the whole edges, so resizing a span never flips the curve.
    const sign = perp.y !== 0 ? (between.y > centre.y + 1 ? -1 : 1) : between.x > centre.x + 1 ? -1 : 1;
    const dir = { x: perp.x * sign, y: perp.y * sign };
    const mid = lerp(p, q, 0.5);
    const toBound = dir.y < 0 ? mid.y - minY : dir.y > 0 ? maxY - mid.y : dir.x < 0 ? mid.x - minX : maxX - mid.x;
    const lift = toBound * 1.5 + k;
    const out = k + lift * 0.6;
    return [add(add(p, n, out), dir, lift), add(add(q, m, out), dir, lift)];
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
    const centreLine = `M${P(ma)} C${P(c0)} ${P(c1)} ${P(mb)}`;
    return { a0, a1, b0, b1, ma, mb, c0, c1, centreLine };
  }

  const shapes = config.links.map(portalShape);
  const bez = (p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number) => {
    const u = 1 - t;
    return {
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    };
  };
  const curvePts = shapes.flatMap((s) =>
    s ? Array.from({ length: 21 }, (_, i) => bez(s.ma, s.c0, s.c1, s.mb, i / 20)) : [],
  );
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
        if (except && onEdge({ monitor: m.name, side }, except)) continue;
        const { f, d } = project(p, line({ monitor: m.name, side })!);
        if (!best || d < best.d) best = { monitor: m.name, side, f, d };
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
      const r = boxes.get(m.name)!;
      return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
    });
    setSelected(null);
    if (hit) setDrag({ kind: "monitor", name: hit.name, grab: p, orig: offsets[hit.name] ?? { x: 0, y: 0 } });
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const p = toCanvas(e);
    if (!drag) return setHover(nearestEdge(p));
    if (drag.kind === "connect") {
      setDrag({ ...drag, to: p });
      setHover(nearestEdge(p, drag.from));
    } else if (drag.kind === "monitor") {
      setOffsets({ ...offsets, [drag.name]: { x: drag.orig.x + p.x - drag.grab.x, y: drag.orig.y + p.y - drag.grab.y } });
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
        const a: Edge = { monitor: drag.from.monitor, side: drag.from.side, start: as, end: ae };
        const b: Edge = { monitor: to.monitor, side: to.side, start: bs, end: be };
        // A new portal takes the part of each edge it covers from any portal already there.
        const overlaps = (x: Edge, y: Edge) => onEdge(x, y) && x.start < y.end && y.start < x.end;
        const kept = config.links.filter((l) => ![l.a, l.b].some((x) => overlaps(x, a) || overlaps(x, b)));
        save({ ...config, links: [...kept, { a, b }] });
        setSelected(kept.length);
        setFresh(kept.length);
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

  const hint =
    drag?.kind === "connect"
      ? "Release on another edge to link."
      : selected !== null
        ? "Drag the ends to resize, the bar to slide."
        : "Drag an edge onto another edge to link.";

  const sel = selected !== null && selected < config.links.length ? selected : null;
  const W = (px: number) => px * unit;

  return (
    <div className="app-shell">
      <header className="app-header">
        <span className="wordmark">ned</span>
        <div className="header-actions">
          {moved && (
            <span className="view-note">
              Moved in this view only. Windows' display arrangement is unchanged.{" "}
              <button className="text-button" onClick={resetLayout}>
                Reset view
              </button>
            </span>
          )}
          <label className="toggle-label">
            <input
              type="checkbox"
              className="toggle-input"
              checked={config.enabled}
              onChange={(e) => save({ ...config, enabled: e.target.checked })}
            />
            <span className="toggle-track" aria-hidden="true"><span /></span>
            <span>Teleport {config.enabled ? "on" : "off"}</span>
          </label>
        </div>
      </header>

      <div className="canvas">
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
            style={{ cursor: drag?.kind === "monitor" ? "grabbing" : hover ? "crosshair" : "default" }}
          >
            <defs>
              <linearGradient id="monitor-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#17181b" />
                <stop offset="1" stopColor="#121315" />
              </linearGradient>
            </defs>
            {monitors.map((m) => {
              const r = boxes.get(m.name)!;
              return (
                <g key={m.name}>
                  <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={W(10)} fill="url(#monitor-fill)" stroke="rgba(255,255,255,0.08)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  <line x1={r.x + W(10)} y1={r.y + W(1)} x2={r.x + r.w - W(10)} y2={r.y + W(1)} stroke="rgba(255,255,255,0.06)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  <text className="monitor-name" x={r.x + r.w / 2} y={r.y + r.h / 2} textAnchor="middle" fill="#ededef" fontSize={W(14)} fontWeight={600}>
                    {displayName(m.name)}
                  </text>
                  <text className="monitor-resolution" x={r.x + r.w / 2} y={r.y + r.h / 2 + W(19)} textAnchor="middle" fill="#8a8f98" fontSize={W(11)}>
                    {m.width} × {m.height}
                  </text>
                  {SIDES.map((side) => {
                    const [p0, p1] = line({ monitor: m.name, side })!;
                    const lit = hover && onEdge(hover, { monitor: m.name, side });
                    return (
                      <line key={side} x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke={lit ? "#8a8f98" : "#3a3d44"}
                        strokeWidth={lit ? 3 : 1} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                    );
                  })}
                </g>
              );
            })}

            {shapes.map((s, i) => {
              if (!s) return null;
              const on = sel === i;
              return (
                <g key={i} className={fresh === i ? "portal-in" : undefined}>
                  <path d={s.centreLine} fill="none" stroke="transparent" strokeWidth={18} vectorEffect="non-scaling-stroke"
                    data-link={i} style={{ cursor: "pointer" }} />
                  <path d={s.centreLine} fill="none" stroke={BRAND} strokeOpacity={on ? 1 : 0.82} strokeWidth={2}
                    strokeLinecap="round" vectorEffect="non-scaling-stroke" pointerEvents="none" />
                  <path d={s.centreLine} fill="none" stroke="#ededef" strokeOpacity={0.2} strokeWidth={2}
                    className="flow" vectorEffect="non-scaling-stroke" pointerEvents="none" />
                  {(["a", "b"] as const).map((end) => {
                    const [p0, p1] = end === "a" ? [s.a0, s.a1] : [s.b0, s.b1];
                    return (
                      <g key={end}>
                        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="transparent" strokeWidth={22} vectorEffect="non-scaling-stroke"
                          data-link={i} data-end={end} data-bar="1" style={{ cursor: "grab" }} />
                        <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke={BRAND} strokeWidth={2} strokeLinecap="round"
                          vectorEffect="non-scaling-stroke" pointerEvents="none" />
                        {(["start", "end"] as const).map((which) => {
                          const p = which === "start" ? p0 : p1;
                          return (
                            <circle key={which} cx={p.x} cy={p.y} r={W(7)} fill="#fff" stroke={BRAND}
                              strokeWidth={2} vectorEffect="non-scaling-stroke" data-link={i} data-end={end} data-handle={which}
                              style={{ cursor: "ew-resize", transition: "r 150ms ease-out" }} />
                          );
                        })}
                      </g>
                    );
                  })}
                </g>
              );
            })}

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
                      stroke={BRAND} strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
                    <path d={`M${from.x} ${from.y} C${c0.x} ${c0.y} ${c1.x} ${c1.y} ${target.x} ${target.y}`} fill="none"
                      stroke="#ededef" strokeOpacity={0.2} strokeWidth={2} className="flow" vectorEffect="non-scaling-stroke" />
                    <circle cx={from.x} cy={from.y} r={W(7)} fill="#fff" stroke={BRAND} strokeWidth={2} vectorEffect="non-scaling-stroke" />
                    <circle cx={target.x} cy={target.y} r={W(7)} fill="#fff" stroke={BRAND}
                      strokeWidth={2} vectorEffect="non-scaling-stroke" />
                  </g>
                );
              })()}
          </svg>
        )}
        <footer className="command-bar">
        <p className="command-hint">{hint}</p>
        <ul className="portal-list">
          {config.links.map((l, i) => (
            <li key={i}
              className={`portal-chip ${sel === i ? "selected" : ""}`}
              onClick={() => setSelected(i)}>
              {describe(l.a)} ↔ {describe(l.b)}
              <button className="chip-delete" aria-label="Delete portal"
                onClick={(e) => { e.stopPropagation(); remove(i); }}>
                ×
              </button>
            </li>
          ))}
        </ul>
        <div className="key-hints" aria-label="Keyboard and mouse shortcuts">
          <span><kbd>Del</kbd> Remove</span>
          <span><kbd>Esc</kbd> Cancel</span>
        </div>
        </footer>
      </div>
    </div>
  );
}

export default App;
