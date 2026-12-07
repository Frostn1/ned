import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import "./index.css";
import { Config, Edge, Monitor, Side } from "./types/monitor";

const SIDES: Side[] = ["left", "right", "top", "bottom"];
const LINK_COLORS = ["#38bdf8", "#34d399", "#f472b6", "#a78bfa", "#fbbf24", "#f87171"];

const sameEdge = (a: Edge, b: Edge) => a.monitor === b.monitor && a.side === b.side;
const displayName = (name: string) => name.replace(/^\\\\\.\\DISPLAY/, "Display ");
const describe = (e: Edge) => `${displayName(e.monitor)} ${e.side}`;

function App() {
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [config, setConfig] = useState<Config>({ enabled: true, links: [] });
  const [pending, setPending] = useState<Edge | null>(null);

  useEffect(() => {
    invoke<{ monitors: Monitor[]; config: Config }>("load").then((s) => {
      setMonitors(s.monitors);
      setConfig(s.config);
    });
    const cancel = (e: KeyboardEvent) => e.key === "Escape" && setPending(null);
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, []);

  function save(next: Config) {
    setConfig(next);
    invoke("save", { config: next });
  }

  function clickEdge(edge: Edge) {
    if (!pending) return setPending(edge);
    setPending(null);
    if (sameEdge(pending, edge)) return;
    // An edge leads to one place only, so a new link replaces any link already using either edge.
    const links = config.links.filter(
      (l) => ![l.a, l.b].some((e) => sameEdge(e, pending) || sameEdge(e, edge)),
    );
    save({ ...config, links: [...links, { a: pending, b: edge }] });
  }

  const linkColor = (edge: Edge) => {
    const i = config.links.findIndex((l) => sameEdge(l.a, edge) || sameEdge(l.b, edge));
    return i < 0 ? null : LINK_COLORS[i % LINK_COLORS.length];
  };

  const minX = Math.min(...monitors.map((m) => m.border.left));
  const minY = Math.min(...monitors.map((m) => m.border.top));
  const maxX = Math.max(...monitors.map((m) => m.border.right));
  const maxY = Math.max(...monitors.map((m) => m.border.bottom));
  const pad = (maxX - minX) * 0.03;

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-200 p-6 font-sans select-none">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold tracking-tight">ned</h1>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input
            type="checkbox"
            className="accent-sky-400 w-4 h-4"
            checked={config.enabled}
            onChange={(e) => save({ ...config, enabled: e.target.checked })}
          />
          Teleport {config.enabled ? "on" : "off"}
        </label>
      </div>

      <p className="text-sm text-zinc-400 mb-3 h-5">
        {pending
          ? `Now click where ${describe(pending)} should lead. Esc cancels.`
          : "Click a monitor edge, then the edge the cursor should come out of."}
      </p>

      {monitors.length > 0 && (
        <svg
          className="w-full h-80 bg-zinc-900 rounded-md"
          viewBox={`${minX - pad} ${minY - pad} ${maxX - minX + 2 * pad} ${maxY - minY + 2 * pad}`}
        >
          {monitors.map((m) => {
            const { left, top, right, bottom } = m.border;
            const gap = Math.min(m.width, m.height) * 0.04;
            const lines: Record<Side, [number, number, number, number]> = {
              left: [left + gap, top + 2 * gap, left + gap, bottom - 2 * gap],
              right: [right - gap, top + 2 * gap, right - gap, bottom - 2 * gap],
              top: [left + 2 * gap, top + gap, right - 2 * gap, top + gap],
              bottom: [left + 2 * gap, bottom - gap, right - 2 * gap, bottom - gap],
            };
            return (
              <g key={m.name}>
                <rect
                  x={left + gap / 2}
                  y={top + gap / 2}
                  width={m.width - gap}
                  height={m.height - gap}
                  rx={gap}
                  fill="#27272a"
                />
                <text
                  x={(left + right) / 2}
                  y={(top + bottom) / 2}
                  textAnchor="middle"
                  fill="#d4d4d8"
                  fontSize={m.height * 0.08}
                >
                  {displayName(m.name)}
                </text>
                <text
                  x={(left + right) / 2}
                  y={(top + bottom) / 2 + m.height * 0.1}
                  textAnchor="middle"
                  fill="#71717a"
                  fontSize={m.height * 0.06}
                >
                  {m.width} × {m.height}
                </text>
                {SIDES.map((side) => {
                  const edge = { monitor: m.name, side };
                  const [x1, y1, x2, y2] = lines[side];
                  const color =
                    pending && sameEdge(pending, edge) ? "#fafafa" : (linkColor(edge) ?? "#52525b");
                  return (
                    <g key={side} className="cursor-pointer group" onClick={() => clickEdge(edge)}>
                      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={18} vectorEffect="non-scaling-stroke" />
                      <line
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        stroke={color}
                        strokeWidth={5}
                        strokeLinecap="round"
                        vectorEffect="non-scaling-stroke"
                        className="group-hover:opacity-70"
                      />
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      )}

      <h2 className="text-sm font-medium text-zinc-400 mt-5 mb-2">Links</h2>
      {config.links.length === 0 && <p className="text-sm text-zinc-500">No links yet.</p>}
      <ul className="space-y-1">
        {config.links.map((l, i) => (
          <li key={i} className="flex items-center gap-3 text-sm bg-zinc-900 rounded-md px-3 py-2">
            <span className="w-3 h-3 rounded-full" style={{ background: LINK_COLORS[i % LINK_COLORS.length] }} />
            <span className="flex-1">
              {describe(l.a)} ↔ {describe(l.b)}
            </span>
            <button
              className="text-zinc-400 hover:text-zinc-100"
              onClick={() => save({ ...config, links: config.links.filter((_, j) => j !== i) })}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default App;
