// The card of what waits to be started: what was noticed and why now, how it would be gone about, where it was seen, and
// the answers a person has (start it, or say no and why; what they asked to note themselves is only taken off).
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { DropdownMenu } from "@/components/ui/Menu";
import { colors } from "@/theme/tokens.stylex";
import type { SuggestionInfo } from "../../../../../src/protocol.ts";
import { useT } from "../../i18n.ts";
import { linkLabel } from "./taskGroups.ts";
import type { DismissReason } from "./taskText.ts";

export function SuggestionCardDialog({
  suggestion,
  where,
  busy,
  onClose,
  onStart,
  onDismiss,
}: {
  /** The suggestion shown; none closes the card. */
  readonly suggestion?: SuggestionInfo;
  /** Its project, or whose list it would go on. */
  readonly where?: string;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onStart: (suggestion: SuggestionInfo) => void;
  readonly onDismiss: (suggestion: SuggestionInfo, reason?: DismissReason) => void;
}) {
  const t = useT();
  // The last one shown stays while the card closes, so it does not empty on its way out.
  const [kept, setKept] = useState(suggestion);
  if (suggestion && suggestion !== kept) setKept(suggestion);
  const shown = suggestion ?? kept;
  if (!shown) return null;
  const part = (label: string, text?: string) =>
    text ? (
      <section {...stylex.props(styles.part)}>
        <h4 {...stylex.props(styles.label)}>{label}</h4>
        <p dir="auto" {...stylex.props(styles.text)}>
          {text}
        </p>
      </section>
    ) : null;
  return (
    <Dialog
      open={Boolean(suggestion)}
      onOpenChange={(open) => !open && onClose()}
      title={shown.title}
      description={where}
      size="md"
      closeLabel={t("common.close")}
      footer={
        <>
          {shown.asked ? (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                onClose();
                onDismiss(shown);
              }}
            >
              {t("tasks.suggestion.remove")}
            </Button>
          ) : (
            <DropdownMenu
              aria-label={t("tasks.suggestion.dismiss")}
              side="top"
              disabled={busy}
              items={(["irrelevant", "handled", "later"] as const).map((reason) => ({
                label: t(`tasks.suggestion.${reason}`),
                onSelect: () => {
                  onClose();
                  onDismiss(shown, reason);
                },
              }))}
              trigger={({ triggerProps }) => (
                <Button {...triggerProps} variant="ghost">
                  {t("tasks.suggestion.dismiss")}
                </Button>
              )}
            />
          )}
          <Button data-autofocus="" loading={busy} onClick={() => onStart(shown)}>
            {t("tasks.suggestion.start")}
          </Button>
        </>
      }
    >
      <div {...stylex.props(styles.body)}>
        {/* Why now leads, under the title, with no heading of its own. */}
        {shown.why && (
          <p dir="auto" {...stylex.props(styles.lead)}>
            {shown.why}
          </p>
        )}
        {part(t("tasks.suggestion.noticed"), shown.noticed)}
        {part(t("tasks.suggestion.plan"), shown.plan)}
        {shown.sourceLink && (
          <section {...stylex.props(styles.part)}>
            <h4 {...stylex.props(styles.label)}>{t("tasks.suggestion.source")}</h4>
            <a href={shown.sourceLink} title={shown.sourceLink} target="_blank" rel="noopener noreferrer" dir="auto" {...stylex.props(styles.link)}>
              {linkLabel(shown.sourceLink)}
            </a>
          </section>
        )}
      </div>
    </Dialog>
  );
}

const styles = stylex.create({
  body: { display: "grid", gap: 14 },
  lead: { margin: 0, color: colors.ink, fontSize: 13, lineHeight: "20px", overflowWrap: "anywhere" },
  part: { display: "grid", gap: 2 },
  label: { margin: 0, color: colors.muted, fontSize: 12, fontWeight: 500, lineHeight: "16px" },
  text: { margin: 0, color: colors.text, fontSize: 13, lineHeight: "20px", overflowWrap: "anywhere", whiteSpace: "pre-wrap" },
  link: { color: colors.link, fontSize: 13, lineHeight: "20px", overflowWrap: "anywhere", textDecorationLine: { default: "none", ":hover": "underline" } },
});
