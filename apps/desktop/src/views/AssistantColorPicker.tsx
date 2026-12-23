// The color of an assistant's chat: its avatar's unless the person picks one, shown as the bubble it makes in both
// themes. The colors are worked out as the server does it (src/shared/assistant-color.ts), so the picture just chosen
// shows its color before anything is saved.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { IconArrowUp } from "@/icons/central";
import { tintStyle } from "@/theme/chatColors";
import { bubbleColors, colors, radii, sendColors, themePreview } from "@/theme/tokens.stylex";
import {
  ASSISTANT_COLORS,
  type AssistantColor,
  assistantTint,
  hueOfArt,
  hueOfPixels,
  isAssistantColor,
  oklchHex,
  STARLIGHT_HUE,
  seedHue,
} from "../../../../src/shared/assistant-color.ts";
import { parseAssistantConversationId } from "../../../../src/shared/conversation-ids.ts";
import type { AvatarDraft } from "../components/AvatarPicker.tsx";
import { avatarSrc } from "../components/GookoIdentity.tsx";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";

const COLORS = Object.keys(ASSISTANT_COLORS) as AssistantColor[];

async function hueOfPicture(picture: Blob | string): Promise<number | undefined> {
  const bitmap = await createImageBitmap(typeof picture === "string" ? await (await fetch(picture)).blob() : picture);
  const { width, height } = bitmap;
  const ctx = new OffscreenCanvas(width, height).getContext("2d");
  ctx?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return ctx ? hueOfPixels(ctx.getImageData(0, 0, width, height).data, width, height) : undefined;
}

