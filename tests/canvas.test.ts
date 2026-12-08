import { describe, expect, test } from "bun:test";
import type { Link } from "../src/types/monitor";
import { colourIndices, nextColour } from "../src/canvas/colours";
import { type EdgeLines, cutsPath, fitSpan, placeEnd, segmentHit, separate, slideBoth, snapEdge } from "../src/canvas/geometry";
import { emptyHistory, record, redo, undo } from "../src/canvas/history";
import { type Candidate, type RouteEnv, build, candidates, chooseFamily, rounded } from "../src/canvas/routing";
import { MAX_ZOOM, MIN_ZOOM, toCanvas, wheelPans, zoomAround } from "../src/canvas/view";

const edge = (monitor: string, side: "left" | "right" | "top" | "bottom", start = 0, end = 1) => ({ monitor, side, start, end });

describe("edge snapping", () => {
  const lines: EdgeLines = [
    { ref: { monitor: "A", side: "right" }, line: [{ x: 100, y: 0 }, { x: 100, y: 100 }] },
    { ref: { monitor: "B", side: "left" }, line: [{ x: 120, y: 0 }, { x: 120, y: 100 }] },
    { ref: { monitor: "A", side: "bottom" }, line: [{ x: 0, y: 100 }, { x: 100, y: 100 }] },
  ];

  test("picks the nearest edge and the fraction along it", () => {
    expect(snapEdge({ x: 104, y: 25 }, lines, 16)).toEqual({ monitor: "A", side: "right", f: 0.25 });
    expect(snapEdge({ x: 117, y: 50 }, lines, 16)).toEqual({ monitor: "B", side: "left", f: 0.5 });
  });

  test("nothing within the radius snaps to nothing", () => {
    expect(snapEdge({ x: 50, y: 50 }, lines, 16)).toBeNull();
  });

  test("clamps past the ends of an edge", () => {
    expect(snapEdge({ x: 101, y: -10 }, lines, 16)?.f).toBe(0);
  });

  test("skips edges the filter refuses", () => {
    expect(snapEdge({ x: 104, y: 25 }, lines, 30, (e) => e.monitor !== "A")).toEqual({ monitor: "B", side: "left", f: 0.25 });
  });
});

describe("fraction clamping", () => {
  test("keeps the length and centres on the cursor", () => {
    const s = fitSpan(0.5, 0.2, [0, 1])!;
    expect(s[0]).toBeCloseTo(0.4);
    expect(s[1]).toBeCloseTo(0.6);
  });

  test("pushes back inside the edge at either end", () => {
    expect(fitSpan(0.02, 0.3, [0, 1])).toEqual([0, 0.3]);
    const s = fitSpan(0.99, 0.3, [0, 1])!;
    expect(s[0]).toBeCloseTo(0.7);
    expect(s[1]).toBeCloseTo(1);
  });

  test("refuses a gap that's too small", () => {
    expect(fitSpan(0.5, 0.5, [0.3, 0.6])).toBeNull();
  });

  const links: Link[] = [
    { a: edge("A", "right", 0.2, 0.6), b: edge("B", "left") },
    { a: edge("C", "top", 0, 0.5), b: edge("D", "bottom") },
  ];

  test("an end dropped on another edge keeps its length as a fraction of that edge", () => {
    const placed = placeEnd(links, 0, "a", { monitor: "D", side: "top", f: 0.95 })!;
    expect(placed.monitor).toBe("D");
    expect(placed.end - placed.start).toBeCloseTo(0.4);
    expect(placed.end).toBeCloseTo(1);
  });

  test("an end is clamped into the free part beside another portal", () => {
    const placed = placeEnd(links, 0, "a", { monitor: "C", side: "top", f: 0.55 })!;
    expect(placed.start).toBeCloseTo(0.5);
    expect(placed.end).toBeCloseTo(0.9);
  });

  test("dropping onto another portal is refused", () => {
    expect(placeEnd(links, 0, "a", { monitor: "C", side: "top", f: 0.3 })).toBeNull();
  });

  test("dropping where it doesn't fit is refused", () => {
    const tight: Link[] = [...links, { a: edge("C", "top", 0.8, 1), b: edge("E", "left") }];
    expect(placeEnd(tight, 0, "a", { monitor: "C", side: "top", f: 0.65 })).toBeNull();
  });

  test("an end can't join its own portal's other edge", () => {
    expect(placeEnd(links, 0, "a", { monitor: "B", side: "left", f: 0.5 })).toBeNull();
  });

  test("an end can slide along its own edge", () => {
    const placed = placeEnd(links, 0, "a", { monitor: "A", side: "right", f: 0.7 })!;
    expect(placed.start).toBeCloseTo(0.5);
    expect(placed.end).toBeCloseTo(0.9);
  });

  test("sliding the curve moves both ends by the same amount, stopped by the first end to hit a neighbour", () => {
    const ls: Link[] = [
      { a: edge("A", "right", 0.2, 0.4), b: edge("B", "left", 0.5, 0.7) },
      { a: edge("A", "right", 0.5, 0.6), b: edge("C", "left") },
    ];
    const [l] = slideBoth(ls, 0, 0.3);
    expect(l.a.start).toBeCloseTo(0.3);
    expect(l.a.end).toBeCloseTo(0.5);
    expect(l.b.start).toBeCloseTo(0.6);
    expect(l.b.end).toBeCloseTo(0.8);
  });
});

