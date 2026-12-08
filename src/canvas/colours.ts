import type { Link } from "../types/monitor";
import { edgeKey } from "./geometry";

export const PORTAL_COLOURS = ["#38bdf8", "#f2c063", "#5fd0a0", "#e58bb8", "#a99cf0", "#9cc96b"];

/** Which two edges a portal joins, with a count for repeats, so it names the same portal across edits. */
export function linkKeys(links: Link[]): string[] {
  const seen = new Map<string, number>();
  return links.map((l) => {
    const pair = [edgeKey(l.a), edgeKey(l.b)].sort().join("|");
    const n = seen.get(pair) ?? 0;
    seen.set(pair, n + 1);
    return `${pair}#${n}`;
  });
}

function hashed(key: string) {
  let h = 0;
  for (const c of key.replace(/#\d+$/, "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % PORTAL_COLOURS.length;
}

/**
 * A portal keeps the colour it was made with (`picked`, by key), falling back to one from its edges,
 * so deleting or moving another portal never recolours it. Clashes take the next free colour.
 */
export function colourIndices(links: Link[], picked: Record<string, number>): number[] {
  const used = new Set<number>();
  return linkKeys(links).map((key) => {
    let k = picked[key] ?? hashed(key);
    for (let n = 0; n < PORTAL_COLOURS.length && used.has(k); n++) k = (k + 1) % PORTAL_COLOURS.length;
    used.add(k);
    return k;
  });
}

/** The colour a new portal will get. */
export function nextColour(used: number[]) {
  const free = PORTAL_COLOURS.findIndex((_, i) => !used.includes(i));
  return free >= 0 ? free : used.length % PORTAL_COLOURS.length;
}
