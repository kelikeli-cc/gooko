// User-side message row (person's own message, structured decision answers, or delegated prompt from another assistant)
// plus the shared message timestamp tooltip. System wake-ups never use this component.

import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import { HoverCard } from "@/components/ui/HoverCard";
import { Tooltip } from "@/components/ui/Tooltip";
import { messageHoverMarker } from "@/theme/markers.stylex";
import type { ProjectedEntry, QueuedSender } from "../../../../../src/protocol.ts";
import type { GookoClient } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { type AskQuestion, isSkippedAnswer } from "../../decisions.ts";
import { useRegionLocale, useT } from "../../i18n.ts";
import { formatMessageTime, formatMessageTimeFull } from "../../time.ts";
import { CollapsibleUserBubble } from "./CollapsibleUserBubble.tsx";
import { conversationStyles as styles } from "./conversation.styles.ts";
import { MessageCopy } from "./MessageCopy.tsx";
import { AskPreviewContent } from "./PreviewCards.tsx";
import { QuotedPassage } from "./QuotedPassage.tsx";
import { UserAttachments } from "./UserAttachments.tsx";
import { UserSenderEyebrow } from "./UserSenderEyebrow.tsx";

export type UserEntryLike = Extract<ProjectedEntry, { readonly kind: "user" }>;

export function MessageTimestamp({ at, hoverOnly }: { at: number; hoverOnly?: boolean }) {
  const lang = useRegionLocale();
  const { hourCycle } = useClock();
  const shortLabel = formatMessageTime(at, undefined, lang, hourCycle);
  const fullLabel = formatMessageTimeFull(at, lang, hourCycle);
  return (
    <Tooltip content={fullLabel} side="bottom" delay={280} xstyle={styles.msgTimeTooltip}>
      <time dateTime={new Date(at).toISOString()} {...stylex.props(styles.msgTime, hoverOnly && styles.msgTimeHover)}>
        {shortLabel}
      </time>
    </Tooltip>
  );
}

export const UserItem = memo(function UserItem({
  entry,
  client,
  askedQuestions,
  itemId,
  highlighted,
  pendingNote,
  onSelectConversation,
}: {
  entry: UserEntryLike;
  client: GookoClient;
  askedQuestions?: readonly AskQuestion[];
  itemId?: string;
  highlighted?: boolean;
  /** Not with the agent yet: drawn faded, this line in place of the time and copy. */
  pendingNote?: string;
  onSelectConversation?: (id: string) => void;
}) {
  const t = useT();
  const sender: QueuedSender | undefined = entry.peer
    ? { kind: "assistant", id: entry.peer.id, conversationId: entry.peer.conversationId, name: entry.peer.name }
    : undefined;
  const userText = entry.text;
  const files = entry.files ?? [];
  const answers = entry.answers ?? [];
  const userTimestamp = entry.timestamp;
  const canCopy = Boolean(userText.trim());
  const showAttachments = files.length > 0;
  const hasPreview = Boolean(askedQuestions && askedQuestions.length > 0);
  const answerBubble =
    answers.length > 0 ? (
      <div {...stylex.props(styles.msgUser, styles.msgAnswerCard, hasPreview && styles.msgAnswerCardHoverable)} tabIndex={hasPreview ? 0 : undefined}>
        <dl {...stylex.props(styles.msgAnswerList)}>
          {answers.map((item, idx) => (
            <div key={idx} {...stylex.props(styles.msgAnswerItem)}>
              <dt {...stylex.props(styles.msgAnswerDt)}>{item.header || item.question}</dt>
              <dd {...stylex.props(styles.msgAnswerDd, isSkippedAnswer(item) && styles.msgAnswerDdSkipped)}>{item.answer}</dd>
            </div>
          ))}
        </dl>
      </div>
    ) : null;
  return (
    <article
      aria-label={sender?.name ?? t("search.roleUser")}
      {...stylex.props(styles.msgUserWrap, highlighted && styles.msgJumpHighlight, pendingNote !== undefined && styles.msgPending, messageHoverMarker)}
      data-ui-message=""
      data-item-id={itemId}
    >
      {sender && <UserSenderEyebrow sender={sender} onSelectConversation={onSelectConversation} />}
      {entry.quote && <QuotedPassage quote={entry.quote} />}
      {showAttachments && <UserAttachments client={client} files={files} />}
      {answerBubble ? (
        <div {...stylex.props(styles.msgUserRow)}>
          {hasPreview && askedQuestions ? (
            <HoverCard
              side="top"
              align="end"
              offset={8}
              openDelay={220}
              closeDelay={180}
              width={344}
              xstyle={styles.askPreviewCard}
              content={<AskPreviewContent questions={askedQuestions} answers={answers} />}
            >
              {answerBubble}
            </HoverCard>
          ) : (
            answerBubble
          )}
        </div>
      ) : (
        canCopy && (
          <div {...stylex.props(styles.msgUserRow)}>
            <CollapsibleUserBubble text={userText} fromAssistant={Boolean(sender)} highlighted={highlighted} stateKey={itemId ? `user:${itemId}` : undefined} />
          </div>
        )
      )}
      {pendingNote !== undefined && (
        <div {...stylex.props(styles.msgPendingNote)} role="status">
          {pendingNote}
        </div>
      )}
      {pendingNote === undefined && (userTimestamp !== undefined || canCopy) && (
        <div {...stylex.props(styles.msgUserFooter)}>
          {userTimestamp !== undefined && <MessageTimestamp at={userTimestamp} />}
          {canCopy && <MessageCopy text={userText} seq={entry.seq} />}
        </div>
      )}
    </article>
  );
});