describe("knife", () => {
  test("segments that cross hit, ones that miss don't", () => {
    expect(segmentHit({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toEqual({ x: 5, y: 5 });
    expect(segmentHit({ x: 0, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBeNull();
    expect(segmentHit({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }, { x: 10, y: 1 })).toBeNull();
  });

  // A square route turning at (100, 0) with a 20 unit rounded corner.
  const { samples } = rounded([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 20);

  test("cuts across straight parts", () => {
    expect(cutsPath({ x: 50, y: -10 }, { x: 50, y: 10 }, samples)).toBe(true);
    expect(cutsPath({ x: 90, y: 60 }, { x: 110, y: 60 }, samples)).toBe(true);
  });

  test("a cut through the rounded corner hits", () => {
    expect(cutsPath({ x: 90, y: 10 }, { x: 99, y: 1 }, samples)).toBe(true);
  });

  test("a cut across the square corner the curve rounds off misses", () => {
    expect(cutsPath({ x: 97, y: -3 }, { x: 103, y: 3 }, samples)).toBe(false);
  });

  test("a cut that stops short misses", () => {
    expect(cutsPath({ x: 50, y: -10 }, { x: 50, y: -1 }, samples)).toBe(false);
  });
});

describe("route families", () => {
  const env: RouteEnv = {
    boxes: [{ x: 0, y: 0, w: 400, h: 225 }, { x: 420, y: 0, w: 400, h: 225 }],
    labels: [{ x: 0, y: 232, w: 120, h: 14 }, { x: 420, y: 232, w: 120, h: 14 }],
    clearance: 10,
    laneGap: 5,
  };
  const facing = { a: { p: { x: 400, y: 100 }, n: { x: 1, y: 0 }, stable: { x: 400, y: 112 }, box: 0 }, b: { p: { x: 420, y: 100 }, n: { x: -1, y: 0 }, stable: { x: 420, y: 112 }, box: 1 } };
  const wrap = { a: { p: { x: 820, y: 100 }, n: { x: 1, y: 0 }, stable: { x: 820, y: 112 }, box: 1 }, b: { p: { x: 0, y: 100 }, n: { x: -1, y: 0 }, stable: { x: 0, y: 112 }, box: 0 } };

  test("facing edges link directly", () => {
    expect(chooseFamily(candidates(env, facing.a, facing.b), undefined, false)).toBe("direct");
  });

  test("edges facing away go round, never through a display or label", () => {
    const family = chooseFamily(candidates(env, wrap.a, wrap.b), undefined, false);
    expect(family).not.toBe("direct");
    const route = build(env, family, wrap.a, wrap.b, 0);
    const inside = (p: { x: number; y: number }, r: { x: number; y: number; w: number; h: number }) => p.x > r.x + 1 && p.x < r.x + r.w - 1 && p.y > r.y + 1 && p.y < r.y + r.h - 1;
    expect(route.samples.some((p) => [...env.boxes, ...env.labels].some((r) => inside(p, r)))).toBe(false);
  });

  const list = (costs: Record<string, number>): Candidate[] => Object.entries(costs).map(([family, cost]) => ({ family, cost, valid: true }));

  test("keeps the current family unless another is more than 15% shorter", () => {
    expect(chooseFamily(list({ x: 100, y: 90 }), "x", false)).toBe("x");
    expect(chooseFamily(list({ x: 100, y: 86 }), "x", false)).toBe("x");
    expect(chooseFamily(list({ x: 100, y: 70 }), "x", false)).toBe("y");
  });

  test("doesn't flip back and forth as costs wobble round each other", () => {
    let current = "x";
    const seen = [current];
    for (let i = 0; i < 40; i++) {
      const wobble = Math.sin(i) * 8;
      current = chooseFamily(list({ x: 100 + wobble, y: 100 - wobble }), current, false);
      seen.push(current);
    }
    expect(new Set(seen).size).toBe(1);
  });

  test("a locked route keeps its family however much shorter another gets", () => {
    expect(chooseFamily(list({ x: 100, y: 10 }), "x", true)).toBe("x");
  });

  test("a locked route that turns invalid moves to the best valid one", () => {
    const l = [{ family: "x", cost: 50, valid: false }, { family: "y", cost: 100, valid: true }, { family: "z", cost: 80, valid: true }];
    expect(chooseFamily(l, "x", true)).toBe("z");
  });

  test("sliding a display past the switch point and back doesn't change family until well past it", () => {
    let current: string | undefined;
    const families: string[] = [];
    for (const dy of [0, 20, 40, 60, 80, 100, 80, 60, 40, 20, 0]) {
      const e2: RouteEnv = { ...env, boxes: [env.boxes[0], { ...env.boxes[1], y: dy }], labels: [env.labels[0], { ...env.labels[1], y: 232 + dy }] };
      const a = { ...wrap.a, p: { x: 820, y: 100 + dy }, stable: { x: 820, y: 112 + dy } };
      current = chooseFamily(candidates(e2, a, wrap.b), current, false);
      families.push(current);
    }
    const switches = families.filter((f, i) => i && f !== families[i - 1]).length;
    expect(switches).toBeLessThanOrEqual(2);
  });
});

describe("undo", () => {
  test("undo and redo walk the snapshots", () => {
    let h = emptyHistory<number>();
    h = record(h, 1);
    h = record(h, 2);
    const u = undo(h, 3)!;
    expect(u.value).toBe(2);
    const u2 = undo(u.history, 2)!;
    expect(u2.value).toBe(1);
    expect(undo(u2.history, 1)).toBeNull();
    const r = redo(u2.history, 1)!;
    expect(r.value).toBe(2);
    expect(redo(r.history, 2)!.value).toBe(3);
  });

  test("a new edit clears redo", () => {
    let h = record(emptyHistory<number>(), 1);
    h = undo(h, 2)!.history;
    h = record(h, 1);
    expect(redo(h, 5)).toBeNull();
  });
});

describe("view", () => {
  const size = { w: 800, h: 600 };
  test("zooming keeps the point under the cursor still", () => {
    const cam = { cx: 100, cy: 50, zoom: 1 };
    const s = { x: 200, y: 150 };
    const before = toCanvas(cam, 0.5, size, s);
    const after = toCanvas(zoomAround(cam, 0.5, size, s, 1.7), 0.5, size, s);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  test("zoom stays within 25% and 400%", () => {
    const cam = { cx: 0, cy: 0, zoom: 1 };
    expect(zoomAround(cam, 1, size, { x: 0, y: 0 }, 100).zoom).toBe(MAX_ZOOM);
    expect(zoomAround(cam, 1, size, { x: 0, y: 0 }, 0.001).zoom).toBe(MIN_ZOOM);
  });

  test("trackpad scrolls pan, wheels and pinches zoom", () => {
    expect(wheelPans({ deltaX: 3, deltaY: 2, deltaMode: 0, ctrlKey: false })).toBe(true);
    expect(wheelPans({ deltaX: 0, deltaY: 4.5, deltaMode: 0, ctrlKey: false })).toBe(true);
    expect(wheelPans({ deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false })).toBe(false);
    expect(wheelPans({ deltaX: 0, deltaY: 3, deltaMode: 1, ctrlKey: false })).toBe(false);
    expect(wheelPans({ deltaX: 0, deltaY: 2.5, deltaMode: 0, ctrlKey: true })).toBe(false);
  });
});

describe("colours", () => {
  test("deleting a portal doesn't recolour the others", () => {
    const ls: Link[] = [
      { a: edge("A", "right"), b: edge("B", "left") },
      { a: edge("A", "top"), b: edge("B", "top") },
      { a: edge("A", "bottom"), b: edge("B", "bottom") },
    ];
    const picked = { "A:right|B:left#0": 0, "A:top|B:top#0": 1, "A:bottom|B:bottom#0": 2 };
    expect(colourIndices(ls, picked)).toEqual([0, 1, 2]);
    expect(colourIndices([ls[0], ls[2]], picked)).toEqual([0, 2]);
    expect(nextColour([0, 2])).toBe(1);
  });
});

describe("moving displays", () => {
  const other = { x: 100, y: 0, w: 100, h: 100 };
  test("a display dragged onto another is pushed the short way off it", () => {
    expect(separate({ x: 10, y: 20, w: 100, h: 100 }, [other])).toEqual({ x: -10, y: 0 });
    expect(separate({ x: 120, y: 85, w: 100, h: 100 }, [other])).toEqual({ x: 0, y: 15 });
  });
  test("touching is allowed", () => {
    expect(separate({ x: 0, y: 0, w: 100, h: 100 }, [other])).toEqual({ x: 0, y: 0 });
  });
});
