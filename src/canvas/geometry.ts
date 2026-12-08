import type { Edge, Link, Monitor, Side } from "../types/monitor";

export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type EdgeRef = { monitor: string; side: Side };
export type Spot = EdgeRef & { f: number };
export type Span = [number, number];

export const SIDES: Side[] = ["left", "right", "top", "bottom"];
export const NORMAL: Record<Side, Pt> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };
/** Smallest portal, as a fraction of its edge. */
export const MIN_SPAN = 0.06;
const EPS = 1e-9;

export const add = (p: Pt, q: Pt, k = 1): Pt => ({ x: p.x + q.x * k, y: p.y + q.y * k });
export const sub = (p: Pt, q: Pt): Pt => ({ x: p.x - q.x, y: p.y - q.y });
export const dist = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y);
export const lerp = (p: Pt, q: Pt, t: number): Pt => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const onEdge = (e: EdgeRef, o: EdgeRef) => e.monitor === o.monitor && e.side === o.side;
export const edgeKey = (e: EdgeRef) => `${e.monitor}:${e.side}`;

/** The monitor box as drawn: its real rectangle moved by the layout offset and inset so neighbours' edges don't touch. */
export function boxOf(m: Monitor, off: Pt | undefined): Rect {
  const g = Math.min(m.width, m.height) * 0.025;
  return { x: m.border.left + (off?.x ?? 0) + g, y: m.border.top + (off?.y ?? 0) + g, w: m.width - 2 * g, h: m.height - 2 * g };
}

/** Edge endpoints, ordered left to right / top to bottom like the fractions the hook uses.
 * Pulled back from the corners so two edges' handles never sit on the same spot. */
export function edgeLine(r: Rect, side: Side): [Pt, Pt] {
  const c = Math.min(r.w, r.h) * 0.05;
  const [l, t, rt, b] = [r.x, r.y, r.x + r.w, r.y + r.h];
  return {
    left: [{ x: l, y: t + c }, { x: l, y: b - c }],
    right: [{ x: rt, y: t + c }, { x: rt, y: b - c }],
    top: [{ x: l + c, y: t }, { x: rt - c, y: t }],
    bottom: [{ x: l + c, y: b }, { x: rt - c, y: b }],
  }[side] as [Pt, Pt];
}

export function project(p: Pt, [p0, p1]: [Pt, Pt]) {
  const d = sub(p1, p0);
  const f = clamp(((p.x - p0.x) * d.x + (p.y - p0.y) * d.y) / (d.x * d.x + d.y * d.y), 0, 1);
  return { f, d: dist(p, lerp(p0, p1, f)) };
}

export type EdgeLines = { ref: EdgeRef; line: [Pt, Pt] }[];

/** The edge nearest `p` within `radius`, skipping any `accept` rejects. Ties keep the first edge. */
export function snapEdge(p: Pt, lines: EdgeLines, radius: number, accept: (e: EdgeRef) => boolean = () => true): Spot | null {
  let best: (Spot & { d: number }) | null = null;
  for (const { ref, line } of lines) {
    if (!accept(ref)) continue;
    const { f, d } = project(p, line);
    if (d <= radius && (!best || d < best.d - EPS)) best = { ...ref, f, d };
  }
  return best && { monitor: best.monitor, side: best.side, f: best.f };
}

type EndRef = { link: number; end: "a" | "b" };

/** Parts of an edge portals use, sorted, leaving out `skip`. */
export function usedSpans(links: Link[], edge: EdgeRef, skip?: EndRef | EndRef[]): Span[] {
  const skips = skip ? (Array.isArray(skip) ? skip : [skip]) : [];
  return links
    .flatMap((l, i) => (["a", "b"] as const).filter((k) => !skips.some((s) => s.link === i && s.end === k)).map((k) => l[k]))
    .filter((e) => onEdge(e, edge))
    .map((e): Span => [e.start, e.end])
    .sort((p, q) => p[0] - q[0]);
}

/** Free parts of an edge, in order. */
export function freeGaps(used: Span[]): Span[] {
  const gaps: Span[] = [];
  let cursor = 0;
  for (const [s, e] of [...used, [1, 1] as Span]) {
    if (s - cursor > EPS) gaps.push([cursor, s]);
    cursor = Math.max(cursor, e);
  }
  return gaps;
}

/** The free part of an edge that holds `f`, or null when `f` sits on a portal. */
export function gapAt(links: Link[], edge: EdgeRef, f: number, skip?: EndRef | EndRef[]): Span | null {
  return freeGaps(usedSpans(links, edge, skip)).find(([s, e]) => f >= s - EPS && f <= e + EPS) ?? null;
}

/** Largest free part of an edge. */
export function freeSpan(edge: EdgeRef, links: Link[]): Span {
  return freeGaps(usedSpans(links, edge)).reduce<Span>((best, g) => (g[1] - g[0] > best[1] - best[0] ? g : best), [0, 0]);
}

