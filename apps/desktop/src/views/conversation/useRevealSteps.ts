// A jump (⌘F, ⌘K) to a tool call: its steps are folded away, so they open, as a long user message opens when jumped
// to (CollapsibleUserBubble). Only the groups with that message's calls, and only on the jump: closing them stays.
import { useEffect, useRef } from "react";
import type { AssistantPart } from "../../../../../src/protocol.ts";

interface RevealEntry {
  readonly seq?: number;
  readonly parts?: readonly AssistantPart[];
}

interface RevealSegment {
  readonly kind: string;
  readonly key: string;
  readonly steps?: readonly { readonly key: string }[];
}

/** The groups to open for a jump to `seq`: the process segments holding its tool calls (and the folded turn). */
export function revealKeys(entries: readonly RevealEntry[], segments: readonly RevealSegment[], folded: boolean, seq: number): string[] {
  const parts = entries.find((entry) => entry.seq === seq)?.parts;
  const calls = new Set(parts ? parts.flatMap((part) => (part.type === "tool_call" ? [part.callId] : [])) : []);
  if (calls.size === 0) return [];
  const keys = segments.filter((seg) => seg.kind === "process" && seg.steps?.some((step) => calls.has(step.key))).map((seg) => seg.key);
  return keys.length > 0 && folded ? [...keys, "__turn"] : keys;
}

export function useRevealSteps(
  seq: number | undefined,
  entries: readonly RevealEntry[],
  segments: readonly RevealSegment[],
  folded: boolean,
  setOpen: (key: string) => (open: boolean) => void,
): void {
  const latest = useRef({ entries, segments, folded, setOpen });
  latest.current = { entries, segments, folded, setOpen };
  useEffect(() => {
    if (seq === undefined) return;
    const { entries, segments, folded, setOpen } = latest.current;
    for (const key of revealKeys(entries, segments, folded, seq)) setOpen(key)(true);
  }, [seq]);
}
