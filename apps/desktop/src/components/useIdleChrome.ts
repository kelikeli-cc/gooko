// The controls around an open picture or video: there while the pointer moves, gone once it rests.
import { useCallback, useEffect, useRef, useState } from "react";

const IDLE_MS = 2000;

/** On what stays while the pointer or the keyboard's focus is on it. */
export const chromeProps = { "data-lightbox-chrome": "" } as const;
export const onChrome = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest("[data-lightbox-chrome]"));

export interface IdleChrome {
  readonly shown: boolean;
  /** The pointer or a key moved; `stay`: it is on the controls. */
  readonly wake: (stay?: boolean) => void;
  /** One of their menus opened or closed: they stay under an open one, wherever the pointer goes. */
  readonly hold: (open: boolean) => void;
}

export function useIdleChrome(): IdleChrome {
  const [awake, setAwake] = useState(false);
  const [held, setHeld] = useState(false);
  const timer = useRef(0);
  const wake = useCallback((stay = false) => {
    setAwake(true);
    window.clearTimeout(timer.current);
    if (stay) return;
    timer.current = window.setTimeout(() => {
      const focused = document.activeElement;
      if (onChrome(focused) && focused?.matches(":focus-visible")) return;
      setAwake(false);
    }, IDLE_MS);
  }, []);
  const hold = useCallback(
    (open: boolean) => {
      setHeld(open);
      wake();
    },
    [wake],
  );
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { shown: awake || held, wake, hold };
}
