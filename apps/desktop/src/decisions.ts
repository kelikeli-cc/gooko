// Pure helpers for structured `ask_user` decision cards and answer descriptions.
// Kept DOM- and CSS-free so Node unit tests can import it directly.
import type { AnswerItem, PendingDecisionFact, PendingDecisionQuestion, PendingUpdateCard } from "../../../src/protocol.ts";

export type AskFact = PendingDecisionFact;
export type AskQuestion = PendingDecisionQuestion;
export type AnsweredItem = AnswerItem;

export interface PendingDecisionBatch {
  readonly callId: string;
  readonly questions: readonly AskQuestion[];
  /** Set for a `request_update` card: approving it confirms this server-side request before the answer is sent. */
  readonly updateRequest?: string;
}

export interface UpdateCardLabels {
  readonly header: string;
  readonly question: string;
  readonly current: string;
  readonly target: string;
  readonly commits: (count: number) => string;
  readonly commitsLabel: string;
}

const shortSha = (value: unknown) => (typeof value === "string" ? value.slice(0, 9) : "");

/** Localizes a server-sent `PendingUpdateCard` into a docked approval batch in the window's current UI language. */
export function formatUpdateDecisionCard(callId: string, update: PendingUpdateCard, labels: UpdateCardLabels): PendingDecisionBatch {
  const facts: AskFact[] = [
    { label: labels.current, value: shortSha(update.from) },
    { label: labels.target, value: `${shortSha(update.to)}${update.source ? ` (${update.source})` : ""}` },
    { label: labels.commitsLabel, value: `${labels.commits(update.behind)}${update.subject ? ` · ${update.subject}` : ""}` },
  ];
  return {
    callId,
    updateRequest: update.request,
    questions: [
      { id: `${callId}:0`, callId, index: 0, header: labels.header, question: labels.question, kind: "approval", multiSelect: false, options: [], facts },
    ],
  };
}

export type AskDecisionAnswer = { readonly option?: string; readonly options?: readonly string[]; readonly text?: string } | "approve" | "decline" | "skip";

/** Whether a recorded decision answer represents a skipped question (normalized on the server in protocol v11). */
export function isSkippedAnswer(item: Pick<AnsweredItem, "answer" | "skipped">): boolean {
  return item.skipped === true;
}

/** The answer words in the interface's language, and what joins the parts of one answer (", ", "、": `common.listJoin`). */
export interface DecisionLabels {
  readonly approve: string;
  readonly decline: string;
  readonly skip: string;
  readonly join: string;
}

/** The joiners answers have been written with, in every language so far: an answer is read back whatever the language now. */
const JOINERS = [", ", "、"];

/**
 * An answer as describeDecisionAnswer writes it: the chosen titles first, then any free text, joined by "、", ", " or
 * `join` (the interface language's). Read from the front, longest title first, so a title holding ", " and free text
 * holding a joiner stay whole.
 */
export function readAnswer(answer: string, options: readonly { readonly title: string }[], join?: string): { picked: string[]; rest: string } {
  const titles = options.map((o) => o.title).sort((a, b) => b.length - a.length);
  const joiners = join && !JOINERS.includes(join) ? [...JOINERS, join] : JOINERS;
  const picked: string[] = [];
  let text = answer.trim();
  for (;;) {
    const title = titles.find((t) => !picked.includes(t) && (text === t || joiners.some((j) => text.startsWith(`${t}${j}`))));
    if (!title) break;
    picked.push(title);
    text = text.slice(title.length);
    const joiner = joiners.find((j) => text.startsWith(j));
    if (joiner) text = text.slice(joiner.length);
  }
  return { picked, rest: text.trim() };
}

/** Formats a single `DecisionAnswer` into concise human-readable text. */
export function describeDecisionAnswer(question: AskQuestion, answer: AskDecisionAnswer, labels: DecisionLabels): string {
  if (answer === "approve") return labels.approve;
  if (answer === "decline") return labels.decline;
  if (answer === "skip") return labels.skip;
  const parts: string[] = [];
  if (answer.options && answer.options.length > 0) {
    for (const id of answer.options) {
      const found = question.options.find((o) => o.id === id);
      parts.push(found ? found.title : id);
    }
  } else if (answer.option) {
    const found = question.options.find((o) => o.id === answer.option);
    parts.push(found ? found.title : answer.option);
  }
  const extra = answer.text?.trim();
  if (extra) parts.push(extra);
  return parts.join(labels.join);
}

/** Builds structured `AnswerItem[]` for the wire `answer` command (the server formats model-facing text, D11). */
export function buildAnswerItems(
  pairs: readonly { readonly question: AskQuestion; readonly answer: AskDecisionAnswer }[],
  labels: DecisionLabels,
): AnsweredItem[] {
  return pairs
    .map(({ question, answer }) => ({
      ...(question.header ? { header: question.header } : {}),
      question: question.question,
      answer: describeDecisionAnswer(question, answer, labels),
      skipped: answer === "skip",
    }))
    .filter((it) => it.answer.length > 0);
}
