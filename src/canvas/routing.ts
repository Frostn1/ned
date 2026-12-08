import { type Pt, type Rect, add, dist, lerp } from "./geometry";

/** Everything a route has to keep clear of, in canvas units. */
export type RouteEnv = {
  /** Display boxes. */
  boxes: Rect[];
  /** Labels under the displays, one per box, in the same order. */
  labels: Rect[];
  /** Gap kept between a route and any display or label it passes. */
  clearance: number;
  /** Gap between neighbouring parallel routes. */
  laneGap: number;
};

/** One end of a route: the point on the edge, the edge's outward normal, the edge centre and the display it sits on. */
export type RouteEnd = { p: Pt; n: Pt; stable: Pt; box: number };

export type Route = { family: string; samples: Pt[]; d: string };

type Dir = "left" | "right" | "top" | "bottom";
const dirOf = (v: Pt): Dir => (v.x < 0 ? "left" : v.x > 0 ? "right" : v.y < 0 ? "top" : "bottom");

/** Switching to another family needs the new one to be this much shorter. */
export const HYSTERESIS = 0.2;

export const grow = (r: Rect, k: number): Rect => ({ x: r.x - k, y: r.y - k, w: r.w + 2 * k, h: r.h + 2 * k });
const inside = (p: Pt, r: Rect) => p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;

/** Whether an axis-aligned segment passes through the inside of a rectangle. */
function crosses(a: Pt, b: Pt, r: Rect) {
  const [l, t, rt, bt] = [r.x, r.y, r.x + r.w, r.y + r.h];
  if (Math.abs(a.x - b.x) < 1e-9) return a.x > l && a.x < rt && Math.max(Math.min(a.y, b.y), t) < Math.min(Math.max(a.y, b.y), bt);
  if (Math.abs(a.y - b.y) < 1e-9) return a.y > t && a.y < bt && Math.max(Math.min(a.x, b.x), l) < Math.min(Math.max(a.x, b.x), rt);
  // Not axis-aligned: check by sampling.
  return Array.from({ length: 17 }, (_, i) => lerp(a, b, i / 16)).some((p) => inside(p, r));
}

const polyLength = (pts: Pt[]) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);

