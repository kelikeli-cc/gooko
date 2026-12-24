// Hover preview cards for conversation receipts (memory/profile diffs) and historical `ask_user` decisions.
import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef } from "react";
import { withClass } from "@/components/ui/sx";
import { IconCheckmark2, IconClock, IconCmd, IconFolder1, IconPencil, IconQuestionmark, IconSettingsSliderHor } from "@/icons/central";
import { mergeStylexClass, sharedStyles } from "@/theme/shared.styles";
import type { GookoClient } from "../../client.ts";
import { Markdown } from "../../components/Markdown.tsx";
import { type AnsweredItem, type AskQuestion, isSkippedAnswer, readAnswer } from "../../decisions.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { MaintenanceReceipt } from "../../receipts.ts";
import { conversationStyles as styles } from "./conversation.styles.ts";

export function receiptIcon(kind: MaintenanceReceipt["kind"]) {
  switch (kind) {
    case "profile":
      return IconSettingsSliderHor;
    case "project":
      return IconFolder1;
    case "action":
    case "action-delete":
      return IconCmd;
    case "schedule":
    case "schedule-delete":
      return IconClock;
    default:
      return IconPencil;
  }
}

/** Hover preview for memory / profile receipts showing the exact Markdown or diff written in that turn. */
export function ReceiptPreviewContent({ receipt, client }: { receipt: MaintenanceReceipt; client: GookoClient }) {
  const preview = receipt.preview;
  if (!preview) return null;
  return (
    <div {...stylex.props(styles.receiptPreview)}>
      <div {...stylex.props(styles.receiptPreviewHead)}>
        <span {...stylex.props(styles.receiptPreviewPath)}>
          <Icon icon={receiptIcon(receipt.kind)} size={12} className={stylex.props(styles.receiptPreviewPathIcon).className} />
          <span {...stylex.props(sharedStyles.mono, styles.receiptPreviewPathText)}>{receipt.target}</span>
        </span>
        {receipt.detail && <span {...stylex.props(styles.receiptPreviewMeta)}>{receipt.detail}</span>}
      </div>
      <div {...stylex.props(styles.receiptPreviewBody)}>
        {preview.mode === "write" && preview.content ? (
          <div {...mergeStylexClass("gooko-prose gooko-prose--compact", stylex.props(styles.receiptPreviewProse))}>
            <Markdown client={client} disableLinkPreview document>
              {preview.content}
            </Markdown>
          </div>
        ) : preview.changes && preview.changes.length > 0 ? (
          <div {...stylex.props(styles.receiptPreviewDiffs)}>
            {preview.changes.map((chunk, idx) => (
              <div key={idx} {...stylex.props(styles.receiptPreviewChunk)}>
                {chunk.removed?.split("\n").map((line, lIdx) => (
                  <div key={`r-${lIdx}`} {...stylex.props(styles.receiptPreviewLine, styles.receiptPreviewLineDel)}>
                    <span {...stylex.props(styles.receiptPreviewSign, styles.receiptPreviewSignDel)} aria-hidden="true">
                      −
                    </span>
                    <span>{line || " "}</span>
                  </div>
                ))}
                {chunk.added?.split("\n").map((line, lIdx) => (
                  <div key={`a-${lIdx}`} {...stylex.props(styles.receiptPreviewLine, styles.receiptPreviewLineAdd)}>
                    <span {...stylex.props(styles.receiptPreviewSign, styles.receiptPreviewSignAdd)} aria-hidden="true">
                      +
                    </span>
                    <span>{line || " "}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** What was answered to a question. */
export const answerTo = (question: AskQuestion, answers: readonly AnsweredItem[] | undefined): AnsweredItem | undefined =>
  answers?.find((a) => a.question === question.question) ?? (question.header ? answers?.find((a) => a.header === question.header) : undefined);

/** Lightweight, borderless typographic hover preview for historical `ask_user` pills. */
export function AskPreviewContent({ questions, answers }: { questions: readonly AskQuestion[]; answers?: readonly AnsweredItem[] }) {
  const t = useT();
  const multi = questions.length > 1;
  return (
    <div {...stylex.props(styles.askPreview)}>
      {questions.map((q, qIdx) => {
        const matchedAnswer = answerTo(q, answers);
        const skipped = matchedAnswer ? isSkippedAnswer(matchedAnswer) : false;
        const options =
          q.kind === "approval"
            ? [
                { id: "approve", title: t("decision.approve"), recommended: undefined },
                { id: "decline", title: t("decision.decline"), recommended: undefined },
              ]
            : q.options;
        const { picked: selectedParts, rest: customText } =
          matchedAnswer && !skipped ? readAnswer(matchedAnswer.answer, options, t("common.listJoin")) : { picked: [], rest: "" };
        const dimUnselected = Boolean(matchedAnswer);
        const eyebrow = q.header || (multi ? t("decision.of", { index: qIdx + 1, total: questions.length }) : undefined);
        return (
          <div key={q.id} {...stylex.props(styles.askPreviewItem, qIdx > 0 && styles.askPreviewItemDivided)}>
            {eyebrow && (
              <div {...stylex.props(styles.askPreviewEyebrow)}>
                <span>{eyebrow}</span>
                {multi && q.header && <span {...stylex.props(styles.askPreviewCount)}>{t("decision.of", { index: qIdx + 1, total: questions.length })}</span>}
              </div>
            )}
            <div {...stylex.props(styles.askPreviewQ)}>{q.question}</div>
            {q.context && <div {...stylex.props(styles.askPreviewContext)}>{q.context}</div>}
            {q.facts && q.facts.length > 0 && (
              <dl {...stylex.props(styles.askPreviewFacts)}>
                {q.facts.map((f, idx) => (
                  <div key={idx} {...stylex.props(styles.askPreviewFact)}>
                    <dt {...stylex.props(styles.askPreviewFactDt)}>{f.label}</dt>
                    <dd {...stylex.props(styles.askPreviewFactDd)}>{f.value}</dd>
                  </div>
                ))}
              </dl>
            )}
            {options.length > 0 && (
              <ul {...stylex.props(styles.askPreviewOptions)}>
                {options.map((opt) => {
                  const selected = selectedParts.includes(opt.title);
                  return (
                    <li
                      key={opt.id}
                      {...stylex.props(styles.askPreviewOpt, dimUnselected && !selected && styles.askPreviewOptDim, selected && styles.askPreviewOptSelected)}
                      data-selected={selected ? "true" : undefined}
                      data-dim={dimUnselected && !selected ? "true" : undefined}
                    >
                      <span {...stylex.props(styles.askPreviewMarker, selected && styles.askPreviewMarkerSelected)} aria-hidden="true">
                        {selected ? <Icon icon={IconCheckmark2} size={12} /> : "·"}
                      </span>
                      <span {...stylex.props(styles.askPreviewOptTitle)}>{opt.title}</span>
                      {!matchedAnswer && opt.recommended && <span {...stylex.props(styles.askPreviewRec)}>{t("decision.recommended")}</span>}
                    </li>
                  );
                })}
              </ul>
            )}
            {matchedAnswer && skipped && (
              <div {...stylex.props(styles.askPreviewSkipped)}>
                <span {...stylex.props(styles.askPreviewSkippedMarker)} aria-hidden="true">
                  —
                </span>
                <span>{matchedAnswer.answer}</span>
              </div>
            )}
            {matchedAnswer && !skipped && customText && (
              <div {...stylex.props(styles.askPreviewAnswer)}>
                <span {...stylex.props(styles.askPreviewAnswerIcon)} aria-hidden="true">
                  <Icon icon={IconCheckmark2} size={12} />
                </span>
                <span {...stylex.props(styles.askPreviewOptTitle)}>{customText}</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Quiet inline receipt card shown inside an assistant turn once the person answered its `ask_user` card. */
export function DecisionReceiptCard({
  answers,
  hoverable,
  className,
  ref,
  ...rest
}: { answers: readonly AnsweredItem[]; hoverable?: boolean } & Omit<ComponentPropsWithRef<"div">, "children" | "style">) {
  const t = useT();
  const allSkipped = answers.length > 0 && answers.every(isSkippedAnswer);
  if (allSkipped) {
    const first = answers[0]!;
    const label =
      answers.length === 1 ? t("decision.skippedSingle", { summary: first.header || first.question }) : t("decision.skippedCount", { count: answers.length });
    return (
      <div
        ref={ref}
        tabIndex={hoverable ? 0 : undefined}
        {...rest}
        {...withClass(className, stylex.props(styles.receiptPill, hoverable && styles.receiptPillPreview, styles.decisionSkippedPill))}
      >
        <Icon icon={IconQuestionmark} size={12} className={stylex.props(styles.receiptPillIcon).className} />
        <span {...stylex.props(styles.receiptPillText)}>{label}</span>
      </div>
    );
  }
  if (answers.length === 1) {
    const item = answers[0]!;
    return (
      <div
        ref={ref}
        tabIndex={hoverable ? 0 : undefined}
        {...rest}
        {...withClass(className, stylex.props(styles.decisionReceipt, hoverable && styles.decisionReceiptHoverable))}
      >
        <div {...stylex.props(styles.decisionReceiptLine)}>
          <span {...stylex.props(styles.decisionReceiptIconBox)} aria-hidden="true">
            <Icon icon={IconQuestionmark} size={13} className={stylex.props(styles.decisionReceiptIcon).className} />
          </span>
          <span {...stylex.props(styles.decisionReceiptPair)}>
            <span {...stylex.props(styles.decisionReceiptTopic)}>{item.header || item.question}</span>
            <span {...stylex.props(styles.decisionReceiptValue)}>{item.answer}</span>
          </span>
        </div>
      </div>
    );
  }
  return (
    <div
      ref={ref}
      tabIndex={hoverable ? 0 : undefined}
      {...rest}
      {...withClass(className, stylex.props(styles.decisionReceipt, styles.decisionReceiptMulti, hoverable && styles.decisionReceiptHoverable))}
    >
      <div {...stylex.props(styles.decisionReceiptLine)}>
        <span {...stylex.props(styles.decisionReceiptIconBox)} aria-hidden="true">
          <Icon icon={IconQuestionmark} size={13} className={stylex.props(styles.decisionReceiptIcon).className} />
        </span>
        <span {...stylex.props(styles.decisionReceiptHead)}>{t("decision.confirmedCount", { count: answers.length })}</span>
      </div>
      <dl {...stylex.props(styles.decisionReceiptList)}>
        {answers.map((item, idx) => {
          const skipped = isSkippedAnswer(item);
          return (
            <div key={idx} {...stylex.props(styles.decisionReceiptRow)}>
              <dt {...stylex.props(styles.decisionReceiptDt)}>{item.header || item.question}</dt>
              <dd {...stylex.props(styles.decisionReceiptDd, skipped && styles.decisionReceiptDdSkipped)}>{item.answer}</dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
