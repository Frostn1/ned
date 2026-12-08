import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import appIcon from "../src-tauri/icons/128x128.png";
import "./settings.css";

export type Prefs = { hotkey: string; liveScreens: boolean; refreshSecs: number; inset: number; deadzone: number };
type SetupView = { key: string; name: string; displays: string[]; portals: number; current: boolean };
type SettingsView = { prefs: Prefs; defaultHotkey: string; hotkeyError: string | null; autostart: boolean; setups: SetupView[] };

export const DEFAULT_PREFS: Prefs = { hotkey: "", liveScreens: true, refreshSecs: 1, inset: 4, deadzone: 0 };

const WEBSITE = "https://ned-site.aui-svi.workers.dev";
const GITHUB = "https://github.com/Frostn1/ned";
const SECTIONS = ["General", "Portals", "Setups", "About"] as const;
type Section = (typeof SECTIONS)[number];
const isMac = navigator.userAgent.includes("Macintosh");

/** The saved prefs, kept current when Settings (or anything else) changes them. */
export function usePrefs(): Prefs {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  useEffect(() => {
    const load = () => invoke<SettingsView>("get_settings").then((s) => setPrefs(s.prefs));
    load();
    const stop = listen("settings-changed", load);
    return () => { stop.then((f) => f()); };
  }, []);
  return prefs;
}

/** "Ctrl+Alt+N" shown as keycaps, with Mac symbols on a Mac. */
function Keys({ value }: { value: string }) {
  const name = (k: string) =>
    isMac ? ({ Cmd: "⌘", Super: "⌘", Alt: "⌥", Ctrl: "⌃", Shift: "⇧" } as Record<string, string>)[k] ?? k : k === "Super" ? "Win" : k;
  return <span className="keys">{value.split("+").map((k) => <kbd key={k}>{name(k)}</kbd>)}</span>;
}

/** Turns a key press into a shortcut string the Rust side can register, or null for a bare modifier. */
function accelerator(e: KeyboardEvent): string | null {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
  const key = e.code.startsWith("Key") ? e.code.slice(3) : e.code.startsWith("Digit") ? e.code.slice(5) : e.code;
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && (isMac ? "Cmd" : "Super")].filter(Boolean);
  if (!mods.length && !/^F\d+$/.test(key)) return null;
  return [...mods, key].join("+");
}

function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className={`toggle-label ${disabled ? "disabled" : ""}`}>
      <input type="checkbox" className="toggle-input" checked={checked} disabled={disabled} aria-label={label}
        onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true"><span /></span>
    </label>
  );
}

function Stepper({ value, min, max, step, onChange, label }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void; label: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = (v: number) => {
    const next = Math.min(max, Math.max(min, Math.round(v)));
    setText(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <div className="stepper">
      <button aria-label={`Less ${label}`} disabled={value <= min} onClick={() => commit(value - step)}><svg viewBox="0 0 10 10"><path d="M2 5h6" /></svg></button>
      <input aria-label={label} inputMode="numeric" value={text}
        onChange={(e) => setText(e.target.value.replace(/[^0-9]/g, ""))}
        onBlur={() => commit(Number(text || 0))}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "ArrowUp") { e.preventDefault(); commit(value + step); }
          if (e.key === "ArrowDown") { e.preventDefault(); commit(value - step); }
        }} />
      <span className="unit">px</span>
      <button aria-label={`More ${label}`} disabled={value >= max} onClick={() => commit(value + step)}><svg viewBox="0 0 10 10"><path d="M2 5h6M5 2v6" /></svg></button>
    </div>
  );
}

function Row({ title, detail, children }: { title: string; detail?: string; children: React.ReactNode }) {
  return (
    <div className="settings-row">
      <div className="row-text"><span className="row-title">{title}</span>{detail && <span className="row-detail">{detail}</span>}</div>
      <div className="row-control">{children}</div>
    </div>
  );
}

function ShortcutField({ value, fallback, initialError, onSave }: { value: string; fallback: string; initialError: string | null; onSave: (v: string) => Promise<string | null> }) {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  useEffect(() => setError(initialError), [initialError]);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(false);
      const next = accelerator(e);
      if (!next) return;
      setRecording(false);
      onSave(next).then(setError);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, onSave]);
  return (
    <div className="shortcut">
      {error && <span className="field-error">{error}</span>}
      {value !== fallback && !recording && (
        <button className="text-button" onClick={() => onSave(fallback).then(setError)}>Reset</button>
      )}
      <button ref={button} className={`shortcut-field ${recording ? "recording" : ""}`} onClick={() => { setError(null); setRecording(!recording); }}
        onBlur={() => setRecording(false)}>
        {recording ? <span className="recording-text">Press keys</span> : <Keys value={value} />}
      </button>
    </div>
  );
}

