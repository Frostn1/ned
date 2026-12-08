import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import appIcon from "../src-tauri/icons/32x32.png";
import "./index.css";
import Canvas from "./canvas/Canvas";
import { Config, Link, Monitor } from "./types/monitor";

function App() {
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [config, setConfig] = useState<Config>({ enabled: true, links: [] });
  const [wallpapers, setWallpapers] = useState<Record<string, string | null>>({});
  const [captures, setCaptures] = useState<Record<string, string | null>>({});
  const [screenCaptureAllowed, setScreenCaptureAllowed] = useState(true);
  const [permission, setPermission] = useState<boolean | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [maximized, setMaximized] = useState(false);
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
    invoke<boolean>("get_autostart").then(setAutostart);
    invoke<boolean>("permission").then(setPermission);
    invoke<boolean>("screen_capture_allowed").then(setScreenCaptureAllowed);
    const unlisten = Promise.all([listen("monitors-changed", reload), listen("config-changed", reload)]);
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
        if (!stopped && document.visibilityState === "visible") timer = window.setTimeout(tick, 1000);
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
  }, [monitors]);

  function save(next: Config) {
    setConfig(next);
    invoke("save", { config: next });
  }

  return (
    <div className={`app-shell ${isWindows ? "windows" : isMac ? "macos" : ""}`}>
      <header className="app-header" data-tauri-drag-region onDoubleClick={(event) => {
        if (isWindows && !(event.target as Element).closest("button, label")) getCurrentWindow().toggleMaximize();
      }}>
        <div className="brand" data-tauri-drag-region><img src={appIcon} alt="" /><span className="wordmark">ned</span></div>
        <div className="header-actions">
          <span className="status-line">{config.links.length === 0 ? "No portals" : `${config.links.length} portal${config.links.length === 1 ? "" : "s"}`} · {monitors.length} display{monitors.length === 1 ? "" : "s"}</span>
          <label className="toggle-label">
            <input type="checkbox" className="toggle-input" checked={autostart}
              onChange={(e) => { const on = e.target.checked; setAutostart(on); invoke("set_autostart", { on }); }} />
            <span className="toggle-track" aria-hidden="true"><span /></span>
            <span>Start at login</span>
          </label>
          {isMac && !screenCaptureAllowed && (
            <button className="text-button" onClick={() => invoke<boolean>("request_screen_capture").then(setScreenCaptureAllowed)}>
              Show screen content
            </button>
          )}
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

      <Canvas monitors={monitors} links={config.links} onSave={(links: Link[]) => save({ ...config, links })} captures={captures} wallpapers={wallpapers} />
    </div>
  );
}

export default App;