/** The avatar's hue; undefined while a picture is read and for an avatar without one. */
function useAvatarHue(avatar: AvatarDraft): number | undefined {
  // The file itself for one not uploaded yet: the page's CSP does not let its blob: address be fetched.
  const src = avatar?.kind === "upload" ? avatar.file : avatar?.kind === "image" ? avatarSrc(avatar, "assistant") : undefined;
  const [picture, setPicture] = useState<{ readonly src: Blob | string; readonly hue: number | undefined }>();
  useEffect(() => {
    if (!src) return;
    let live = true;
    hueOfPicture(src).then(
      (hue) => live && setPicture({ src, hue }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [src]);
  if (avatar?.kind === "art") return hueOfArt(avatar.art);
  if (avatar?.kind === "preset") return avatar.id === "starlight" ? STARLIGHT_HUE : undefined;
  return src && picture?.src === src ? picture.hue : undefined;
}

export function AssistantColorPicker({
  conversationId,
  avatar,
  name,
  seed,
  src,
  value,
  onChange,
}: {
  /** Undefined for an assistant not made yet: what it gets without a color in its avatar is not known. */
  conversationId: string | undefined;
  avatar: AvatarDraft;
  /** The avatar as it shows, for the choice that follows it. */
  name: string;
  seed: string;
  src: string | undefined;
  value: string | undefined;
  onChange: (next: AssistantColor | undefined) => void;
}) {
  const t = useT();
  const avatarHue = useAvatarHue(avatar);
  const chosen = isAssistantColor(value) ? value : undefined;
  const known = conversationId ? parseAssistantConversationId(conversationId) : undefined;
  const hue = chosen ? ASSISTANT_COLORS[chosen] : (avatarHue ?? (known && seedHue(known)));
  const tint = useMemo(() => (hue === undefined ? undefined : assistantTint(hue)), [hue]);
  const nameOf = (color: AssistantColor | undefined) => (color ? t(`assistants.color.${color}`) : t("assistants.colorFollow"));
  return (
    <fieldset aria-label={t("assistants.color")} {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.label)}>{t("assistants.color")}</span>
        <span {...stylex.props(styles.current)}>{nameOf(chosen)}</span>
      </div>
      <div {...stylex.props(styles.choices)}>
        {[undefined, ...COLORS].map((color) => (
          <button
            key={color ?? "avatar"}
            type="button"
            aria-label={nameOf(color)}
            aria-pressed={chosen === color}
            title={nameOf(color)}
            {...stylex.props(styles.choice, chosen === color && styles.picked)}
            onClick={() => onChange(color)}
          >
            {color ? (
              <span {...stylex.props(styles.dot, styles.fill(oklchHex(0.66, 0.11, ASSISTANT_COLORS[color])))} />
            ) : (
              <Avatar name={name || "A"} seed={seed} size={DOT} src={src} aria-hidden="true" />
            )}
          </button>
        ))}
      </div>
      <div aria-hidden="true" {...stylex.props(styles.preview)}>
        {([false, true] as const).map((dark) => (
          <span key={String(dark)} {...stylex.props(styles.half, dark ? styles.halfDark : styles.halfLight, tint && tintStyle(tint, dark))}>
            <span {...stylex.props(styles.bubble)}>{t("assistants.colorSample")}</span>
            <span {...stylex.props(styles.reply, dark ? styles.barDark : styles.barLight)} />
            <span {...stylex.props(styles.reply, styles.replyShort, dark ? styles.barDark : styles.barLight)} />
            <span {...stylex.props(styles.composer, dark ? styles.lineDark : styles.lineLight)}>
              <span {...stylex.props(styles.send)}>
                <Icon icon={IconArrowUp} size={10} />
              </span>
            </span>
          </span>
        ))}
      </div>
    </fieldset>
  );
}

const DOT = 22;

const styles = stylex.create({
  root: { minWidth: 0, margin: 0, padding: 0, borderWidth: 0 },
  head: { display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 6 },
  label: { fontSize: 13, fontWeight: 500, color: colors.ink },
  current: { fontSize: 12, color: colors.muted },
  // The dots line up with the avatars' edges; the ring of the first and the last reaches past them.
  choices: { display: "flex", justifyContent: "space-between", marginInline: -4 },
  choice: {
    display: "grid",
    placeItems: "center",
    width: DOT + 8,
    height: DOT + 8,
    padding: 0,
    borderWidth: 2,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radii.pill,
    backgroundColor: "transparent",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
  },
  picked: { borderColor: colors.ink },
  dot: { width: DOT, height: DOT, borderRadius: radii.pill },
  fill: (color: string) => ({ backgroundColor: color }),
  preview: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    marginTop: 12,
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    overflow: "hidden",
  },
  half: { display: "flex", flexDirection: "column", gap: 5, minWidth: 0, padding: 10 },
  halfLight: { backgroundColor: themePreview.lightCanvas },
  halfDark: { backgroundColor: themePreview.darkCanvas },
  // A small chat: the person's message, the reply, and the composer with its send button.
  bubble: {
    alignSelf: "flex-end",
    maxWidth: "100%",
    marginBottom: 4,
    paddingBlock: 4,
    paddingInline: 10,
    borderRadius: 12,
    backgroundColor: bubbleColors.bg,
    color: bubbleColors.ink,
    boxShadow: `inset 0 0 0 0.5px ${bubbleColors.border}`,
    fontSize: 12,
    lineHeight: "16px",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  reply: { width: "72%", height: 4, borderRadius: 2 },
  replyShort: { width: "46%" },
  barLight: { backgroundColor: themePreview.lightBar },
  barDark: { backgroundColor: themePreview.darkBar },
  composer: {
    display: "flex",
    justifyContent: "flex-end",
    marginTop: 6,
    padding: 3,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderStyle: "solid",
  },
  lineLight: { borderColor: themePreview.lightBar },
  lineDark: { borderColor: themePreview.darkBar },
  send: {
    display: "grid",
    placeItems: "center",
    width: 18,
    height: 18,
    borderRadius: radii.pill,
    backgroundColor: sendColors.bg,
    color: sendColors.ink,
  },
});
