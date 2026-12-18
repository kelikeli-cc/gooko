// An `ask_user` question docked above the composer: the question, numbered choices (or Approve / Decline after a few
// facts), a field for your own words and Skip. 1–9 answer at once, ↑ ↓ move, ↓ from the last choice goes into the
// field, Esc or the chevron folds it to one line. Several questions page with ‹ ›; answered ones stay revisitable
// until the last one is answered and the batch is sent.

import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { IconButton } from "@/components/ui/IconButton";
import {
  IconArrowUp,
  IconCheckmark1,
  IconChevronDownMedium,
  IconChevronLeftMedium,
  IconChevronRightMedium,
  IconPencil,
  IconQuestionmark,
} from "@/icons/central";
import { colors, layout, motion, radii, shadows } from "@/theme/tokens.stylex";
import type { AskDecisionAnswer, AskQuestion } from "../decisions.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";

type Choice = { id: string; title: string; summary?: string; recommended?: boolean; answer: AskDecisionAnswer };

/** The recommended choice, else the first. */
const firstChoice = (card: HTMLElement | null) =>
  card?.querySelector<HTMLElement>("[data-choice][data-recommended]") ?? card?.querySelector<HTMLElement>("[data-choice]");

export function DecisionCard({
  questions,
  answers,
  reveal,
  onDecide,
}: {
  questions: readonly AskQuestion[];
  /** Answers given so far in this batch, by question id. */
  answers: Readonly<Record<string, AskDecisionAnswer>>;
  /** Bumped from elsewhere (the chat's "asked" line): the card unfolds, lights up once and takes the focus. */
  reveal: number;
  onDecide: (questionId: string, answer: AskDecisionAnswer) => void;
}) {
  const t = useT();
  const firstOpen = () =>
    Math.max(
      0,
      questions.findIndex((q) => !(q.id in answers)),
    );
  const [index, setIndex] = useState(firstOpen);
  const [folded, setFolded] = useState(false);
  const [pulse, setPulse] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const foldedRef = useRef<HTMLButtonElement>(null);
  const questionId = useId();

  // An answer moves on to the next open question.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the answers only
  useEffect(() => {
    const q = questions[index];
    if (q && q.id in answers) setIndex(firstOpen());
  }, [answers]);

  const lastReveal = useRef(reveal);
  useEffect(() => {
    if (reveal === lastReveal.current) return;
    lastReveal.current = reveal;
    setFolded(false);
    setPulse(true);
    const id = window.setTimeout(() => setPulse(false), 600);
    requestAnimationFrame(() => firstChoice(card.current)?.focus());
    return () => window.clearTimeout(id);
  }, [reveal]);

  const q = questions[index];
  if (!q) return null;
  const open = questions.filter((x) => !(x.id in answers)).length;

  // Folding or unfolding swaps the controls; the focus moves to what replaces the one pressed.
  const fold = () => {
    setFolded(true);
    requestAnimationFrame(() => foldedRef.current?.focus());
  };
  const unfold = () => {
    setFolded(false);
    requestAnimationFrame(() => firstChoice(card.current)?.focus());
  };

  if (folded) {
    return (
      <div {...stylex.props(styles.card, styles.folded)}>
        <button type="button" ref={foldedRef} {...stylex.props(styles.foldedButton)} onClick={unfold}>
          <Icon icon={IconQuestionmark} size={14} />
          <span {...stylex.props(styles.foldedText)}>{t("decision.waiting", { count: open })}</span>
          <span {...stylex.props(styles.show)}>{t("decision.show")}</span>
        </button>
      </div>
    );
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      fold();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const stops = [...(card.current?.querySelectorAll<HTMLElement>("[data-choice], [data-own]") ?? [])];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const next = stops[at + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys and Esc for the controls inside
    <div ref={card} {...stylex.props(styles.card, pulse && styles.pulse)} onKeyDown={onKeyDown}>
      <div {...stylex.props(styles.head)}>
        <span {...stylex.props(styles.task)}>
          <Icon icon={IconQuestionmark} size={14} />
          <span {...stylex.props(styles.taskText)}>{q.header || t("decision.needsYou")}</span>
          {q.kind === "decision" && q.multiSelect && (
            <>
              <span aria-hidden="true" {...stylex.props(styles.taskSep)}>
                ·
              </span>
              <span {...stylex.props(styles.taskMeta)}>{t("decision.multiSelect")}</span>
            </>
          )}
        </span>
        {questions.length > 1 && (
          <span {...stylex.props(styles.pager)}>
            <IconButton icon={IconChevronLeftMedium} label={t("decision.previous")} size="sm" disabled={index === 0} onClick={() => setIndex(index - 1)} />
            <span {...stylex.props(styles.pagerText)}>{t("decision.of", { index: index + 1, total: questions.length })}</span>
            <IconButton
              icon={IconChevronRightMedium}
              label={t("decision.next")}
              size="sm"
              disabled={index === questions.length - 1}
              onClick={() => setIndex(index + 1)}
            />
          </span>
        )}
        <IconButton icon={IconChevronDownMedium} label={t("decision.later")} size="sm" xstyle={styles.fold} onClick={fold} />
      </div>
      <Question key={q.id} question={q} answer={answers[q.id]} labelId={questionId} onDecide={(a) => onDecide(q.id, a)} />
    </div>
  );
}

function Question({
  question: q,
  answer,
  labelId,
  onDecide,
}: {
  question: AskQuestion;
  answer: AskDecisionAnswer | undefined;
  labelId: string;
  onDecide: (answer: AskDecisionAnswer) => void;
}) {
  const t = useT();
  const given = typeof answer === "object" ? answer : undefined;
  const [own, setOwn] = useState(given?.text ?? "");
  const [picked, setPicked] = useState<string[]>(() => [...(given?.options ?? [])]);
  const choices: Choice[] =
    q.kind === "approval"
      ? [
          { id: "approve", title: t("decision.approve"), answer: "approve" },
          { id: "decline", title: t("decision.decline"), answer: "decline" },
        ]
      : q.options.map((o) => ({ id: o.id, title: o.title, summary: o.summary, recommended: o.recommended, answer: { option: o.id } }));
  const multi = q.kind === "decision" && q.multiSelect;
  const isChosen = (c: Choice) => (multi ? picked.includes(c.id) : typeof c.answer === "string" ? answer === c.answer : given?.option === c.id);

  const choose = (c: Choice) => {
    if (multi) setPicked((cur) => (cur.includes(c.id) ? cur.filter((x) => x !== c.id) : [...cur, c.id]));
    else onDecide(c.answer);
  };
  const submit = () => {
    const text = own.trim();
    if (multi && (picked.length || text)) onDecide({ options: picked, ...(text ? { text } : {}) });
    else if (text) onDecide({ text });
  };

  const onDigit = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
    const n = Number(e.key);
    const c = Number.isInteger(n) && n >= 1 ? choices[n - 1] : undefined;
    if (c) {
      e.preventDefault();
      choose(c);
    }
  };

  const canSend = multi ? picked.length > 0 || own.trim() !== "" : own.trim() !== "";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: number keys pick a choice
    <div {...stylex.props(styles.body)} onKeyDown={onDigit}>
      <div {...stylex.props(styles.prompt)}>
        <p id={labelId} {...stylex.props(styles.question)}>
          {q.question}
        </p>
        {q.context && <p {...stylex.props(styles.context)}>{q.context}</p>}
      </div>
      {q.facts && q.facts.length > 0 && (
        <dl {...stylex.props(styles.facts)}>
          {q.facts.map((f, idx) => (
            <div key={`${f.label}-${idx}`} {...stylex.props(styles.fact)}>
              <dt {...stylex.props(styles.factLabel)}>{f.label}</dt>
              <dd {...stylex.props(styles.factValue)}>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <fieldset aria-labelledby={labelId} {...stylex.props(styles.rows)}>
        {choices.map((c, i) => {
          const chosen = isChosen(c);
          return (
            <button
              key={c.id}
              type="button"
              data-choice=""
              data-recommended={c.recommended || undefined}
              aria-pressed={chosen}
              {...stylex.props(styles.choice)}
              onClick={() => choose(c)}
            >
              <span aria-hidden="true" {...stylex.props(styles.key, chosen ? styles.keyOn : styles.keyIdle)}>
                {chosen ? <Icon icon={IconCheckmark1} size={12} /> : i + 1}
              </span>
              <span {...stylex.props(styles.choiceText)}>
                <span {...stylex.props(styles.choiceTitle)}>
                  {c.title}
                  {c.recommended && <span {...stylex.props(styles.recommended)}>{t("decision.recommended")}</span>}
                </span>
                {c.summary && <span {...stylex.props(styles.summary)}>{c.summary}</span>}
              </span>
            </button>
          );
        })}
        <div {...stylex.props(styles.own)}>
          <span aria-hidden="true" {...stylex.props(styles.ownIcon)}>
            <Icon icon={IconPencil} size={14} />
          </span>
          <input
            data-own=""
            value={own}
            placeholder={t("decision.own")}
            aria-label={t("decision.own")}
            onChange={(e) => setOwn(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                e.preventDefault();
                submit();
              }
            }}
            {...stylex.props(styles.ownInput)}
          />
          {canSend ? (
            <IconButton
              icon={multi ? IconCheckmark1 : IconArrowUp}
              label={multi ? t("decision.confirm") : t("decision.send")}
              size="sm"
              xstyle={styles.send}
              onClick={submit}
            />
          ) : (
            <button
              type="button"
              data-skipped={answer === "skip" || undefined}
              {...stylex.props(styles.skip, answer === "skip" && styles.skipOn)}
              onClick={() => onDecide("skip")}
            >
              {answer === "skip" ? t("decision.skipped") : t("decision.skip")}
            </button>
          )}
        </div>
      </fieldset>
    </div>
  );
}

const styles = stylex.create({
  card: {
    display: "grid",
    gap: 6,
    paddingTop: 12,
    paddingInline: 14,
    paddingBottom: 10,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.composerBorder,
    borderRadius: radii.xl,
    backgroundColor: colors.composerCard,
    boxShadow: shadows.composer,
    transitionProperty: "background-color",
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  pulse: { backgroundColor: `color-mix(in srgb, ${colors.composerCard}, ${colors.ink} 7%)`, transitionDuration: "0s" },
  folded: { paddingBlock: 7, paddingInline: 12, borderRadius: radii.lg },
  foldedButton: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.muted,
    font: "inherit",
    fontSize: 13,
    textAlign: "start",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 4,
  },
  foldedText: { flex: 1, minWidth: 0, color: colors.text },
  show: { color: { default: colors.muted, ":hover": colors.ink } },
  head: { display: "flex", alignItems: "center", gap: 6, height: 24, paddingInline: 2 },
  task: { display: "inline-flex", flex: 1, alignItems: "center", gap: 6, minWidth: 0, color: colors.muted },
  taskText: { overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis", fontSize: 12.5, fontWeight: 500, color: colors.muted },
  taskSep: { flexShrink: 0, fontSize: 12, color: colors.faint },
  taskMeta: { flexShrink: 0, fontSize: 12, fontWeight: 400, color: colors.muted },
  pager: { display: "inline-flex", alignItems: "center", gap: 2 },
  pagerText: { minWidth: 36, textAlign: "center", fontSize: 12, color: colors.muted, fontVariantNumeric: "tabular-nums" },
  fold: { borderRadius: radii.pill },
  body: { display: "grid", gap: 6 },
  prompt: { display: "grid", gap: 4, paddingTop: 2, paddingInline: 2, paddingBottom: 4 },
  question: { margin: 0, fontSize: 14, fontWeight: 500, lineHeight: 1.48, color: colors.ink },
  context: { margin: 0, fontSize: 12.5, fontWeight: 400, lineHeight: 1.5, color: colors.muted },
  facts: {
    display: "grid",
    gridTemplateColumns: "minmax(52px, max-content) minmax(0, 1fr)",
    columnGap: 12,
    rowGap: 4,
    margin: 0,
    marginBottom: 4,
    paddingBlock: 7,
    paddingInline: 10,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
  },
  fact: { display: "contents", fontSize: 12.5, lineHeight: "19px" },
  factLabel: { maxWidth: 120, overflowWrap: "anywhere", fontSize: 12.5, lineHeight: "19px", color: colors.muted },
  factValue: { margin: 0, minWidth: 0, overflowWrap: "anywhere", fontSize: 12.5, lineHeight: "19px", color: colors.text },
  rows: { display: "grid", gap: 2, minWidth: 0, margin: 0, padding: 0, borderWidth: 0 },
  choice: {
    display: "flex",
    alignItems: "flex-start",
    gap: 10,
    minHeight: 36,
    paddingTop: 7,
    paddingRight: 8,
    paddingBottom: 7,
    paddingLeft: 6,
    borderWidth: 0,
    borderRadius: radii.sm,
    backgroundColor: { default: "transparent", ":hover": colors.hover, ":active": colors.select, ":focus-visible": colors.hover },
    color: colors.ink,
    font: "inherit",
    textAlign: "start",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
  },
  key: {
    display: "grid",
    flex: "none",
    placeItems: "center",
    width: 20,
    height: 20,
    marginTop: 1,
    borderRadius: radii.xs,
    fontSize: 11.5,
    fontVariantNumeric: "tabular-nums",
    transitionProperty: "background-color, color",
    transitionDuration: motion.fast,
  },
  keyIdle: { backgroundColor: colors.tray, boxShadow: `inset 0 0 0 0.5px ${colors.line}`, color: colors.muted },
  keyOn: { backgroundColor: colors.button, color: colors.onButton },
  choiceText: { display: "grid", flex: 1, minWidth: 0 },
  choiceTitle: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 500, lineHeight: "20px", color: colors.ink },
  recommended: { paddingInline: 6, borderRadius: radii.xs, backgroundColor: colors.tray, fontSize: 11.5, lineHeight: "18px", color: colors.muted },
  summary: { marginTop: 1, fontSize: 12.5, lineHeight: 1.45, color: colors.muted, overflowWrap: "anywhere" },
  own: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    minHeight: 36,
    paddingTop: 4,
    paddingRight: 4,
    paddingBottom: 4,
    paddingLeft: 6,
    borderRadius: radii.sm,
    // The field inside draws no outline; the row carries the visible focus ring.
    backgroundColor: { default: "transparent", ":focus-within": colors.hover },
    outline: { default: "none", ":focus-within": `2px solid ${colors.focus}` },
    outlineOffset: -2,
    transitionProperty: "background-color",
    transitionDuration: motion.fast,
  },
  ownIcon: { display: "grid", flex: "none", placeItems: "center", width: 20, height: 20, color: colors.muted },
  ownInput: {
    flex: 1,
    minWidth: 0,
    height: 28,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.ink,
    font: "inherit",
    fontSize: 13,
    outline: "none",
    "::placeholder": { color: colors.muted },
  },
  send: {
    borderRadius: radii.pill,
    backgroundColor: { default: colors.button, ":hover": colors.buttonHover },
    color: { default: colors.onButton, ":hover": colors.onButton },
  },
  skip: {
    display: "inline-flex",
    flex: "none",
    alignItems: "center",
    height: 24,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: radii.pill,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    boxShadow: `inset 0 0 0 0.5px ${colors.lineStrong}`,
    color: { default: colors.text, ":hover": colors.ink },
    font: "inherit",
    fontSize: 12,
    fontWeight: 500,
    whiteSpace: "nowrap",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    transitionProperty: "background-color, color",
    transitionDuration: motion.fast,
  },
  skipOn: { backgroundColor: { default: colors.select, ":hover": colors.select }, color: colors.ink },
});