function SetupRow({ setup }: { setup: SetupView }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(setup.name);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setName(setup.name), [setup.name]);
  const commit = () => {
    setEditing(false);
    if (name.trim() && name.trim() !== setup.name) invoke("rename_setup", { key: setup.key, name });
    else setName(setup.name);
  };
  return (
    <div className="setup-row">
      <div className="setup-text">
        {editing ? (
          <input className="setup-name-input" autoFocus value={name} maxLength={60} aria-label="Setup name"
            onChange={(e) => setName(e.target.value)} onBlur={commit}
            onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") { setName(setup.name); setEditing(false); } }} />
        ) : (
          <span className="setup-name">{setup.name}{setup.current && <span className="badge">Current</span>}</span>
        )}
        <span className="row-detail">{setup.displays.join(", ")}</span>
      </div>
      <span className="setup-count">{setup.portals === 1 ? "1 portal" : `${setup.portals} portals`}</span>
      <div className="setup-actions">
        {confirming ? (
          <>
            <button className="text-button" onClick={() => setConfirming(false)}>Keep</button>
            <button className="text-button danger" onClick={() => invoke("delete_setup", { key: setup.key })}>Delete {setup.portals === 1 ? "1 portal" : `${setup.portals} portals`}</button>
          </>
        ) : (
          <>
            <button className="text-button" onClick={() => setEditing(true)}>Rename</button>
            {!setup.current && <button className="text-button" onClick={() => setConfirming(true)}>Delete</button>}
          </>
        )}
      </div>
    </div>
  );
}

type Update = { state: "idle" } | { state: "checking" } | { state: "current" } | { state: "available"; version: string; url: string } | { state: "failed" };

