// A short code as tiles, four and four: shown (CodeTiles) and typed (CodeInput), so that the two look alike when read
// off one screen and typed on another. One real input lies over the tiles that draw it: typing, paste, undo and the
// screen reader work as in any field.
import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, type PointerEvent, type ReactNode, type Ref, useId, useRef, useState } from "react";
import { colors, layout, radii, typography } from "@/theme/tokens.stylex";
import type { XStyle } from "./sx.ts";

const LENGTH = 8;
const places = Array.from({ length: LENGTH }, (_, i) => i);

function Tiles({ code, tile, tilesRef }: { code: string; tile: (i: number) => XStyle; tilesRef?: Ref<HTMLSpanElement> }) {
  return (
    <span ref={tilesRef} dir="ltr" {...stylex.props(styles.tiles)}>
      {places.map((i) => (
        <span key={i} {...stylex.props(styles.tile, i === LENGTH / 2 && styles.secondHalf, tile(i))}>
          {code[i]}
        </span>
      ))}
    </span>
  );
}

export function CodeTiles({ code, faded = false }: { code: string; faded?: boolean }) {
  return <Tiles code={code} tile={() => faded && styles.faded} />;
}

export function CodeInput({
  code,
  onText,
  label,
  error,
  ref,
}: {
  code: string;
  /** What the field holds after a keystroke or a paste, whatever it is: the caller says what of it is a code. */
  onText: (text: string) => void;
  label: string;
  error?: ReactNode;
  ref?: Ref<HTMLInputElement>;
}) {
  const errorId = useId();
  const tiles = useRef<HTMLSpanElement>(null);
  const [selected, setSelected] = useState<{ from: number; to: number }>();

  /** The caret stands on a tile, not between two: the digit there is replaced by the next one typed. */
  const stand = (input: HTMLInputElement, at: number) => input.setSelectionRange(at, Math.min(at + 1, input.value.length));
  const follow = (input: HTMLInputElement) => {
    const from = input.selectionStart ?? 0;
    const to = input.selectionEnd ?? from;
    if (from === to && from < input.value.length) return stand(input, from);
    // After the last digit there is no tile left: that digit is the one a Backspace takes.
    setSelected({ from: Math.min(from, LENGTH - 1), to: Math.max(to, from + 1) });
  };
  const stepBack = (event: KeyboardEvent<HTMLInputElement>) => {
    const at = event.currentTarget.selectionStart ?? 0;
    if (event.key !== "ArrowLeft" || event.shiftKey || event.metaKey || event.altKey || event.ctrlKey) return;
    event.preventDefault();
    stand(event.currentTarget, Math.max(0, at - 1));
  };
  const pick = (event: PointerEvent<HTMLInputElement>) => {
    const after = [...(tiles.current?.children ?? [])].findIndex((tile) => event.clientX < tile.getBoundingClientRect().right + 3);
    stand(event.currentTarget, Math.min(after < 0 ? LENGTH : after, code.length));
  };

  return (
    <div {...stylex.props(styles.field)}>
      <div {...stylex.props(styles.over, Boolean(error) && styles.nudge)}>
        <Tiles
          tilesRef={tiles}
          code={code}
          tile={(i) => {
            const on = selected && i >= selected.from && i < selected.to;
            return [
              styles.empty,
              code[i] !== undefined && styles.filled,
              Boolean(error) && styles.wrong,
              on && styles.on,
              on && code[i] === undefined && styles.caret,
            ];
          }}
        />
        <input
          ref={ref}
          {...stylex.props(styles.input)}
          value={code}
          aria-label={label}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? errorId : undefined}
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onText(event.target.value)}
          onFocus={(event) => follow(event.currentTarget)}
          onSelect={(event) => follow(event.currentTarget)}
          onKeyDown={stepBack}
          onPointerUp={pick}
          onBlur={() => setSelected(undefined)}
        />
      </div>
      {error && (
        <p id={errorId} role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
    </div>
  );
}

const nudge = stylex.keyframes({ "30%": { transform: "translateX(-3px)" }, "65%": { transform: "translateX(2px)" } });
const blink = stylex.keyframes({ "50%": { opacity: 0 } });

const styles = stylex.create({
  tiles: { display: "flex", gap: 6, width: "100%" },
  tile: {
    position: "relative",
    display: "grid",
    flex: 1,
    placeItems: "center",
    minWidth: 0,
    height: 44,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    fontFamily: typography.sans,
    fontSize: 20,
    lineHeight: "28px",
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    color: colors.strong,
  },
  secondHalf: { marginInlineStart: 10 },
  faded: { color: colors.hint },
  field: { display: "flex", flexDirection: "column", gap: 8 },
  over: { position: "relative" },
  empty: {
    transitionProperty: "background-color",
    transitionDuration: "140ms",
    transitionTimingFunction: layout.ease,
    boxShadow: `inset 0 0 0 1px transparent`,
  },
  filled: { backgroundColor: colors.card, boxShadow: `inset 0 0 0 1px ${colors.line}` },
  wrong: { boxShadow: `inset 0 0 0 1px ${colors.lineStrong}` },
  nudge: {
    animationName: { default: nudge, "@media (prefers-reduced-motion: reduce)": "none" },
    animationDuration: "320ms",
    animationTimingFunction: layout.ease,
  },
  on: { backgroundColor: colors.card, boxShadow: `inset 0 0 0 1.5px ${colors.strong}` },
  caret: {
    "::after": {
      content: '""',
      width: 1.5,
      height: 18,
      backgroundColor: colors.strong,
      animationName: { default: blink, "@media (prefers-reduced-motion: reduce)": "none" },
      animationDuration: "1.1s",
      animationTimingFunction: "step-end",
      animationIterationCount: "infinite",
    },
  },
  input: {
    position: "absolute",
    inset: 0,
    width: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    opacity: 0,
    cursor: "text",
  },
  error: { margin: 0, fontSize: 13, lineHeight: "20px", color: colors.ink },
});
