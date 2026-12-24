import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientMessage, ServerMessage } from "../src/protocol.ts";

test("desktop restores retry from a reconnect snapshot and clears it on the next state update", async (t) => {
  let receive!: (message: ServerMessage) => void;
  let status!: (value: string) => void;
  const sent: ClientMessage[] = [];
  const setGlobal = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  };
  setGlobal("document", { documentElement: {} });
  setGlobal("localStorage", { getItem: () => "en" });
  setGlobal("window", {
    addEventListener: () => {},
    gooko: {
      onMessage: (listener: typeof receive) => {
        receive = listener;
        return () => {};
      },
      onStatus: (listener: typeof status) => {
        status = listener;
        return () => {};
      },
      state: async () => undefined,
      send: async (message: ClientMessage) => {
        sent.push(message);
        return true;
      },
    },
  });
  const { GookoClient } = await import("../apps/desktop/src/client.ts");
  const client = new GookoClient();
  t.after(() => client.dispose());
  client.subscribe("main");
  status("connected");
  const snapshot = {
    t: "snapshot",
    conversation: "main",
    epoch: 1,
    seq: 1,
    entries: [{ seq: 1, id: "prompt", kind: "user", text: "hi" }],
    total: 1,
    draft: { parts: [] },
    unsent: [],
    interrupted: [],
    state: { running: true, streaming: true },
  } as const;
  receive(snapshot);
  status("offline");
  status("connected");
  assert.deepEqual(sent.at(-1), { t: "subscribe", conversation: "main", since: { seq: 1, entryId: "prompt" } });

  const retry = { attempt: 2, maxAttempts: 3, delayMs: 4000, errorMessage: "Service unavailable" };
  const warning = { seq: 2, id: "extension", kind: "notice", notice: { kind: "extension_error", body: "Hook failed" } } as const;
  receive({ ...snapshot, seq: 3, delta: true, baseSeq: 1, entries: [warning], total: 2, state: { ...snapshot.state, retry } });
  assert.deepEqual(client.view("main").state.retry, retry);
  assert.deepEqual(client.view("main").entries.at(-1), warning);

  receive({ t: "state", conversation: "main", epoch: 1, seq: 4, state: snapshot.state });
  assert.equal(client.view("main").state.retry, undefined);
  assert.deepEqual(client.view("main").entries.at(-1), warning);
});
