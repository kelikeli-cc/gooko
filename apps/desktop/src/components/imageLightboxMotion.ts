// Geometry and motion for the image Lightbox: pan limits, zooming around a point, the fly-in from the thumbnail.

export interface Point {
  readonly x: number;
  readonly y: number;
}
interface Size {
  readonly w: number;
  readonly h: number;
}
interface Limits {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export const ZERO: Point = { x: 0, y: 0 };
export const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";
export const EASE_IN_OUT = "cubic-bezier(0.4, 0, 0.2, 1)";

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * One axis: a side larger than the viewport may move until its edge reaches the viewport's edge; a smaller one may move
 * while it stays whole on screen. The two meet when the side equals the viewport, so zooming never jumps.
 */
function axis(size: number, center: number, viewport: number): [number, number] {
  const a = size / 2 - center;
  const b = viewport - size / 2 - center;
  return [Math.min(a, b), Math.max(a, b)];
}

/** How far the image (`box` at scale 1, untransformed `center`) may be moved at `scale` */
export function panLimits(box: Size, scale: number, center: Point, viewport: Size): Limits {
  const [minX, maxX] = axis(box.w * scale, center.x, viewport.w);
  const [minY, maxY] = axis(box.h * scale, center.y, viewport.h);
  return { minX, maxX, minY, maxY };
}

/** Keeps `v` in [min, max]; with `give` > 0 it can go past the edge, by `give` of the overshoot (a drag's rubber band) */
const limit = (v: number, min: number, max: number, give: number) => (v > max ? max + (v - max) * give : v < min ? min + (v - min) * give : v);

export const clampOffset = (o: Point, l: Limits, give = 0): Point => ({
  x: limit(o.x, l.minX, l.maxX, give),
  y: limit(o.y, l.minY, l.maxY, give),
});

/** The offset that keeps the image point under `point` in place when the scale goes from `from` to `to` */
export function offsetForZoom(from: number, to: number, offset: Point, point: Point, center: Point): Point {
  const k = to / from;
  return {
    x: point.x - center.x - (point.x - center.x - offset.x) * k,
    y: point.y - center.y - (point.y - center.y - offset.y) * k,
  };
}

/** Where double-click or the zoom label goes from fit: actual pixels, unless that is barely larger than fit */
export const actualScale = (fit: number) => (fit > 0 && fit < 0.67 ? 1 / fit : 2);

/** How wide a tall picture opens, in CSS pixels: a comfortable column, never past its own pixels or the window. */
const READING_WIDTH = 760;

/** The scale at which a picture `fittedWidth` wide when fitted (`naturalWidth` in its own pixels) opens as a column to scroll. */
export const readingScale = (naturalWidth: number, fittedWidth: number, viewportWidth: number) =>
  fittedWidth > 0 ? Math.max(1, Math.min(naturalWidth, READING_WIDTH, viewportWidth - 56) / fittedWidth) : 1;

/** The zoom label: null while fitted to the window (shown as "Fit"), else the size against the image's own pixels */
export const zoomLabel = (scale: number, fit: number) => (scale === 1 && fit < 0.995 ? null : `${Math.round(scale * fit * 100)}%`);

/**
 * The frames for flying between `origin` (the thumbnail in the conversation) and the image's place in the Lightbox.
 * Falls back to a soft fade and scale when the thumbnail is off screen or cropped to another shape.
 */
export function flight(frame: HTMLElement, origin: HTMLElement | null | undefined): { frames: Keyframe[]; flies: boolean } {
  const to = frame.getBoundingClientRect();
  const from = origin?.isConnected ? origin.getBoundingClientRect() : null;
  const onScreen = from && origin && from.width > 0 && from.height > 0 && shownShare(origin, from) > 0.9;
  if (from && onScreen && to.width > 0 && to.height > 0) {
    const shape = from.width / from.height / (to.width / to.height);
    if (shape > 0.85 && shape < 1.18) {
      const dx = from.left + from.width / 2 - (to.left + to.width / 2);
      const dy = from.top + from.height / 2 - (to.top + to.height / 2);
      return {
        frames: [
          { transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width})`, opacity: 1 },
          { transform: "none", opacity: 1 },
        ],
        flies: true,
      };
    }
  }
  return {
    frames: [
      { transform: "scale(0.96)", opacity: 0 },
      { transform: "none", opacity: 1 },
    ],
    flies: false,
  };
}

/** How much of `el` is on screen: its box cut by the window and every clipping (scrolling) ancestor */
function shownShare(el: HTMLElement, box: DOMRect): number {
  let left = Math.max(box.left, 0);
  let top = Math.max(box.top, 0);
  let right = Math.min(box.right, window.innerWidth);
  let bottom = Math.min(box.bottom, window.innerHeight);
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const style = getComputedStyle(p);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const r = p.getBoundingClientRect();
    left = Math.max(left, r.left);
    top = Math.max(top, r.top);
    right = Math.min(right, r.right);
    bottom = Math.min(bottom, r.bottom);
  }
  return (Math.max(0, right - left) * Math.max(0, bottom - top)) / (box.width * box.height);
}

/** The filmstrip's edge fade: an edge fades only while there are more thumbnails past it */
export function stripMask(el: HTMLElement): string {
  const start = el.scrollLeft > 1;
  const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  if (!start && !end) return "none";
  return `linear-gradient(to right, ${start ? "transparent" : "#000"}, #000 28px, #000 calc(100% - 28px), ${end ? "transparent" : "#000"})`;
}