function bounds(rects: Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const cubicAt = (p0: Pt, p1: Pt, p2: Pt, p3: Pt, t: number): Pt => {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
};

/** The direct curve between two ends that face each other. */
function direct(env: RouteEnv, a: RouteEnd, b: RouteEnd, useStable: boolean) {
  const [p, q] = useStable ? [a.stable, b.stable] : [a.p, b.p];
  const k = Math.max(dist(p, q) * 0.35, env.clearance);
  const c0 = add(p, a.n, k);
  const c1 = add(q, b.n, k);
  const samples = Array.from({ length: 49 }, (_, i) => cubicAt(p, c0, c1, q, i / 48));
  return { samples, c0, c1, p, q };
}

function directValid(env: RouteEnv, a: RouteEnd, b: RouteEnd) {
  const facing = (from: RouteEnd, to: RouteEnd) => (to.p.x - from.p.x) * from.n.x + (to.p.y - from.p.y) * from.n.y > env.clearance * 0.5;
  if (!facing(a, b) || !facing(b, a)) return false;
  const { samples } = direct(env, a, b, false);
  const blocked = env.boxes.map((r, i) => (i === a.box || i === b.box ? grow(r, -1) : grow(r, env.clearance - 1)));
  const labels = env.labels.map((r) => grow(r, 2));
  return samples.every((s) => !blocked.some((r) => inside(s, r)) && !labels.some((r) => inside(s, r)));
}

/** Corners of a square route that leaves each end straight out, then runs round the outside of everything. */
function ringCorners(env: RouteEnv, a: RouteEnd, b: RouteEnd, first: Dir, second: Dir, clockwise: boolean, lane: number, useStable: boolean) {
  const out = env.clearance + lane * env.laneGap;
  const all = bounds([...env.boxes, ...env.labels]);
  const ring = grow(all, out);
  const stub = (e: RouteEnd) => {
    const p = useStable ? e.stable : e.p;
    // An edge with the label beside it has to get past the label before it turns.
    const label = env.labels[e.box];
    const extra = !label || !label.h ? 0 : e.n.y > 0 && label.y >= p.y ? label.y + label.h - p.y : e.n.y < 0 && label.y + label.h <= p.y ? p.y - label.y : 0;
    return add(p, e.n, out + extra);
  };
  const land = (s: Pt, side: Dir): Pt => (side === "left" || side === "right" ? { x: side === "left" ? ring.x : ring.x + ring.w, y: s.y } : { x: s.x, y: side === "top" ? ring.y : ring.y + ring.h });
  const [W, H] = [ring.w, ring.h];
  const perimeter = 2 * (W + H);
  const pos = (pt: Pt, side: Dir) => ({ top: pt.x - ring.x, right: W + pt.y - ring.y, bottom: 2 * W + H - (pt.x - ring.x), left: perimeter - (pt.y - ring.y) })[side];
  const at = (t0: number): Pt => {
    const t = ((t0 % perimeter) + perimeter) % perimeter;
    if (t <= W) return { x: ring.x + t, y: ring.y };
    if (t <= W + H) return { x: ring.x + W, y: ring.y + t - W };
    if (t <= 2 * W + H) return { x: ring.x + W - (t - W - H), y: ring.y + H };
    return { x: ring.x, y: ring.y + H - (t - 2 * W - H) };
  };
  const sa = stub(a);
  const sb = stub(b);
  const u = land(sa, first);
  const v = land(sb, second);
  const from = pos(u, first);
  let to = pos(v, second);
  if (clockwise && to < from) to += perimeter;
  if (!clockwise && to > from) to -= perimeter;
  const corners = [0, W, W + H, 2 * W + H]
    .flatMap((c) => [c - perimeter, c, c + perimeter])
    .filter((c) => (clockwise ? c > from && c < to : c < from && c > to))
    .sort((x, y) => (clockwise ? x - y : y - x))
    .map(at);
  const pts = [useStable ? a.stable : a.p, sa, u, ...corners, v, sb, useStable ? b.stable : b.p];
  // Drop repeated points and points in the middle of a straight run.
  const dedup = pts.filter((p, i) => !i || dist(p, pts[i - 1]) > 1e-6);
  return dedup.filter((p, i, arr) => {
    if (!i || i === arr.length - 1) return true;
    const [s, n] = [arr[i - 1], arr[i + 1]];
    return !((Math.abs(s.x - p.x) < 1e-9 && Math.abs(p.x - n.x) < 1e-9) || (Math.abs(s.y - p.y) < 1e-9 && Math.abs(p.y - n.y) < 1e-9));
  });
}

function ringValid(env: RouteEnv, pts: Pt[]) {
  const blocked = [...env.boxes, ...env.labels].map((r) => grow(r, env.clearance - 1));
  const boxes = env.boxes.map((r) => grow(r, -1));
  return pts.every((p, i) => {
    if (!i) return true;
    const stub = i === 1 || i === pts.length - 1;
    return (stub ? boxes : blocked).every((r) => !crosses(pts[i - 1], p, r));
  });
}

const escapes = (n: Pt): Dir[] => {
  const perp = { x: -n.y, y: n.x };
  return [dirOf(n), dirOf(perp), dirOf({ x: -perp.x, y: -perp.y })];
};

export type Candidate = { family: string; cost: number; valid: boolean };

/** Every way to route between two ends. Costs come from the edge centres, so resizing a span never changes them. */
export function candidates(env: RouteEnv, a: RouteEnd, b: RouteEnd): Candidate[] {
  const list: Candidate[] = [{ family: "direct", cost: polyLength(direct(env, a, b, true).samples), valid: directValid(env, a, b) }];
  for (const first of escapes(a.n))
    for (const second of escapes(b.n))
      for (const cw of [true, false]) {
        const family = `ring:${first}:${second}:${cw ? "cw" : "ccw"}`;
        list.push({ family, cost: polyLength(ringCorners(env, a, b, first, second, cw, 0, true)), valid: ringValid(env, ringCorners(env, a, b, first, second, cw, 0, false)) });
      }
  return list;
}

/**
 * The family a route should use. A locked route (mid-drag) keeps its family while it stays valid.
 * Otherwise the current family is kept unless another is more than HYSTERESIS shorter.
 */
export function chooseFamily(list: Candidate[], current: string | undefined, locked: boolean, hysteresis = HYSTERESIS): string {
  const pool = list.some((c) => c.valid) ? list.filter((c) => c.valid) : list;
  const best = pool.reduce((m, c) => (c.cost < m.cost ? c : m));
  const cur = pool.find((c) => c.family === current);
  if (!cur) return best.family;
  if (locked) return cur.family;
  return best.cost < cur.cost * (1 - hysteresis) ? best.family : cur.family;
}

/** Path data and a dense polyline for a list of corners, rounded with `radius`. */
export function rounded(pts: Pt[], radius: number): { d: string; samples: Pt[] } {
  const P = (v: Pt) => `${+v.x.toFixed(3)} ${+v.y.toFixed(3)}`;
  let d = `M${P(pts[0])}`;
  const samples = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const r = Math.min(radius, dist(pts[i - 1], pts[i]) / 2, dist(pts[i], pts[i + 1]) / 2);
    if (r < 1e-6) {
      d += ` L${P(pts[i])}`;
      samples.push(pts[i]);
      continue;
    }
    const before = lerp(pts[i], pts[i - 1], r / dist(pts[i - 1], pts[i]));
    const after = lerp(pts[i], pts[i + 1], r / dist(pts[i + 1], pts[i]));
    d += ` L${P(before)} Q${P(pts[i])} ${P(after)}`;
    samples.push(before);
    for (let j = 1; j <= 10; j++) {
      const t = j / 10;
      const u = 1 - t;
      samples.push({ x: u * u * before.x + 2 * u * t * pts[i].x + t * t * after.x, y: u * u * before.y + 2 * u * t * pts[i].y + t * t * after.y });
    }
  }
  d += ` L${P(pts[pts.length - 1])}`;
  samples.push(pts[pts.length - 1]);
  return { d, samples };
}

