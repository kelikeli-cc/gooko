// Scrolls a box to its bottom, or to a row a jump lands on, and keeps chasing the target while things move: a message the
// owner just sent lands, a reply starts, an older page arrives above. A native smooth scroll aims where the target was
// when it started.

/** Further than this many viewports from the bottom, skip to one viewport away first: a long glide reads as lag. */
const MAX_GLIDE_VIEWPORTS = 1.5;
/** Time constant of the approach: the remaining distance shrinks by ~63% every TAU_MS. */
const TAU_MS = 85;
/** Give up gliding and land after this long, whatever is still arriving. */
const MAX_MS = 900;

/** Starts a glide; `ended` runs once it lands or wheel, pointer or touch input takes over. Returns a function that stops
 * it quietly. */
export function glideToBottom(el: HTMLElement, ended: () => void): () => void {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const bottom = () => el.scrollHeight - el.clientHeight;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    el.removeEventListener("wheel", interrupt);
    el.removeEventListener("pointerdown", interrupt);
    el.removeEventListener("touchstart", interrupt);
  };
  const interrupt = () => {
    stop();
    ended();
  };
  const land = () => {
    stop();
    el.scrollTop = bottom();
    ended();
  };
  if (reduced) {
    land();
    return stop;
  }
  el.addEventListener("wheel", interrupt, { passive: true });
  el.addEventListener("pointerdown", interrupt, { passive: true });
  el.addEventListener("touchstart", interrupt, { passive: true });
  const far = el.clientHeight * MAX_GLIDE_VIEWPORTS;
  if (bottom() - el.scrollTop > far) el.scrollTop = bottom() - far;
  const start = performance.now();
  let last = start;
  const step = (now: number) => {
    const left = bottom() - el.scrollTop;
    if (left <= 1 || now - start > MAX_MS) {
      land();
      return;
    }
    const k = 1 - Math.exp(-(now - last) / TAU_MS);
    last = now;
    el.scrollTop += Math.max(1, left * k);
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return stop;
}

/** Room a jump leaves above a row for the conversation's header (the same 56px the turns keep as `scrollMarginTop`). */
export const JUMP_HEADER_ROOM = 56;

/** Where a jump puts a row's top in the view: centered when it fits below the header, else just under the header. */
export function jumpRowOffset(rowHeight: number, viewHeight: number, headerRoom = JUMP_HEADER_ROOM): number {
  return rowHeight <= viewHeight - 2 * headerRoom ? (viewHeight - rowHeight) / 2 : headerRoom;
}

/**
 * Scrolls a row of the box into place (`jumpRowOffset`) and aims again every frame: rows loading above it, images and
 * code settling around it move the target, and a native smooth scroll keeps its first target, measured to land a
 * whole page off when an older page arrived mid-way. `instant` lands now (a window just fetched around the row).
 * `ended` runs once it lands, or the reader takes over (`interrupted`). Returns a function that stops it quietly.
 */
export function glideToRow(el: HTMLElement, findRow: () => HTMLElement | null, instant: boolean, ended: (interrupted: boolean) => void): () => void {
  const target = (): number | undefined => {
    const row = findRow();
    if (!row) return undefined;
    const rect = row.getBoundingClientRect();
    const want = el.scrollTop + rect.top - el.getBoundingClientRect().top - jumpRowOffset(rect.height, el.clientHeight);
    return Math.min(Math.max(0, el.scrollHeight - el.clientHeight), Math.max(0, want));
  };
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    el.removeEventListener("wheel", interrupt);
    el.removeEventListener("pointerdown", interrupt);
    el.removeEventListener("touchstart", interrupt);
  };
  const interrupt = () => {
    stop();
    ended(true);
  };
  const land = () => {
    stop();
    const to = target();
    if (to !== undefined) el.scrollTop = to;
    ended(false);
  };
  if (instant || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    land();
    return stop;
  }
  el.addEventListener("wheel", interrupt, { passive: true });
  el.addEventListener("pointerdown", interrupt, { passive: true });
  el.addEventListener("touchstart", interrupt, { passive: true });
  const first = target();
  const far = el.clientHeight * MAX_GLIDE_VIEWPORTS;
  if (first !== undefined && Math.abs(first - el.scrollTop) > far) el.scrollTop = first - Math.sign(first - el.scrollTop) * far;
  const start = performance.now();
  let last = start;
  const step = (now: number) => {
    const to = target();
    const left = to === undefined ? 0 : to - el.scrollTop;
    if (to === undefined || Math.abs(left) <= 1 || now - start > MAX_MS) {
      land();
      return;
    }
    const k = 1 - Math.exp(-Math.max(0, now - last) / TAU_MS);
    last = now;
    const before = el.scrollTop;
    el.scrollTop += Math.sign(left) * Math.max(1, Math.abs(left) * k);
    // Held at an end the target rounds past: as close as it gets.
    if (Math.abs(el.scrollTop - before) < 0.5) {
      land();
      return;
    }
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return stop;
}
