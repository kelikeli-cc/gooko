// What happened around the conversation rather than in it, as one quiet line on the left: background notes the
// assistant was handed (or still has to read), earlier context organized into memory. The details one click away.
// Notes are for the assistant; a routine's finding among them names itself, since that one is for the owner too.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useState } from "react";
import { IconChevronRightMedium } from "@/icons/central";
import { turnHeadMarker } from "@/theme/markers.stylex";
import { colors, layout, radii } from "@/theme/tokens.stylex";
import type { PendingNoteSummary, ProjectedNotesHeadline } from "../../../../../src/protocol.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles } from "./conversation.styles.ts";
import { usePersistedOpen } from "./expandState.tsx";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

/** Formats a server-projected notice headline (`finding` / `member` / count). */
export function useNotesHeadline() {
  const t = useT();
  return (headline: ProjectedNotesHeadline, count: number) => {
    const counted = t("chat.notesCount", { count });
    if (headline.finding) {
      const line = t("chat.findingLine", { title: headline.finding.title, text: headline.finding.text });
      return count > 1 ? `${line} · ${counted}` : line;
    }
    if (headline.member) {
      const line = t("chat.notesMemberFrom", { person: headline.member.person, assistant: headline.member.assistant });
      return count > 1 ? `${line} · ${counted}` : line;
    }
    return counted;
  };
}

/** The headline of notes not handed over yet: the first routine's note (its name and first line), else the count. */
export function usePendingNotesHeadline() {
  const t = useT();
  return (notes: readonly Pick<PendingNoteSummary, "text" | "routine">[]) => {
    const counted = t("chat.notesCount", { count: notes.length });
    for (const note of notes) {
      const text = note.text
        .split("\n")
        .find((line) => line.trim())
        ?.trim();
      if (note.routine && text) {
        const line = t("chat.findingLine", { title: note.routine, text });
        return notes.length > 1 ? `${line} · ${counted}` : line;
      }
    }
    return counted;
  };
}

export function NotesLine({
  label,
  tag,
  dot,
  highlighted,
  children,
  itemId,
}: {
  label: string;
  tag?: string;
  /** `quiet`: something failed that nobody has to act on (a background command). */
  dot?: "danger" | "quiet";
  highlighted?: boolean;
  children: ReactNode;
  itemId?: string;
}) {
  const [open, setOpen] = usePersistedOpen(itemId ? `notes:${itemId}` : undefined);
  const [everOpened, setEverOpened] = useState(open);
  if (open && !everOpened) setEverOpened(true);
  const mark = dot ? <span {...stylex.props(styles.dot, dot === "danger" && styles.dotDanger)} aria-hidden="true" /> : null;
  // Nothing to open (a memory note without its summary): just the words.
  if (children == null) {
    return (
      <div {...stylex.props(styles.wrap, highlighted && conversationStyles.msgJumpHighlight)} data-item-id={itemId}>
        <span {...stylex.props(styles.head, styles.still)}>
          {mark}
          <span {...stylex.props(styles.label)}>{label}</span>
        </span>
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.wrap, highlighted && conversationStyles.msgJumpHighlight)} data-item-id={itemId}>
      <button type="button" {...stylex.props(styles.head, turnHeadMarker)} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {mark}
        <span {...stylex.props(styles.label)}>{label}</span>
        {tag && <span {...stylex.props(styles.tag)}>· {tag}</span>}
        <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.chevron, open && styles.chevronOpen).className} />
      </button>
      <div {...stylex.props(styles.body, open && styles.bodyOpen)} inert={!open}>
        <div {...stylex.props(styles.clip)}>{everOpened && <div {...stylex.props(styles.content)}>{children}</div>}</div>
      </div>
    </div>
  );
}

const styles = stylex.create({
  // How close it sits to what follows is the conversation's rhythm (rhythm.ts), not a margin of its own.
  wrap: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    width: "100%",
  },
  // The look of a turn's "已处理 8 秒 ›" above it: same size, color and trailing chevron, on the same left edge.
  head: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    maxWidth: "100%",
    minWidth: 0,
    height: 24,
    paddingBlock: 0,
    paddingLeft: 0,
    paddingRight: 6,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    fontSize: 12.5,
    fontWeight: 400,
    lineHeight: 1,
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    transitionProperty: "color",
    transitionDuration: "140ms",
  },
  still: {
    cursor: "default",
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    flexShrink: 0,
    backgroundColor: colors.faint,
  },
  dotDanger: {
    backgroundColor: colors.danger,
  },
  chevron: {
    flexShrink: 0,
    color: {
      default: colors.faint,
      [stylex.when.ancestor(":hover", turnHeadMarker)]: colors.muted,
    },
    transitionProperty: { default: "rotate, color", [REDUCED_MOTION]: "none" },
    transitionDuration: "200ms, 140ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  chevronOpen: {
    rotate: "90deg",
  },
  label: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  tag: {
    flexShrink: 0,
  },
  body: {
    display: "grid",
    width: "100%",
    gridTemplateRows: "0fr",
    opacity: 0,
    transitionProperty: { default: "grid-template-rows, opacity", [REDUCED_MOTION]: "none" },
    transitionDuration: "240ms, 180ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  bodyOpen: {
    gridTemplateRows: "1fr",
    opacity: 1,
  },
  clip: {
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
  },
  content: {
    minWidth: 0,
    marginTop: 6,
    marginBottom: 4,
    marginLeft: 2,
    paddingLeft: 13,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
    fontSize: 12.5,
    lineHeight: 1.62,
    color: colors.muted,
  },
});
