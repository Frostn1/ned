import { type Pt, type Rect, clamp } from "./geometry";

/** Where the canvas looks: the canvas point at the middle of the view and the zoom, 1 being the fitted scale. */
export type Camera = { cx: number; cy: number; zoom: number };
export type Size = { w: number; h: number };

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;

/** Screen pixels per canvas unit at 100%: the displays fill the view with room for curves and labels. */
export function baseScale(displays: Rect, size: Size) {
  if (displays.w <= 0 || displays.h <= 0 || size.w <= 0 || size.h <= 0) return 1;
  return Math.min(size.w / (displays.w * 1.25), size.h / (displays.h * 1.45));
}

export const scaleOf = (cam: Camera, base: number) => base * cam.zoom;

export function viewBox(cam: Camera, base: number, size: Size): Rect {
  const k = scaleOf(cam, base);
  const w = size.w / k;
  const h = size.h / k;
  return { x: cam.cx - w / 2, y: cam.cy - h / 2, w, h };
}

export function toCanvas(cam: Camera, base: number, size: Size, screen: Pt): Pt {
  const vb = viewBox(cam, base, size);
  const k = scaleOf(cam, base);
  return { x: vb.x + screen.x / k, y: vb.y + screen.y / k };
}

/** Zoom by `factor`, keeping the canvas point under `screen` where it is. */
export function zoomAround(cam: Camera, base: number, size: Size, screen: Pt, factor: number): Camera {
  const zoom = clamp(cam.zoom * factor, MIN_ZOOM, MAX_ZOOM);
  const anchor = toCanvas(cam, base, size, screen);
  const k = base * zoom;
  return { zoom, cx: anchor.x - (screen.x - size.w / 2) / k, cy: anchor.y - (screen.y - size.h / 2) / k };
}

/** Move the view by a drag of `dx`, `dy` screen pixels. */
export function panBy(cam: Camera, base: number, dx: number, dy: number): Camera {
  const k = scaleOf(cam, base);
  return { ...cam, cx: cam.cx - dx / k, cy: cam.cy - dy / k };
}

/** Camera that shows all of `content` with a margin of `pad` screen pixels. */
export function fit(content: Rect, base: number, size: Size, pad = 32): Camera {
  const k = Math.min((size.w - 2 * pad) / Math.max(content.w, 1e-6), (size.h - 2 * pad) / Math.max(content.h, 1e-6));
  return { cx: content.x + content.w / 2, cy: content.y + content.h / 2, zoom: clamp(k / base, MIN_ZOOM, MAX_ZOOM) };
}

/**
 * A two-finger trackpad scroll pans; a mouse wheel and a pinch (which arrives with ctrlKey) zoom.
 * Mouse wheels step in whole lines or in large round pixel amounts with no sideways part.
 */
export function wheelPans(e: { deltaX: number; deltaY: number; deltaMode: number; ctrlKey: boolean }) {
  if (e.ctrlKey) return false;
  if (e.deltaMode !== 0) return false;
  if (e.deltaX !== 0) return true;
  return !Number.isInteger(e.deltaY) || Math.abs(e.deltaY) < 40;
}

/** Zoom factor for a wheel or pinch event. */
export const wheelZoom = (deltaY: number, deltaMode: number) => Math.exp(-(deltaMode === 1 ? deltaY * 33 : deltaY) * 0.0015);
