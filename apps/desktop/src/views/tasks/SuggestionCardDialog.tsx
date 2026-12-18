// A suggestion's card: what was noticed and why now, how it would be gone about, where it was seen, and the three
// answers a person has (add it as a task, start it now, say no and why).
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { DropdownMenu } from "@/components/ui/Menu";
import { colors } from "@/theme/tokens.stylex";
import type { SuggestionInfo } from "../../../../../src/protocol.ts";
import { useT } from "../../i18n.ts";
import { linkLabel } from "./taskGroups.ts";

export type DismissReason = "irrelevant" | "handled" | "later";

export function SuggestionCardDialog({
  suggestion,
  listName,
  onClose,
  onAccept,
  onDismiss,
}: {
  /** The suggestion shown; none closes the card. */
  readonly suggestion?: SuggestionInfo;
  readonly listName: (list: string) => string;
  readonly onClose: () => void;
  /** Resolves to why it was refused, or to nothing when it was taken. */
  readonly onAccept: (suggestion: SuggestionInfo, start: boolean) => Promise<string | undefined>;
  readonly onDismiss: (suggestion: SuggestionInfo, reason: DismissReason) => void;
}) {
  const t = useT();
  // The last one shown stays while the card closes, so it does not empty on its way out.
  const [kept, setKept] = useState(suggestion);
  if (suggestion && suggestion !== kept) setKept(suggestion);
  const [busy, setBusy] = useState<"add" | "start">();
  const [error, setError] = useState("");
  const id = suggestion?.id;
  const current = useRef(id);
  // Another suggestion, or none: what was under way and what went wrong belong to the one before.
  useEffect(() => {
    current.current = id;
    setBusy(undefined);
    setError("");
  }, [id]);
  const shown = suggestion ?? kept;
  if (!shown) return null;
  const accept = async (start: boolean) => {
    setBusy(start ? "start" : "add");
    setError("");
    const refused = await onAccept(shown, start);
    // The card may show another one by now: that one is left alone.
    if (current.current !== shown.id) return;
    setBusy(undefined);
    if (refused) setError(refused);
    else onClose();
  };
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
      description={listName(shown.list)}
      size="md"
      error={error}
      closeLabel={t("common.close")}
      footer={
        <>
          <DropdownMenu
            aria-label={t("tasks.suggestion.dismiss")}
            side="top"
            disabled={Boolean(busy)}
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
          <Button variant="secondary" loading={busy === "start"} disabled={busy === "add"} onClick={() => void accept(true)}>
            {t("tasks.suggestion.start")}
          </Button>
          <Button loading={busy === "add"} disabled={busy === "start"} onClick={() => void accept(false)}>
            {t("tasks.suggestion.add")}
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
