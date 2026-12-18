// `@Name` of a known assistant inside message text: its avatar and name, inline, opening its conversation.
import * as stylex from "@stylexjs/stylex";
import { createContext, Fragment, type KeyboardEvent, type ReactNode, useContext } from "react";
import { initialsOf } from "@/components/ui/Avatar";
import { avatarTint } from "@/theme/avatarTint";
import { colors, radii } from "@/theme/tokens.stylex";
import { useT } from "../i18n.ts";
import { findMentionsInSource, type MentionTarget, splitMentions } from "../mentions.ts";
import { isGookoId } from "../navigation.ts";
import { useGookoIdentity } from "./GookoIdentity.tsx";
import { assistantAvatarSrc } from "./StatusMark.tsx";

export interface MentionContextValue {
  readonly targets: readonly MentionTarget[];
  readonly onOpen?: (conversationId: string) => void;
}

const NO_MENTIONS: MentionContextValue = { targets: [] };

/** The assistants a message may mention, and how to open one; without a provider nothing is a mention. */
export const MentionContext = createContext<MentionContextValue>(NO_MENTIONS);

export function useMentions(): MentionContextValue {
  return useContext(MentionContext);
}

export function MentionChip({ target, onOpen }: { target: MentionTarget; onOpen?: (conversationId: string) => void }) {
  const t = useT();
  const own = useGookoIdentity();
  const src = isGookoId(target.conversationId) ? own.src : assistantAvatarSrc(target);
  const monogram = stylex.props(styles.avatar, styles.monogram);
  const open = onOpen && target.conversationId ? () => onOpen(target.conversationId) : undefined;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open?.();
  };
  return (
    // A span, not a button: the name stays selectable, and a copy of the message gives `@Name` back.
    <span
      {...stylex.props(styles.chip, open && styles.chipLink)}
      data-mention={target.id}
      {...(open ? { role: "link", tabIndex: 0, title: t("chat.openAssistant", { name: target.name }), onClick: open, onKeyDown } : {})}
    >
      {src ? (
        <img src={src} alt="" draggable={false} {...stylex.props(styles.avatar, styles.picture)} />
      ) : (
        // The avatar's tint for this name; the initial is generated content, so it is never selected or copied.
        <span data-initial={initialsOf(target.name)} aria-hidden="true" {...monogram} style={{ ...monogram.style, ...avatarTint(target.id) }} />
      )}
      {/* Not shown (the avatar stands for it), but part of the selection and of what is copied. */}
      <span {...stylex.props(styles.at)}>@</span>
      {target.name}
    </span>
  );
}

/** Plain text (a user message) with its mentions as chips; code spans, fenced code and links stay as written. */
export function MentionText({ text }: { text: string }): ReactNode {
  const { targets, onOpen } = useMentions();
  const matches = findMentionsInSource(text, targets);
  if (matches.length === 0) return text;
  return splitMentions(text, matches).map((part, i) =>
    typeof part === "string" ? <Fragment key={i}>{part}</Fragment> : <MentionChip key={i} target={part.target} onOpen={onOpen} />,
  );
}

const styles = stylex.create({
  chip: {
    whiteSpace: "nowrap",
    borderRadius: radii.xs,
    fontWeight: 500,
  },
  chipLink: {
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    boxShadow: {
      default: "none",
      ":hover": `0 0 0 2px ${colors.hover}`,
    },
    outlineOffset: 1,
  },
  // An inline box with nothing selectable inside: block-level content here would copy as a line break.
  avatar: {
    display: "inline-block",
    boxSizing: "border-box",
    width: "1.1em",
    height: "1.1em",
    marginInlineEnd: "0.22em",
    // Centered on the capitals of the text beside it.
    verticalAlign: "-0.2em",
    borderRadius: "0.28em",
    userSelect: "none",
  },
  picture: {
    objectFit: "cover",
  },
  monogram: {
    overflow: "hidden",
    lineHeight: "1.1em",
    textAlign: "center",
    "::before": {
      content: "attr(data-initial)",
      display: "block",
      fontSize: "0.55em",
      fontWeight: 500,
      lineHeight: 2,
    },
  },
  // Takes no room, yet stays in the text flow: out-of-flow text would copy on a line of its own.
  at: {
    fontSize: 0,
  },
});
