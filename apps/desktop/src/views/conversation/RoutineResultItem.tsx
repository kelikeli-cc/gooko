// A routine's result posted into the conversation it delivers to: a report, not the assistant speaking – read in full
// where it landed, its heading opening the run.
import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { IconArrowUpRight } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles } from "./conversation.styles.ts";

export const RoutineResultItem = memo(function RoutineResultItem({
  client,
  id,
  name,
  conversationId,
  body,
  timestamp,
  highlighted,
  onOpenRun,
}: {
  client: GookoClient;
  id: string;
  name?: string;
  conversationId?: string;
  body: string;
  timestamp?: number;
  highlighted?: boolean;
  onOpenRun?: (conversationId: string) => void;
}) {
  const t = useT();
  const clock = useClock();
  const time = timestamp !== undefined && Number.isFinite(timestamp) ? clock.time(timestamp) : undefined;
  const title = [name || t("routines.resultFrom"), time].filter(Boolean).join(" · ");
  return (
    <div {...stylex.props(styles.item, highlighted && conversationStyles.msgJumpHighlight)} data-item-id={id}>
      {conversationId && onOpenRun ? (
        <button type="button" {...stylex.props(styles.title, styles.titleLink)} title={t("routines.openRun")} onClick={() => onOpenRun(conversationId)}>
          {title}
          <Icon icon={IconArrowUpRight} size={12} />
        </button>
      ) : (
        <span {...stylex.props(styles.title)}>{title}</span>
      )}
      <Markdown client={client}>{body}</Markdown>
    </div>
  );
});

const styles = stylex.create({
  item: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    width: "100%",
    minWidth: 0,
    paddingLeft: 14,
    borderLeftWidth: 2,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
  },
  title: {
    alignSelf: "flex-start",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    maxWidth: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontSize: 12.5,
    lineHeight: "18px",
    color: colors.muted,
  },
  titleLink: {
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
  },
});