/** Build the route for a chosen family from the real end points. */
export function build(env: RouteEnv, family: string, a: RouteEnd, b: RouteEnd, lane: number): Route {
  if (family === "direct") {
    const { samples, c0, c1, p, q } = direct(env, a, b, false);
    const P = (v: Pt) => `${+v.x.toFixed(3)} ${+v.y.toFixed(3)}`;
    return { family, samples, d: `M${P(p)} C${P(c0)} ${P(c1)} ${P(q)}` };
  }
  const [, first, second, cw] = family.split(":");
  const pts = ringCorners(env, a, b, first as Dir, second as Dir, cw === "cw", lane, false);
  return { family, ...rounded(pts, env.clearance + lane * env.laneGap) };
}

/** Polyline resampled to `n` points evenly spaced along its length. */
export function resample(pts: Pt[], n: number): Pt[] {
  const total = polyLength(pts);
  if (pts.length < 2 || total < 1e-9) return Array.from({ length: n }, () => pts[0]);
  const out: Pt[] = [];
  let seg = 1;
  let walked = 0;
  for (let i = 0; i < n; i++) {
    const want = (total * i) / (n - 1);
    while (seg < pts.length - 1 && walked + dist(pts[seg - 1], pts[seg]) < want) walked += dist(pts[seg - 1], pts[seg++]);
    const len = dist(pts[seg - 1], pts[seg]);
    out.push(len < 1e-12 ? pts[seg] : lerp(pts[seg - 1], pts[seg], Math.min(1, (want - walked) / len)));
  }
  return out;
}

export const polyPath = (pts: Pt[]) => pts.map((p, i) => `${i ? "L" : "M"}${+p.x.toFixed(3)} ${+p.y.toFixed(3)}`).join(" ");
