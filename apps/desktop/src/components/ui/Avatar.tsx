import * as stylex from "@stylexjs/stylex";
import { type ComponentPropsWithRef, useState } from "react";
import { UiIcon } from "@/icon";
import { IconUser } from "@/icons/central";
import { avatarTint } from "@/theme/avatarTint";
import { colors, typography } from "@/theme/tokens.stylex";
import { withClass, type XStyle } from "./sx.ts";

/** Side in px (20, 24, 32 and 40 are the usual ones). */
export type AvatarSize = number;

export type AvatarProps = Omit<ComponentPropsWithRef<"span">, "children"> & {
  name?: string;
  src?: string;
  size?: AvatarSize;
  shape?: "circle" | "square";
  /** Picks the tint behind the initials (defaults to the name). */
  seed?: string;
  xstyle?: XStyle;
};

/** A picture, or the initials on a soft tint of their own while it loads and when it fails. */
export function Avatar({ name, src, size = 32, shape = "circle", seed, className, style, xstyle, ...rest }: AvatarProps) {
  const [failed, setFailed] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const key = (seed ?? name ?? "").trim();
  const showImage = Boolean(src) && failed !== src;
  const ready = showImage && loaded === src;
  const who = name?.trim();
  const label = rest["aria-label"] ?? (who || undefined);
  const initials = initialsOf(name ?? "");
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the label goes with the img role, both only when it has a name
    <span
      {...rest}
      {...withClass(className, stylex.props(styles.avatar, xstyle))}
      style={{ width: size, height: size, ...style }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? rest["aria-hidden"] : true}
    >
      <span
        {...stylex.props(styles.face, ready && styles.faceReady)}
        style={{ borderRadius: shape === "square" ? size / 4 : "50%", ...(key ? avatarTint(key) : null) }}
      >
        <span {...stylex.props(styles.initials, ready && styles.hidden)} style={{ fontSize: Math.round(size * 0.37 * 2) / 2 }} dir="auto" aria-hidden="true">
          {initials || <UiIcon icon={IconUser} size={size * 0.55} />}
        </span>
        {showImage && (
          <img
            {...stylex.props(styles.img, ready && styles.imgReady)}
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onLoad={() => setLoaded(src ?? null)}
            onError={() => setFailed(src ?? null)}
            ref={(el) => {
              if (el?.complete && el.naturalWidth > 0) setLoaded(src ?? null);
            }}
          />
        )}
      </span>
    </span>
  );
}

const LETTER = /[\p{L}\p{N}]/u;
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const SUFFIX = /^(jr|sr|ii|iii|iv|vi|phd|md|esq)\.?$/i;
const SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = (text: string) => Array.from(SEGMENTER.segment(text), (s) => s.segment);

/** "Ada Lovelace" → "AL", "李雷" → "李", an emoji name → the emoji. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const lead = graphemes(words[0])[0];
  if (lead && EMOJI.test(lead) && !LETTER.test(lead)) return lead;
  const firsts = words
    .filter((w, i, all) => !(i > 0 && i === all.length - 1 && SUFFIX.test(w)))
    .map((w) => graphemes(w).find((g) => LETTER.test(g)))
    .filter((g): g is string => Boolean(g));
  if (!firsts.length) return lead ?? "";
  return (firsts.length > 1 ? firsts[0] + firsts[firsts.length - 1] : firsts[0]).toLocaleUpperCase();
}

const styles = stylex.create({
  avatar: { position: "relative", display: "inline-grid", flex: "none", verticalAlign: "middle", fontFamily: typography.sans, userSelect: "none" },
  face: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    overflow: "hidden",
    width: "100%",
    height: "100%",
    backgroundColor: colors.chip,
    color: colors.text,
  },
  // A hairline over a picture, so a white edge doesn't melt into a white page.
  faceReady: {
    "::after": {
      content: '""',
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
      boxShadow: `inset 0 0 0 0.5px ${colors.imgHairline}`,
      pointerEvents: "none",
    },
  },
  initials: { gridArea: "1 / 1", fontWeight: 500, lineHeight: 1, whiteSpace: "nowrap" },
  hidden: { visibility: "hidden" },
  img: {
    gridArea: "1 / 1",
    display: "block",
    width: "100%",
    height: "100%",
    objectFit: "cover",
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: "180ms",
  },
  imgReady: { opacity: 1 },
});
