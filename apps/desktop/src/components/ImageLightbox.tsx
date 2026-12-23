// Fullscreen image-first Lightbox: flies in from (and back into) the thumbnail; gallery navigation (←/→ keys, prev/next
// buttons, a trackpad swipe that follows the fingers, thumbnail filmstrip); zoom around the pointer (pinch, double-click
// fit ⇄ actual pixels, +/-/0/1 keys), 90° rotation (R), drag-to-pan within the image's edges; a tall picture opens as a
// column from its top, to scroll through; the controls fade out while the pointer rests.

import * as stylex from "@stylexjs/stylex";
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ContextMenu } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconCrossMedium } from "@/icons/central";
import { isTallImage } from "../../../../src/shared/file-preview.ts";
import type { GookoClient } from "../client.ts";
import type { FileSource } from "../files/fileSource.ts";
import { useFileActions } from "../files/useFileActions.tsx";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { handleFocusTrapTab } from "./focusTrap.ts";
import { lightboxStyles as styles } from "./ImageLightbox.styles.ts";
import { ImageLightboxDock, ImageLightboxNav } from "./ImageLightboxDock.tsx";
import { copyImageToClipboard } from "./imageLightboxActions.ts";
import {
  actualScale,
  clampOffset,
  EASE_IN_OUT,
  EASE_OUT,
  flight,
  offsetForZoom,
  type Point,
  panLimits,
  readingScale,
  reducedMotion,
  stripMask,
  ZERO,
  zoomLabel,
} from "./imageLightboxMotion.ts";
import { isPlatformCloseChord, useMediaOverlay } from "./mediaOverlay.ts";

const MIN_SCALE = 0.5;
const MAX_SCALE = 5;
const ENTER_MS = 260;
const EXIT_MS = 200;
const CHROME_IDLE_MS = 2000;
/** A two-finger swipe follows the fingers and switches image past this distance */
const SWIPE_COMMIT_PX = 90;
/** Past an edge with no image there, the swipe gives this much of the movement */
const SWIPE_EDGE_GIVE = 0.3;
/** A drag past the image's edge moves by this much of the overshoot, then springs back */
const DRAG_EDGE_GIVE = 0.35;

export interface LightboxImage {
  readonly id: string;
  readonly url: string;
  readonly thumbUrl?: string;
  readonly name: string;
  readonly alt?: string;
  readonly meta?: string;
  /** Canonical path on the execution host (used for direct open/reveal when connected locally). */
  readonly hostPath?: string;
}

/** The element an image opens from and closes back into (its thumbnail in the conversation) */
type OriginOf = (id: string) => HTMLElement | null | undefined;

export type ImageLightboxProps =
  | {
      open: boolean;
      onOpenChange: (open: boolean) => void;
      client: GookoClient;
      items: readonly LightboxImage[];
      activeId: string;
      onActiveIdChange: (id: string) => void;
      origin?: OriginOf;
      url?: undefined;
      thumbUrl?: undefined;
      name?: undefined;
      alt?: undefined;
      meta?: undefined;
      hostPath?: undefined;
    }
  | {
      open: boolean;
      onOpenChange: (open: boolean) => void;
      client: GookoClient;
      items?: undefined;
      activeId?: undefined;
      onActiveIdChange?: undefined;
      origin?: OriginOf;
      url: string;
      thumbUrl?: string;
      name: string;
      alt?: string;
      meta?: string;
      /** Canonical path on the execution host (used for direct open/reveal when connected locally). */
      hostPath?: string;
    };

