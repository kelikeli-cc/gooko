import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { IconExclamationTriangle } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, typography } from "@/theme/tokens.stylex";
import type { QueuedMessage, RetryStatus } from "../../../../../src/protocol.ts";
import { type ProcessStep, TurnProcess } from "../../components/TurnProcess.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { conversationStyles as styles } from "./conversation.styles.ts";
import { EntryBoundary, Gap } from "./EntryBoundary.tsx";
import { NotesLine } from "./NotesLine.tsx";

const EMPTY_PROCESS_STEPS: readonly ProcessStep[] = [];

/** The live turn's line with no steps to head: working, retrying, or waiting on the card it asked (`waitingForAnswer`). */
export function TurnStatus({ retry, waitingForAnswer = false }: { retry?: RetryStatus; waitingForAnswer?: boolean }) {
  const t = useT();
  if (waitingForAnswer && !retry) return <TurnProcess steps={EMPTY_PROCESS_STEPS} active activeLabel={t("chat.waitingForAnswer")} />;
  if (!retry) return <TurnProcess steps={EMPTY_PROCESS_STEPS} active />;
  return (
    <div role="status">
      <TurnProcess
        steps={EMPTY_PROCESS_STEPS}
        active
        activeLabel={t("chat.retrying", { attempt: retry.attempt, maxAttempts: retry.maxAttempts, delay: retry.delayMs / 1000 })}
      />
      <div {...stylex.props(sharedStyles.note)}>{retry.errorMessage}</div>
    </div>
  );
}

export function CompactionStatus({ gap, overflow }: { gap: number; overflow: boolean }) {
  const t = useT();
  return (
    <>
      <Gap px={gap} />
      <div {...stylex.props(styles.msgAssistant)}>
        <TurnProcess steps={EMPTY_PROCESS_STEPS} active activeLabel={overflow ? t("chat.organizingMemoryOverflow") : t("chat.organizingMemory")} />
      </div>
    </>
  );
}

/** The person's own messages no agent got (`ConversationView.unsent`). */
export function UnsentStatus({
  messages,
  gap,
  onRestore,
  onDismiss,
}: {
  messages: readonly QueuedMessage[];
  gap: number;
  onRestore?: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const title = t("chat.interrupted", { count: messages.length });
  return (
    <>
      <Gap px={gap} />
      <div {...stylex.props(styles.interrupted)} role="status">
        <div {...stylex.props(styles.interruptedHead)}>
          <span {...stylex.props(styles.interruptedTitle)}>
            <Icon icon={IconExclamationTriangle} size={14} className={stylex.props(styles.interruptedIcon).className} />
            {title}
          </span>
          <div {...stylex.props(styles.interruptedActions)}>
            {onRestore && (
              <button type="button" {...stylex.props(styles.interruptedAction)} onClick={onRestore}>
                {t("chat.interruptedRestore")}
              </button>
            )}
            <button type="button" {...stylex.props(styles.interruptedDismiss)} onClick={onDismiss}>
              {t("chat.dismiss")}
            </button>
          </div>
        </div>
        <div {...stylex.props(styles.interruptedList)}>
          {messages.map((message) => (
            <div key={message.id} {...stylex.props(styles.interruptedItem)}>
              {message.text || message.files?.map((file) => file.name).join(", ")}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

export function ExtensionErrorNotice({
  id,
  extensionPath,
  event,
  body,
  fallback,
  gap,
  highlighted,
}: {
  id: string;
  extensionPath?: string;
  event?: string;
  body: string;
  fallback: ReactNode;
  gap?: number;
  highlighted?: boolean;
}) {
  const t = useT();
  const firstLine = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  const clipped = firstLine && firstLine.length > 52 ? `${firstLine.slice(0, 51)}…` : firstLine;
  const label = clipped ? `${t("chat.extensionFailed")} · ${clipped}` : t("chat.extensionFailed");
  const source = [extensionPath, event].filter(Boolean).join(" · ");
  const hasDetails = Boolean(source || body.trim());
  return (
    <EntryBoundary fallback={fallback} gap={gap}>
      <NotesLine label={label} dot="wait" itemId={id} highlighted={highlighted}>
        {hasDetails ? (
          <div {...stylex.props(extStyles.detail)}>
            {source && <div {...stylex.props(extStyles.source)}>{source}</div>}
            {body.trim() && <pre {...stylex.props(extStyles.body)}>{body.trim()}</pre>}
          </div>
        ) : null}
      </NotesLine>
    </EntryBoundary>
  );
}

const extStyles = stylex.create({
  detail: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    minWidth: 0,
  },
  source: {
    fontFamily: typography.mono,
    fontSize: 11.5,
    color: colors.muted,
    overflowWrap: "anywhere",
  },
  body: {
    margin: 0,
    fontFamily: typography.mono,
    fontSize: 11.5,
    lineHeight: 1.5,
    color: colors.text,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
});