function newer(a: string, b: string) {
  const parts = (v: string) => v.replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

export default function Settings({ initial = "General" }: { initial?: Section }) {
  const [section, setSection] = useState<Section>(initial);
  const [view, setView] = useState<SettingsView | null>(null);
  const [version, setVersion] = useState("");
  const [update, setUpdate] = useState<Update>({ state: "idle" });
  const [captureAllowed, setCaptureAllowed] = useState(true);

  useEffect(() => {
    const load = () => invoke<SettingsView>("get_settings").then(setView);
    load();
    getVersion().then(setVersion);
    invoke<boolean>("screen_capture_allowed").then(setCaptureAllowed);
    const stop = Promise.all([listen("settings-changed", load), listen("config-changed", load), listen("monitors-changed", load)]);
    return () => { stop.then((fs) => fs.forEach((f) => f())); };
  }, []);

  if (!view) return <div className="settings" />;
  const prefs = view.prefs;

  async function change(next: Partial<Prefs>): Promise<string | null> {
    const merged = { ...prefs, ...next };
    setView((v) => v && { ...v, prefs: merged });
    try {
      const saved = await invoke<Prefs>("set_prefs", { prefs: merged });
      setView((v) => v && { ...v, prefs: saved });
      return null;
    } catch (error) {
      setView((v) => v && { ...v, prefs });
      return String(error);
    }
  }

  async function setLive(on: boolean) {
    if (on && isMac && !(await invoke<boolean>("screen_capture_allowed"))) setCaptureAllowed(await invoke<boolean>("request_screen_capture"));
    change({ liveScreens: on });
  }

  async function checkUpdates() {
    setUpdate({ state: "checking" });
    try {
      const res = await fetch("https://api.github.com/repos/Frostn1/ned/releases/latest", { headers: { Accept: "application/vnd.github+json" } });
      if (!res.ok) throw new Error(String(res.status));
      const release = await res.json();
      const tag = String(release.tag_name ?? "");
      setUpdate(newer(tag, version) ? { state: "available", version: tag.replace(/^v/, ""), url: release.html_url } : { state: "current" });
    } catch {
      setUpdate({ state: "failed" });
    }
  }

  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Settings sections">
        {SECTIONS.map((s) => (
          <button key={s} className={section === s ? "active" : ""} aria-current={section === s ? "page" : undefined} onClick={() => setSection(s)}>
            <SectionIcon section={s} />{s}
          </button>
        ))}
      </nav>
      <section className="settings-pane">
        <h1>{section}</h1>
        {section === "General" && (
          <div className="settings-group">
            <Row title="Start at login" detail="Run ned in the tray when you sign in.">
              <Toggle label="Start at login" checked={view.autostart}
                onChange={(on) => { setView({ ...view, autostart: on }); invoke("set_autostart", { on }).catch(() => setView({ ...view, autostart: !on })); }} />
            </Row>
            <Row title="On/off shortcut" detail="Turns ned on or off from anywhere.">
              <ShortcutField value={prefs.hotkey} fallback={view.defaultHotkey} initialError={view.hotkeyError} onSave={(hotkey) => change({ hotkey })} />
            </Row>
            <Row title="Live screen content" detail={isMac && prefs.liveScreens && !captureAllowed
              ? "Needs Screen Recording access. Until then ned shows the wallpaper."
              : "Show what is on each display in the window."}>
              {isMac && prefs.liveScreens && !captureAllowed && (
                <button className="button row-button" onClick={() => invoke<boolean>("request_screen_capture").then(setCaptureAllowed)}>Allow</button>
              )}
              <Toggle label="Live screen content" checked={prefs.liveScreens} onChange={setLive} />
            </Row>
            <Row title="Refresh every" detail="How often the live screens update.">
              <div className={`segmented ${prefs.liveScreens ? "" : "disabled"}`} role="radiogroup" aria-label="Refresh interval">
                {[1, 2, 5].map((s) => (
                  <button key={s} role="radio" aria-checked={prefs.refreshSecs === s} disabled={!prefs.liveScreens}
                    className={prefs.refreshSecs === s ? "on" : ""} onClick={() => change({ refreshSecs: s })}>{s} s</button>
                ))}
              </div>
            </Row>
          </div>
        )}
        {section === "Portals" && (
          <div className="settings-group">
            <Row title="Crossing inset" detail="How far inside the other edge the cursor lands.">
              <Stepper label="crossing inset" value={prefs.inset} min={0} max={64} step={1} onChange={(inset) => change({ inset })} />
            </Row>
            <Row title="Corner deadzone" detail="Pixels next to each screen corner that never teleport.">
              <Stepper label="corner deadzone" value={prefs.deadzone} min={0} max={200} step={4} onChange={(deadzone) => change({ deadzone })} />
            </Row>
          </div>
        )}
        {section === "Setups" && (
          <div className="settings-group">
            {view.setups.length === 0 && <div className="settings-empty">No setups saved yet.</div>}
            {view.setups.map((s) => <SetupRow key={s.key} setup={s} />)}
          </div>
        )}
        {section === "About" && (
          <>
            <div className="about-head">
              <img src={appIcon} alt="" />
              <div><span className="about-name">ned</span><span className="row-detail">Version {version}</span></div>
            </div>
            <div className="settings-group">
              <Row title="Updates" detail={
                update.state === "checking" ? "Checking" :
                update.state === "current" ? "ned is up to date." :
                update.state === "available" ? `Version ${update.version} is out.` :
                update.state === "failed" ? "Could not reach GitHub." : undefined}>
                {update.state === "available"
                  ? <button className="button" onClick={() => invoke("open_url", { url: update.url })}>Download</button>
                  : <button className="button" disabled={update.state === "checking"} onClick={checkUpdates}>Check for updates</button>}
              </Row>
              <Row title="Website"><button className="button" onClick={() => invoke("open_url", { url: WEBSITE })}>Open</button></Row>
              <Row title="GitHub"><button className="button" onClick={() => invoke("open_url", { url: GITHUB })}>Open</button></Row>
              <Row title="License" detail="GPL-3.0"><button className="button" onClick={() => invoke("open_url", { url: `${GITHUB}/blob/main/LICENSE` })}>View</button></Row>
              <Row title="Logs"><button className="button" onClick={() => invoke("open_logs")}>Open log folder</button></Row>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function SectionIcon({ section }: { section: Section }) {
  const paths: Record<Section, React.ReactNode> = {
    General: <><circle cx="8" cy="8" r="2.2" /><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" /></>,
    Portals: <><rect x="1.5" y="7" width="5.5" height="4.5" rx="1" /><rect x="9" y="7" width="5.5" height="4.5" rx="1" /><path d="M4.2 7V5.5a3.8 3 0 0 1 7.6 0V7" /></>,
    Setups: <><rect x="1.5" y="3" width="13" height="8.5" rx="1.2" /><path d="M5.5 14h5M8 11.5V14" /></>,
    About: <><circle cx="8" cy="8" r="6.2" /><path d="M8 7.2v4M8 4.8v.1" /></>,
  };
  return <svg className="section-icon" viewBox="0 0 16 16" aria-hidden="true">{paths[section]}</svg>;
}