/** Whether an edge can take a new portal anywhere. */
export const hasRoom = (edge: EdgeRef, links: Link[]) => {
  const [s, e] = freeSpan(edge, links);
  return e - s >= MIN_SPAN - EPS;
};

/** How far the end of a portal may grow before it meets another portal on the same edge. */
export function room(links: Link[], li: number, end: "a" | "b"): Span {
  const me = links[li][end];
  let lo = 0;
  let hi = 1;
  links.forEach((l, i) =>
    (["a", "b"] as const).forEach((k) => {
      if (i === li && k === end) return;
      const e = l[k];
      if (!onEdge(e, me)) return;
      if (e.end <= me.start + EPS) lo = Math.max(lo, e.end);
      if (e.start >= me.end - EPS) hi = Math.min(hi, e.start);
    }),
  );
  return [lo, hi];
}

/** Fit a span of length `len` centred on `centre` inside `[lo, hi]`. Null when it can't fit. */
export function fitSpan(centre: number, len: number, [lo, hi]: Span): Span | null {
  const l = clamp(len, 0, 1);
  if (hi - lo < l - EPS) return null;
  const start = clamp(centre - l / 2, lo, hi - l);
  return [start, start + l];
}

/**
 * Where one end of a portal lands when dropped on `target` at fraction `centre`:
 * it keeps its length as a fraction of the edge, clamped into the free part under the cursor.
 * Null when that would overlap another portal, or join the portal's two ends on one edge.
 */
export function placeEnd(links: Link[], li: number, end: "a" | "b", target: Spot): Edge | null {
  const me = links[li][end];
  const other = links[li][end === "a" ? "b" : "a"];
  if (onEdge(other, target)) return null;
  const gap = gapAt(links, target, target.f, { link: li, end });
  if (!gap) return null;
  const span = fitSpan(target.f, me.end - me.start, gap);
  return span && { monitor: target.monitor, side: target.side, start: span[0], end: span[1] };
}

/** Move one end of a portal to a new place, returning a new links array. */
export const withEnd = (links: Link[], li: number, end: "a" | "b", edge: Edge): Link[] =>
  links.map((l, i) => (i === li ? { ...l, [end]: edge } : l));

/** Slide both ends of a portal along their edges by the same fraction, stopped by whichever end reaches a neighbour first. */
export function slideBoth(links: Link[], li: number, d: number): Link[] {
  const l = links[li];
  const [aLo, aHi] = room(links, li, "a");
  const [bLo, bHi] = room(links, li, "b");
  const s = clamp(d, Math.max(aLo - l.a.start, bLo - l.b.start), Math.min(aHi - l.a.end, bHi - l.b.end));
  const shift = (e: Edge): Edge => ({ ...e, start: e.start + s, end: e.end + s });
  return links.map((x, i) => (i === li ? { ...l, a: shift(l.a), b: shift(l.b) } : x));
}

/** Point where segments ab and cd cross, or null. Touching counts. */
export function segmentHit(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const r = sub(b, a);
  const s = sub(d, c);
  const den = r.x * s.y - r.y * s.x;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den;
  const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den;
  return t >= -EPS && t <= 1 + EPS && u >= -EPS && u <= 1 + EPS ? add(a, r, t) : null;
}

/** Whether the cut from a to b crosses a path given as a polyline of samples. */
export const cutsPath = (a: Pt, b: Pt, samples: Pt[]) => samples.some((p, i) => i > 0 && !!segmentHit(a, b, samples[i - 1], p));

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Shift `r` the least distance that takes it off every rectangle in `others`,
 * so a dragged display slides along its neighbours rather than over them.
 */
export function separate(r: Rect, others: Rect[]): Pt {
  let d: Pt = { x: 0, y: 0 };
  for (let pass = 0; pass < 8; pass++) {
    const cur = { ...r, x: r.x + d.x, y: r.y + d.y };
    const hit = others.find((o) => overlaps(cur, o));
    if (!hit) return d;
    const moves: Pt[] = [
      { x: hit.x - (cur.x + cur.w), y: 0 },
      { x: hit.x + hit.w - cur.x, y: 0 },
      { x: 0, y: hit.y - (cur.y + cur.h) },
      { x: 0, y: hit.y + hit.h - cur.y },
    ];
    // Prefer a move that doesn't land on another rectangle.
    const free = moves.filter((m) => !others.some((o) => overlaps({ ...cur, x: cur.x + m.x, y: cur.y + m.y }, o)));
    const best = (free.length ? free : moves).reduce((p, q) => (Math.hypot(q.x, q.y) < Math.hypot(p.x, p.y) ? q : p));
    d = add(d, best);
  }
  return d;
}