export function ImageLightbox(props: ImageLightboxProps) {
  const { open, onOpenChange, client } = props;
  const t = useT();

  const items = useMemo<readonly LightboxImage[]>(() => {
    if (props.items) return props.items;
    return [{ id: "__single__", url: props.url, thumbUrl: props.thumbUrl, name: props.name, alt: props.alt, meta: props.meta, hostPath: props.hostPath }];
  }, [props.items, props.url, props.thumbUrl, props.name, props.alt, props.meta, props.hostPath]);

  const rawIndex = props.items ? items.findIndex((item) => item.id === props.activeId) : 0;
  const activeIndex = Math.max(0, rawIndex);
  const current = items[activeIndex];
  const hasGallery = items.length > 1;
  const canPrev = hasGallery && activeIndex > 0;
  const canNext = hasGallery && activeIndex < items.length - 1;

  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState<Point>(ZERO);
  const [rotation, setRotation] = useState(0);
  // Buttons, keys and double-click ease the zoom; pinch, scroll and drag follow the fingers with no lag
  const [smooth, setSmooth] = useState(true);
  const [dragging, setDragging] = useState(false);
  /** The image's size when fitted, against its own pixels (1 when it fits as it is) */
  const [fit, setFit] = useState(1);
  const [chromeOn, setChromeOn] = useState(false);
  const [chromeReady, setChromeReady] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [copying, setCopying] = useState(false);
  const [mask, setMask] = useState("none");
  const [fallbackState, setFallbackState] = useState<{ forUrl: string; url: string } | null>(null);
  const fallbackUrl = fallbackState && fallbackState.forUrl === current?.url ? fallbackState.url : null;

  const dragOrigin = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const activeThumbRef = useRef<HTMLButtonElement>(null);
  const view = useRef({ scale, offset, rotation, fit });
  const viewSyncRaf = useRef(0);
  const chromeShownRef = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  const onActiveIdChangeRef = useRef(props.onActiveIdChange);
  const originRef = useRef(props.origin);
  const itemsRef = useRef(items);
  const activeIndexRef = useRef(activeIndex);
  useLayoutEffect(() => {
    // A view set by a gesture this frame is ahead of the state it is about to be written to.
    view.current = viewSyncRaf.current ? { ...view.current, rotation } : { scale, offset, rotation, fit };
    chromeShownRef.current = chromeOn && !exiting;
    onOpenChangeRef.current = onOpenChange;
    onActiveIdChangeRef.current = props.onActiveIdChange;
    originRef.current = props.origin;
    itemsRef.current = items;
    activeIndexRef.current = activeIndex;
  }, [scale, offset, rotation, fit, chromeOn, exiting, onOpenChange, props.onActiveIdChange, props.origin, items, activeIndex]);
  useEffect(() => () => cancelAnimationFrame(viewSyncRaf.current), []);
  const swipe = useRef({ accumX: 0, lastEventAt: 0, lockedUntil: 0, settle: 0 });
  const motion = useRef({ entered: false, closing: false, shownId: null as string | null, dir: 1 as -1 | 1 });
  const idleTimer = useRef(0);

  const source = useMemo<FileSource>(
    () => ({ name: current?.name ?? "image", path: current?.hostPath, url: current?.url, mediaType: "image/*" }),
    [current?.name, current?.hostPath, current?.url],
  );
  const actions = useFileActions(client, source);
  /** The scale the open picture rests at: 1 (fitted), or a tall one's reading scale. `id`: the picture it was set for. */
  const rest = useRef<{ id: string | null; scale: number }>({ id: null, scale: 1 });

  const originOf = useCallback((id: string | undefined) => (id ? originRef.current?.(id) : undefined), []);
  const chromeRef = useRef<HTMLDivElement>(null);

  /** The image's untransformed box (sides swapped when it lies sideways) and centre on screen */
  const geometry = useCallback(() => {
    const img = imgRef.current;
    const frame = frameRef.current;
    if (!img || !frame) return null;
    const r = frame.getBoundingClientRect();
    const sideways = view.current.rotation % 180 !== 0;
    return {
      box: sideways ? { w: img.offsetHeight, h: img.offsetWidth } : { w: img.offsetWidth, h: img.offsetHeight },
      center: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  }, []);

  const maxScale = useCallback(() => Math.max(MAX_SCALE, 2 / view.current.fit), []);

  /** Sets scale and offset; high-frequency gesture frames mutate DOM transform directly and coalesce React sync to RAF. */
  const applyView = useCallback(
    (nextScale: number, nextOffset: Point, ease: boolean, give = 0) => {
      const s = Math.min(maxScale(), Math.max(MIN_SCALE, nextScale));
      const g = geometry();
      const o = s <= 1 || !g ? ZERO : clampOffset(nextOffset, panLimits(g.box, s, g.center, g.viewport), give);
      const rot = view.current.rotation;
      // Several wheel/pointer events can land before the next frame; each builds on the last.
      view.current = { ...view.current, scale: s, offset: o };
      if (!ease) {
        const img = imgRef.current;
        if (img) {
          img.style.transition = "none";
          img.style.transform = `translate3d(${o.x}px, ${o.y}px, 0) scale(${s}) rotate(${rot}deg)`;
        }
        if (!viewSyncRaf.current) {
          viewSyncRaf.current = requestAnimationFrame(() => {
            viewSyncRaf.current = 0;
            const latest = view.current;
            setSmooth(false);
            setScale(latest.scale);
            setOffset(latest.offset);
          });
        }
        return;
      }
      if (viewSyncRaf.current) {
        cancelAnimationFrame(viewSyncRaf.current);
        viewSyncRaf.current = 0;
      }
      if (imgRef.current) imgRef.current.style.transition = "";
      setSmooth(true);
      setScale(s);
      setOffset(o);
    },
    [geometry, maxScale],
  );

  /** Zooms keeping the image point under `point` (the viewport centre by default) where it is */
  const zoomAt = useCallback(
    (nextScale: number, ease: boolean, point?: Point) => {
      const g = geometry();
      const { scale: s, offset: o } = view.current;
      const to = Math.min(maxScale(), Math.max(MIN_SCALE, nextScale));
      const at = point ?? g?.center ?? ZERO;
      applyView(to, g ? offsetForZoom(s, to, o, at, g.center) : ZERO, ease);
    },
    [applyView, geometry, maxScale],
  );

  const fitView = useCallback(() => applyView(1, ZERO, true), [applyView]);
  /** Fit ⇄ actual pixels (a tall picture: ⇄ its reading width): the zoom label, double-click and the 1 key */
  const toggleActual = useCallback(
    (point?: Point) => {
      if (view.current.scale !== 1) fitView();
      else zoomAt(rest.current.scale > 1 ? rest.current.scale : actualScale(view.current.fit), true, point);
    },
    [fitView, zoomAt],
  );

  const resetView = useCallback(() => {
    setSmooth(false);
    setScale(1);
    setOffset(ZERO);
    setRotation(0);
  }, []);

  const rotateCw = useCallback(() => {
    // Keep rotation monotonic so the 4th 90° turn spins 270° -> 360° instead of -270° backwards.
    setSmooth(true);
    setOffset(ZERO);
    setScale(1);
    setRotation((prev) => prev + 90);
  }, []);

  const goToIndex = useCallback(
    (nextIndex: number) => {
      const list = itemsRef.current;
      const clamped = Math.max(0, Math.min(list.length - 1, nextIndex));
      const target = list[clamped];
      if (!target || clamped === activeIndexRef.current) return;
      motion.current.dir = clamped > activeIndexRef.current ? 1 : -1;
      resetView();
      onActiveIdChangeRef.current?.(target.id);
    },
    [resetView],
  );

  const goStep = useCallback((delta: -1 | 1) => goToIndex(activeIndexRef.current + delta), [goToIndex]);

  /** Shows the toolbar and the rest; they fade out after a moment without the pointer moving, unless it rests on them */
  const wakeChrome = useCallback((stay = false) => {
    setChromeReady(true);
    setChromeOn(true);
    window.clearTimeout(idleTimer.current);
    if (stay) return;
    idleTimer.current = window.setTimeout(() => {
      // Keep controls awake while any lightbox control (including the always-visible close button) has keyboard focus.
      const focused = document.activeElement;
      if (focused instanceof Element && focused.closest("[data-lightbox-chrome]") && focused.matches(":focus-visible")) return;
      setChromeOn(false);
    }, CHROME_IDLE_MS);
  }, []);

  /** The thumbnail hidden while the image flies from or to it; always shown again */
  const hiddenOrigin = useRef<HTMLElement | null>(null);
  const showOrigin = useCallback(() => {
    if (hiddenOrigin.current) hiddenOrigin.current.style.visibility = "";
    hiddenOrigin.current = null;
  }, []);
  const hideOrigin = useCallback(
    (el: HTMLElement) => {
      showOrigin();
      el.style.visibility = "hidden";
      hiddenOrigin.current = el;
    },
    [showOrigin],
  );

  /** Plays the way out (back into the thumbnail when it is on screen and the image is as it opened), then closes */
  const requestClose = useCallback(() => {
    const m = motion.current;
    if (m.closing) return;
    m.closing = true;
    // A late load must not start the way in now
    m.entered = true;
    setExiting(true);
    window.clearTimeout(swipe.current.settle);
    const frame = frameRef.current;
    const scrim = scrimRef.current;
    const done = () => {
      showOrigin();
      onOpenChangeRef.current(false);
    };
    if (!frame || !scrim) return done();
    // Closed mid-way in (or mid-switch): leave from where the image is now
    const pose = getComputedStyle(frame);
    const fromTransform = pose.transform;
    const fromOpacity = pose.opacity;
    const scrimOpacity = getComputedStyle(scrim).opacity;
    for (const a of [...frame.getAnimations(), ...scrim.getAnimations()]) a.cancel();
    frame.style.transform = "";
    frame.style.opacity = "";
    scrim.style.opacity = "";
    const { scale: s, rotation: r } = view.current;
    const origin = s === 1 && r % 360 === 0 ? originOf(itemsRef.current[activeIndexRef.current]?.id) : null;
    const { frames, flies } = flight(frame, origin);
    const way = [{ transform: fromTransform, opacity: fromOpacity }, frames[0]!];
    const duration = reducedMotion() ? 0 : EXIT_MS;
    if (flies && origin) hideOrigin(origin);
    else showOrigin();
    scrim.animate([{ opacity: scrimOpacity }, { opacity: 0 }], { duration, easing: EASE_IN_OUT, fill: "forwards" });
    frame.animate(way, { duration, easing: EASE_IN_OUT, fill: "forwards" }).onfinish = done;
  }, [originOf, hideOrigin, showOrigin]);

  /** The way in: from the thumbnail, or a soft fade, once the image has a size */
  const enter = useCallback(() => {
    const m = motion.current;
    const frame = frameRef.current;
    const scrim = scrimRef.current;
    if (m.entered || !frame || !scrim) return;
    m.entered = true;
    const origin = originOf(itemsRef.current[activeIndexRef.current]?.id);
    const { frames, flies } = flight(frame, origin);
    const duration = reducedMotion() ? 0 : ENTER_MS;
    if (flies && origin) hideOrigin(origin);
    frame.animate(frames, { duration, easing: EASE_OUT }).onfinish = showOrigin;
    scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing: "ease-out" });
    frame.style.opacity = "";
    scrim.style.opacity = "";
  }, [originOf, hideOrigin, showOrigin]);

  /** Measures the fitted image; a tall one just opened (or still as it opened, in a window that changed) goes to its reading width. */
  const measureFit = useCallback(() => {
    const img = imgRef.current;
    if (!img?.naturalWidth || !img.offsetWidth) return;
    const nextFit = Math.min(1, img.offsetWidth / img.naturalWidth);
    setFit(nextFit);
    const { scale: s, offset: o, rotation: r } = view.current;
    view.current = { ...view.current, fit: nextFit };
    const id = itemsRef.current[activeIndexRef.current]?.id ?? null;
    const opened = rest.current.id !== id;
    if (!opened && s !== rest.current.scale) return;
    const tall = isTallImage(img.naturalWidth, img.naturalHeight) && r % 180 === 0;
    rest.current = { id, scale: tall ? readingScale(img.naturalWidth, img.offsetWidth, window.innerWidth) : 1 };
    if (rest.current.scale > 1) applyView(rest.current.scale, opened ? { x: 0, y: Number.MAX_SAFE_INTEGER } : o, false);
  }, [applyView]);

  // The dock's button turns into a check; from the menu or ⌘C, where nothing changes, a toast says it.
  const { copied, mark: markCopied } = useCopyFeedback();
  const copyCurrentRef = useRef<(from?: "button") => Promise<void>>(async () => undefined);
  copyCurrentRef.current = async (from) => {
    if (!current || copying) return;
    setCopying(true);
    try {
      await copyImageToClipboard(current.url);
      if (from === "button") markCopied();
      else toast.success(t("media.imageCopied"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setCopying(false);
    }
  };

  const managedByGallery = Boolean(props.items);
  const active = open && Boolean(current);
  useMediaOverlay(active, requestClose);

  // Hidden until the image has a size, then flown in; a slow or broken image still comes in after a moment.
  useLayoutEffect(() => {
    if (!active) return;
    motion.current = { entered: false, closing: false, shownId: null, dir: 1 };
    rest.current = { id: null, scale: 1 };
    setChromeReady(false);
    setExiting(false);
    if (frameRef.current) frameRef.current.style.opacity = "0";
    if (scrimRef.current) scrimRef.current.style.opacity = "0";
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth) {
      measureFit();
      enter();
    }
    const late = window.setTimeout(enter, 300);
    const raf = requestAnimationFrame(() => wakeChrome());
    return () => {
      window.clearTimeout(late);
      cancelAnimationFrame(raf);
      window.clearTimeout(idleTimer.current);
      window.clearTimeout(swipe.current.settle);
      showOrigin();
    };
  }, [active, enter, measureFit, wakeChrome, showOrigin]);

  // Switching resets zoom/pan and settles cleanly with no opacity-0 black flash (like macOS Preview / Photos).
  // biome-ignore lint/correctness/useExhaustiveDependencies: current?.id is the switch
  useLayoutEffect(() => {
    const m = motion.current;
    if (!active || !current) return;
    const prev = m.shownId;
    m.shownId = current.id;
    const frame = frameRef.current;
    if (!prev || prev === current.id) return;
    resetView();
    const sw = swipe.current;
    window.clearTimeout(sw.settle);
    sw.accumX = 0;
    if (!m.entered || m.closing || !frame) return;
    for (const a of frame.getAnimations()) a.cancel();
    frame.style.transform = "";
    frame.style.opacity = "";
  }, [active, current?.id]);

  // Pre-decode adjacent gallery images so prev/next switches paint in a single frame with zero decode flash.
  useEffect(() => {
    if (!active || !hasGallery) return;
    const neighbors = [items[activeIndex - 1], items[activeIndex + 1]];
    for (const item of neighbors) {
      if (!item?.url) continue;
      const img = new Image();
      img.decoding = "async";
      img.src = item.url;
      void img.decode?.().catch(() => undefined);
    }
  }, [active, hasGallery, items, activeIndex]);

  // The fitted size changes with the window and with a quarter turn; a zoomed image stays within its new edges, and
  // the filmstrip's fades follow its width.
  useEffect(() => {
    const img = imgRef.current;
    if (!active || !img) return;
    const ro = new ResizeObserver(() => {
      measureFit();
      const { scale: s, offset: o } = view.current;
      if (s > 1) applyView(s, o, false);
      if (stripRef.current) setMask(stripMask(stripRef.current));
    });
    ro.observe(img);
    if (stripRef.current) ro.observe(stripRef.current);
    return () => ro.disconnect();
  }, [active, measureFit, applyView]);

  // Keep the active filmstrip thumbnail centered in view when navigating.
  // biome-ignore lint/correctness/useExhaustiveDependencies: activeIndex triggers smooth centering
  useEffect(() => {
    if (!open || !hasGallery) return;
    activeThumbRef.current?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
    if (stripRef.current) setMask(stripMask(stripRef.current));
  }, [open, hasGallery, activeIndex]);

  useEffect(() => {
    if (!active) return;
    const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dlg = backdropRef.current;
    // The controls are still hidden; the dialog itself takes focus so keys don't reach the conversation behind
    dlg?.focus({ preventScroll: true });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const several = () => itemsRef.current.length > 1;

    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("[data-menu]")) return; // the image's right-click menu has the keys
      if (e.key === "Tab") {
        if (!chromeShownRef.current) {
          // The first Tab brings the hidden controls back
          e.preventDefault();
          wakeChrome();
          return;
        }
        wakeChrome();
        handleFocusTrapTab(e, backdropRef.current);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        void copyCurrentRef.current();
        return;
      }
      if (isPlatformCloseChord(e)) {
        e.preventDefault();
        e.stopPropagation();
        requestClose();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const key = e.key;
      if (key === " " && !e.shiftKey && !e.repeat) {
        const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const keepForKeyboardControl =
          Boolean(activeEl?.matches('input, textarea, select, [contenteditable="true"], a[href], video, audio')) ||
          Boolean(activeEl?.matches('button, [role="button"]') && activeEl.matches(":focus-visible"));
        if (!keepForKeyboardControl) {
          e.preventDefault();
          e.stopPropagation();
          requestClose();
          return;
        }
      }
      if (key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        // Zoomed or turned: the first Esc fits it back, the next one closes
        if ((view.current.scale !== 1 && view.current.scale !== rest.current.scale) || view.current.rotation % 360 !== 0) {
          fitView();
          setRotation((r) => Math.round(r / 360) * 360);
        } else requestClose();
        return;
      }
      const action: Record<string, (() => void) | undefined> = {
        ArrowLeft: several() ? () => goStep(-1) : undefined,
        ArrowRight: several() ? () => goStep(1) : undefined,
        Home: several() ? () => goToIndex(0) : undefined,
        End: several() ? () => goToIndex(itemsRef.current.length - 1) : undefined,
        "+": () => zoomAt(view.current.scale * 1.25, true),
        "=": () => zoomAt(view.current.scale * 1.25, true),
        "-": () => zoomAt(view.current.scale * 0.8, true),
        "0": fitView,
        "1": () => zoomAt(actualScale(view.current.fit), true),
        r: rotateCw,
        R: rotateCw,
      };
      if (view.current.scale > 1) {
        const page = window.innerHeight * 0.85;
        const by = { ArrowUp: 90, ArrowDown: -90, PageUp: page, PageDown: -page }[key];
        const { scale: s, offset: o } = view.current;
        if (by) action[key] = () => applyView(s, { x: o.x, y: o.y + by }, true);
      }
      const run = action[key];
      if (run) {
        e.preventDefault();
        run();
      }
    };
    window.addEventListener("keydown", onKey, true);

    const el = backdropRef.current;
    // Non-passive wheel listener: macOS trackpad pinch-to-zoom arrives as wheel with ctrlKey=true;
    // zoomed two-finger scroll pans; unzoomed horizontal swipe drags the image and switches past a distance.
    const onNativeWheel = (e: WheelEvent) => {
      const { scale: s, offset: o } = view.current;
      if (e.ctrlKey) {
        e.preventDefault();
        zoomAt(s * Math.exp(-e.deltaY * 0.01), false, { x: e.clientX, y: e.clientY });
        return;
      }
      // A column narrower than the window only scrolls up and down; a swipe across it goes to the next image.
      const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.2;
      const column = s > 1 && (geometry()?.box.w ?? 0) * s <= window.innerWidth;
      if (s > 1 && !(column && sideways && several())) {
        e.preventDefault();
        applyView(s, { x: column ? o.x : o.x - e.deltaX, y: o.y - e.deltaY }, false);
        return;
      }
      // Allow horizontal scrolling inside the thumbnail filmstrip without triggering page switches.
      if (e.target instanceof HTMLElement && e.target.closest("[data-lightbox-strip]")) return;
      if (!several() || !sideways) return;
      e.preventDefault();
      const sw = swipe.current;
      const frame = frameRef.current;
      const now = performance.now();
      // After a switch, the rest of the same gesture (momentum included) is spent
      if (now < sw.lockedUntil) {
        sw.lockedUntil = now + 120;
        return;
      }
      if (now - sw.lastEventAt > 200) {
        sw.accumX = 0;
        if (frame) for (const a of frame.getAnimations()) a.cancel();
      }
      sw.lastEventAt = now;
      sw.accumX += e.deltaX;
      const dir: -1 | 1 = sw.accumX > 0 ? 1 : -1;
      const index = activeIndexRef.current;
      const canGo = dir > 0 ? index < itemsRef.current.length - 1 : index > 0;
      window.clearTimeout(sw.settle);
      if (canGo && Math.abs(sw.accumX) >= SWIPE_COMMIT_PX) {
        sw.accumX = 0;
        sw.lockedUntil = now + 120;
        if (frame) frame.style.transform = "";
        goStep(dir);
        return;
      }
      const shift = -sw.accumX * (canGo ? 1 : SWIPE_EDGE_GIVE);
      if (frame) frame.style.transform = `translateX(${shift}px)`;
      // Fingers lifted short of the distance: spring back
      sw.settle = window.setTimeout(() => {
        sw.accumX = 0;
        if (!frame) return;
        frame.style.transform = "";
        frame.animate([{ transform: `translateX(${shift}px)` }, { transform: "none" }], { duration: 200, easing: EASE_OUT });
      }, 140);
    };
    el?.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey, true);
      el?.removeEventListener("wheel", onNativeWheel);
      if (!managedByGallery && prevFocus?.isConnected) prevFocus.focus({ preventScroll: true });
    };
  }, [active, managedByGallery, applyView, geometry, zoomAt, fitView, rotateCw, goStep, goToIndex, requestClose, wakeChrome]);

  const isChromeVisible = chromeOn && !exiting;

  if (!active || !current) return null;

  const { url, name, alt, meta } = current;
  const caption = alt || name;
  const isSideways = rotation % 180 !== 0;
  const zoomText = zoomLabel(scale, fit) ?? t("media.fit");

  const onPointerDown = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (scale > 1) setDragging(true);
    dragOrigin.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y, moved: false };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLImageElement>) => {
    const d = dragOrigin.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 5) d.moved = true;
    if (scale <= 1) return;
    applyView(scale, { x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y }, false, DRAG_EDGE_GIVE);
  };

  const endDrag = (e: ReactPointerEvent<HTMLImageElement>, allowClickZoom: boolean) => {
    const d = dragOrigin.current;
    if (!d) return;
    dragOrigin.current = null;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // already released
    }
    if (allowClickZoom && !d.moved) return toggleActual({ x: e.clientX, y: e.clientY });
    // Let go past an edge: spring back inside
    if (scale > 1) applyView(scale, view.current.offset, true);
  };

  const closeOnBackdrop = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.target === e.currentTarget) requestClose();
  };

  return createPortal(
    // A portaled layer like the menus and tooltips (docs/design-system.md §7): those opened from it come later in the
    // DOM, so they sit above it.
    <div
      ref={backdropRef}
      role="dialog"
      aria-modal="true"
      {...stylex.props(styles.backdrop, styles.backdropClear)}
      data-lightbox=""
      aria-label={caption}
      tabIndex={-1}
      onPointerMove={(e) => wakeChrome(e.target instanceof Element && Boolean(e.target.closest("[data-lightbox-chrome]")))}
    >
      <div ref={scrimRef} {...stylex.props(styles.scrim)} aria-hidden="true" />

      <div {...stylex.props(styles.stage, hasGallery && styles.stageWithStrip)} onPointerDown={closeOnBackdrop}>
        <div ref={frameRef} {...stylex.props(styles.frame)}>
          <ContextMenu aria-label={caption} items={actions.items} onOpenChange={actions.onMenuOpenChange}>
            <img
              ref={imgRef}
              src={fallbackUrl ?? url}
              alt={caption}
              {...stylex.props(
                styles.img,
                hasGallery && styles.imgWithStrip,
                isSideways && styles.imgSideways,
                hasGallery && isSideways && styles.imgSidewaysWithStrip,
                scale > 1 && styles.imgZoomed,
                (dragging || !smooth) && styles.imgInstant,
                dragging && styles.imgDragging,
              )}
              draggable={false}
              fetchPriority="high"
              data-zoomed={scale > 1 || undefined}
              data-dragging={dragging || undefined}
              style={{ transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)` }}
              onLoad={() => {
                measureFit();
                enter();
              }}
              onError={() => {
                if (!fallbackUrl && current.thumbUrl && current.thumbUrl !== url) setFallbackState({ forUrl: url, url: current.thumbUrl });
              }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={(e) => endDrag(e, true)}
              onPointerCancel={(e) => endDrag(e, false)}
            />
          </ContextMenu>
        </div>
      </div>

      <Tooltip content={t("common.close")} shortcut="Esc · ⌘W" side="bottom">
        <button
          type="button"
          {...stylex.props(styles.close, !isChromeVisible && styles.closeQuiet, (exiting || !chromeReady) && styles.closeExiting)}
          aria-label={t("common.close")}
          onClick={requestClose}
          data-lightbox-chrome=""
        >
          <Icon icon={IconCrossMedium} size={16} />
        </button>
      </Tooltip>

      <div ref={chromeRef} {...stylex.props(styles.chrome, !isChromeVisible && styles.chromeHidden)} data-lightbox-chrome="">
        {(caption || meta || hasGallery) && (
          <div {...stylex.props(styles.caption)}>
            {hasGallery && (
              <span {...stylex.props(styles.captionCount)}>
                {activeIndex + 1} / {items.length}
              </span>
            )}
            {caption && <span {...stylex.props(styles.captionName)}>{caption}</span>}
            {meta && <span {...stylex.props(styles.captionMeta)}>{meta}</span>}
          </div>
        )}

        {hasGallery && <ImageLightboxNav canPrev={canPrev} canNext={canNext} onStep={goStep} />}

        <ImageLightboxDock
          items={items}
          activeIndex={activeIndex}
          hasGallery={hasGallery}
          chromeReady={chromeReady}
          caption={caption}
          scale={scale}
          zoomText={zoomText}
          mask={mask}
          copying={copying}
          canReveal={actions.canReveal}
          stripRef={stripRef}
          activeThumbRef={activeThumbRef}
          onMaskChange={setMask}
          onSelectIndex={goToIndex}
          onZoomOut={() => zoomAt(view.current.scale * 0.8, true)}
          onZoomIn={() => zoomAt(view.current.scale * 1.25, true)}
          canZoomOut={scale > MIN_SCALE + 0.01}
          canZoomIn={scale < maxScale() - 0.01}
          onToggleActual={() => toggleActual()}
          copied={copied}
          onCopy={() => void copyCurrentRef.current("button")}
          onDownload={() => void actions.run("download")}
          onRevealInFinder={() => void actions.run("reveal")}
          onOpenInApp={() => void actions.run("openDefault")}
        />
      </div>
    </div>,
    document.body,
  );
}
