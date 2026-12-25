// The row under a reply: copy, quote, the time and, for an earlier reply, the button that opens its steps under it.
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { FoldChevron } from "@/components/ui/Fold";
import { conversationStyles as styles } from "./conversation.styles.ts";

export function TurnFooter({ latest, overSteps, open, children }: { latest: boolean; overSteps: boolean; open: boolean; children: ReactNode }) {
  return (
    <div
      {...stylex.props(
        latest ? styles.msgAssistantFooterLatest : styles.msgAssistantFooterEarlier,
        overSteps && styles.msgAssistantFooterOverSteps,
        open && styles.msgAssistantFooterOpen,
      )}
    >
      {children}
    </div>
  );
}

/** `inStrip`: among the marks of what the turn did, which show at rest: it shows on hover by itself. */
export function StepsButton({ label, open, inStrip, onToggle }: { label: string; open: boolean; inStrip: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      {...stylex.props(styles.msgSteps, inStrip && styles.msgStepsInStrip, open && styles.msgStepsOpen)}
      aria-expanded={open}
      onClick={onToggle}
    >
      {label}
      <FoldChevron open={open} />
    </button>
  );
}
