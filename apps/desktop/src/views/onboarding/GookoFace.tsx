// Gooko's picture, awake: it blinks now and then, looks toward the pointer, and hops once when setup is done. Only on
// first-run setup's welcome and last screens; with reduced motion it is the still picture.

import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef } from "react";
import { layout } from "@/theme/tokens.stylex";
import artwork from "../../assets/gooko-avatar.svg?raw";
import { reducedMotion } from "../../components/imageLightboxMotion.ts";

const SIZE = 56;
/** How far the eyes and the light in them move, in the picture's own units (1024 across). */
const EYES = 12;
const LIGHT = 26;
/** The head is drawn tilted; undone, so the eyes follow the pointer on screen. */
const TILT = (-25 * Math.PI) / 180;

const parts = (host: HTMLElement) => ({
  eyes: host.querySelector<SVGGElement>("#eyes"),
  lights: [...host.querySelectorAll<SVGCircleElement>("#glints circle")],
});

export function GookoFace({ hop = false }: { hop?: boolean }) {
  const host = useRef<HTMLSpanElement>(null);

  // The same file as everywhere else, put in the page so its eyes can move.
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const svg = document.importNode(new DOMParser().parseFromString(artwork, "image/svg+xml").documentElement, true);
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    svg.removeAttribute("role");
    svg.removeAttribute("aria-label");
    el.replaceChildren(svg);
    const { eyes, lights } = parts(el);
    for (const part of [eyes, ...lights]) part?.style.setProperty("transition", "translate 160ms ease-out");
    eyes?.style.setProperty("transform-box", "fill-box");
    eyes?.style.setProperty("transform-origin", "center");
  }, []);

  useEffect(() => {
    const el = host.current;
    if (!el || reducedMotion()) return;
    const { eyes, lights } = parts(el);
    const blink = () => {
      eyes?.animate([{ scale: "1 1" }, { scale: "1 0.08", offset: 0.45 }, { scale: "1 1" }], { duration: 170, easing: "ease-in-out" });
      for (const light of lights) light.animate([{ opacity: 1 }, { opacity: 0, offset: 0.25 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], 170);
    };
    let timer = 0;
    const later = (ms: number) => {
      timer = window.setTimeout(() => {
        if (!document.hidden) blink();
        later(2800 + Math.random() * 3200);
      }, ms);
    };
    later(700);
    const look = (event: PointerEvent) => {
      const box = el.getBoundingClientRect();
      const x = event.clientX - box.left - box.width / 2;
      const y = event.clientY - box.top - box.height / 2;
      const far = Math.hypot(x, y) || 1;
      const reach = Math.min(1, far / 160);
      const dx = ((x * Math.cos(TILT) - y * Math.sin(TILT)) / far) * reach;
      const dy = ((x * Math.sin(TILT) + y * Math.cos(TILT)) / far) * reach;
      eyes?.style.setProperty("translate", `${dx * EYES}px ${dy * EYES}px`);
      for (const light of lights) light.style.setProperty("translate", `${dx * LIGHT}px ${dy * LIGHT}px`);
    };
    window.addEventListener("pointermove", look);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", look);
    };
  }, []);

  useEffect(() => {
    if (!hop || reducedMotion()) return;
    const jump = host.current?.animate(
      [
        { transform: "none" },
        { transform: "translateY(1px) scale(1.08, 0.9)", offset: 0.2 },
        { transform: "translateY(-8px) scale(0.96, 1.05)", offset: 0.5 },
        { transform: "translateY(0) scale(1.03, 0.97)", offset: 0.8 },
        { transform: "none" },
      ],
      { duration: 460, delay: 220, easing: "ease-in-out" },
    );
    return () => jump?.cancel();
  }, [hop]);

  return <span ref={host} aria-hidden="true" {...stylex.props(styles.face)} />;
}

const styles = stylex.create({
  face: {
    display: "block",
    flexShrink: 0,
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 4,
    overflow: "hidden",
    transformOrigin: "50% 100%",
    transitionTimingFunction: layout.ease,
  },
});
