import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import appIcon from "../src-tauri/icons/32x32.png";
import "./index.css";
import Canvas from "./canvas/Canvas";
import Settings, { usePrefs } from "./Settings";
import { Config, Link, Monitor } from "./types/monitor";

function App() {
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [config, setConfig] = useState<Config>({ enabled: true, links: [] });
  const [wallpapers, setWallpapers] = useState<Record<string, string | null>>({});
  const [captures, setCaptures] = useState<Record<string, string | null>>({});
  const [permission, setPermission] = useState<boolean | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const prefs = usePrefs();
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

  function setEnabled(on: boolean) {
    setConfig({ ...config, enabled: on });
    invoke("set_enabled", { on });
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "," && (isMac ? e.metaKey : e.ctrlKey)) {
        e.preventDefault();
        setShowSettings((open) => !open);
      } else if (showSettings && e.key === "Escape" && !(e.target as Element).closest("input")) {
        setShowSettings(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className={`app-shell ${isWindows ? "windows" : isMac ? "macos" : ""}`}>
      <header className="app-header" data-tauri-drag-region onDoubleClick={(event) => {
        if (isWindows && !(event.target as Element).closest("button, label")) getCurrentWindow().toggleMaximize();
      }}>
        <div className="brand" data-tauri-drag-region><img src={appIcon} alt="" /><span className="wordmark">ned</span></div>
        <div className="header-actions">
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
      <Canvas monitors={monitors} links={config.links} enabled={config.enabled} hidden={showSettings}
        onSave={(links: Link[]) => save({ ...config, links })} captures={captures} wallpapers={wallpapers} />
    </div>
  );
}

export default App;
