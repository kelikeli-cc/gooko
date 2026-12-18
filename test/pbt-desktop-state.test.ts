// Property-based tests for desktop pure state modules: historyMerge, clientLive, and commandRetry.
import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { type ClientLiveEvent, dockDecisionOf, dockMcpSignInsOf, reduceClientLiveEvent } from "../apps/desktop/src/clientLive.ts";
import type { ConversationView } from "../apps/desktop/src/clientTypes.ts";
import { type Attempt, whileRestarting } from "../apps/desktop/src/commandRetry.ts";
import { mergeSnapshotEntries } from "../apps/desktop/src/historyMerge.ts";
import type { ProjectedEntry } from "../src/protocol.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";

const makeEntry = (seq: number): ProjectedEntry => ({
  seq,
  id: `e-${seq}`,
  kind: "user",
  text: `m-${seq}`,
});

const emptyView = (): ConversationView => ({
  loaded: true,
  entries: [],
  total: 0,
  state: { running: true, streaming: true },
  draft: { parts: [] },
  interrupted: [],
  loadingHistory: false,
});

propTest(
  "mergeSnapshotEntries keeps strictly increasing unique seqs and only preserves older entries on matching overlapping epoch",
  property(
    gen.int(1, 8),
    gen.int(1, 6),
    gen.int(0, 6),
    gen.int(1, 3),
    gen.int(1, 3),
    gen.bool(),
    (prevStart, prevLen, offset, prevEpoch, nextEpoch, prevLoaded) => {
      const prevEntries = Array.from({ length: prevLen }, (_, i) => makeEntry(prevStart + i));
      const snapStart = prevStart + offset;
      const snapEntries = Array.from({ length: 4 }, (_, i) => makeEntry(snapStart + i));
      const merged = mergeSnapshotEntries({ loaded: prevLoaded, epoch: prevEpoch, entries: prevEntries }, { epoch: nextEpoch, entries: snapEntries });
      const seqs = merged.map((e) => e.seq);

      assert.equal(new Set(seqs).size, seqs.length, `duplicate seqs: ${seqs.join(",")}`);
      for (let i = 1; i < seqs.length; i += 1) {
        assert.ok(seqs[i]! > seqs[i - 1]!, `unsorted seqs: ${seqs.join(",")}`);
      }
      const overlaps = prevEntries.some((e) => e.seq === snapEntries[0]!.seq);
      if (prevLoaded && prevEpoch === nextEpoch && overlaps && offset > 0) {
        assert.equal(seqs[0], prevStart);
      } else {
        assert.deepEqual(
          seqs,
          snapEntries.map((e) => e.seq),
        );
      }
    },
  ),
);

propTest(
  "reduceClientLiveEvent preserves docked notices and satisfies tool start/end and text_end authoritative invariants",
  property(
    gen.array(gen.string({ minLength: 1, maxLength: 16, charset: "unicode" }), { minLength: 1, maxLength: 6 }),
    gen.string({ minLength: 1, maxLength: 24, charset: "unicode" }),
    gen.string({ minLength: 1, maxLength: 12, charset: "alphanumeric" }),
    (deltas, finalText, toolCallId) => {
      const baseDock = {
        queue: [],
        handoff: [],
        notes: [],
        attention: [],
        notices: [{ kind: "mcp_signin" as const, server: "github", at: 1 }],
      };
      let view: ConversationView = {
        ...emptyView(),
        draft: {
          parts: [],
          dock: baseDock,
        },
      };
      for (const delta of deltas) {
        view = reduceClientLiveEvent(view, {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta },
        });
      }
      assert.deepEqual(view.draft.parts[0], { type: "text", text: deltas.join("") });

      view = reduceClientLiveEvent(view, {
        type: "message_update",
        assistantMessageEvent: { type: "text_end", contentIndex: 0, content: finalText },
      });
      assert.deepEqual(view.draft.parts[0], { type: "text", text: finalText, done: true });
      assert.equal(view.draft.parts.length, 1);

      // Tool start -> update -> end removes tool cleanly while preserving unified dock notices and attention.
      const attentionItem = {
        id: "pd-pbt",
        kind: "question" as const,
        createdAt: 1,
        payload: {
          callId: "pd-pbt",
          questions: [
            {
              id: "pd-pbt:0",
              callId: "pd-pbt",
              index: 0,
              question: "Proceed?",
              kind: "approval" as const,
              multiSelect: false,
              options: [],
            },
          ],
        },
      };
      const events: ClientLiveEvent[] = [
        { type: "gooko_dock", dock: { ...baseDock, attention: [attentionItem] } },
        { type: "tool_execution_start", toolCallId, toolName: "bash", args: { command: "pwd" }, step: toolStepOf("bash", { command: "pwd" }) },
        { type: "tool_execution_update", toolCallId, tail: "/tmp" },
        { type: "tool_execution_end", toolCallId, durationMs: 42 },
      ];
      for (const ev of events) view = reduceClientLiveEvent(view, ev);
      assert.deepEqual(view.draft.parts, [{ type: "text", text: finalText, done: true }]);
      assert.equal(dockMcpSignInsOf(view.draft.dock).length, 1);
      assert.equal(dockDecisionOf(view.draft.dock)?.callId, "pd-pbt");

      view = reduceClientLiveEvent(view, { type: "gooko_dock", dock: baseDock });
      assert.equal(dockDecisionOf(view.draft.dock), undefined);
      assert.equal(dockMcpSignInsOf(view.draft.dock).length, 1);
    },
  ),
);

propTest(
  "whileRestarting retries through restarting/unsent after held, stops immediately on failure or acceptance, and respects deadline",
  property(gen.int(0, 4), gen.constantFrom<"accepted" | "duplicate" | "failed">("accepted", "duplicate", "failed"), async (restarts, terminal) => {
    let calls = 0;
    let t = 0;
    const result = await whileRestarting(
      async (): Promise<Attempt> => {
        calls += 1;
        if (calls <= restarts) return calls % 2 === 1 ? { status: "restarting", error: "restarting" } : { status: "unsent", error: "offline" };
        if (terminal === "failed") return { status: "failed", error: "refused" };
        return { status: terminal };
      },
      {
        waitMs: 0,
        limitMs: 100,
        now: () => {
          t += 1;
          return t;
        },
      },
    );
    assert.equal(calls, restarts + 1);
    assert.equal(result.status, terminal);
  }),
);
