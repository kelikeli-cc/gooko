// Pure single-call normalizer for `ask_user` tool parameters (zero-Node, shared by server tool handler & Desktop hover preview).
import type { PendingDecisionFact, PendingDecisionOption, PendingDecisionQuestion } from "../protocol.ts";
import { safeSlice } from "./message-format.ts";

export interface RawToolCallLike {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly arguments?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function cleanText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? safeSlice(trimmed, 0, maxLen) : undefined;
}

/** The longest value of a fact in a question an assistant asks. */
const FACT_CHARS = 240;
/** In what the server asks before it acts (src/conversation-asks.ts), which shows what will be sent or changed. */
export const CONFIRMATION_FACT_CHARS = 1_000;

/** Normalizes 0–4 validated structured questions for one `ask_user` call id. */
export function normalizeAskQuestions(callId: string, rawList: readonly unknown[], factChars = FACT_CHARS): PendingDecisionQuestion[] {
  if (!callId.trim()) return [];
  const out: PendingDecisionQuestion[] = [];
  for (let i = 0; i < rawList.length && out.length < 4; i++) {
    const item = asRecord(rawList[i]);
    if (!item) continue;
    const question = cleanText(item.question, 400);
    if (!question) continue;
    const header = cleanText(item.header ?? item.task, 40);
    const rawContext = cleanText(item.context, 360);
    const context = rawContext && rawContext !== question ? rawContext : undefined;
    const kind: "decision" | "approval" = item.kind === "approval" ? "approval" : "decision";
    const multiSelect = kind === "decision" && item.multiSelect === true;

    const rawFacts = Array.isArray(item.facts) ? item.facts : [];
    const facts: PendingDecisionFact[] = [];
    for (const rawFact of rawFacts) {
      if (facts.length >= 3) break;
      const f = asRecord(rawFact);
      const label = cleanText(f?.label, 48);
      const value = cleanText(f?.value, factChars);
      if (label && value) facts.push({ label, value });
    }

    const rawOptions = Array.isArray(item.options) ? item.options : [];
    const options: PendingDecisionOption[] = [];
    let hasRecommended = false;
    for (const rawOpt of rawOptions) {
      if (options.length >= 5) break;
      const o = asRecord(rawOpt);
      const title = cleanText(o?.label ?? o?.title, 120);
      if (!title) continue;
      const summary = cleanText(o?.description ?? o?.summary, 240);
      const recommended = o?.recommended === true && !hasRecommended ? true : undefined;
      if (recommended) hasRecommended = true;
      options.push({
        id: `opt-${options.length}`,
        title,
        ...(summary ? { summary } : {}),
        ...(recommended ? { recommended } : {}),
      });
    }

    if (kind === "decision" && options.length < 2) continue;

    out.push({
      id: `${callId}:${out.length}`,
      callId,
      index: out.length,
      ...(header ? { header } : {}),
      question,
      ...(context ? { context } : {}),
      kind,
      multiSelect,
      options,
      ...(facts.length > 0 ? { facts } : {}),
    });
  }
  return out;
}

/** Extracts 0–4 validated structured questions from a single historical `ask_user` tool call. */
export function extractAskQuestionsFromCall(call: RawToolCallLike): PendingDecisionQuestion[] {
  if (call.name !== "ask_user" || typeof call.id !== "string" || !call.id) return [];
  const args = asRecord(call.arguments);
  const rawList = Array.isArray(args?.questions) ? args.questions : [];
  return normalizeAskQuestions(call.id, rawList);
}
