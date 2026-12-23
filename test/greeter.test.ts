import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { ConversationHost } from "../src/conversations.ts";
import { Greeter } from "../src/gooko/greeter.ts";
import type { Store } from "../src/store.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function fakes(model: string) {
  const sent: string[] = [];
  const row = { id: "main_u1", kind: "main", status: "ready", model, userId: "u1" };
  const store = { conversation: (id: string) => (id === row.id ? row : undefined), hasMessages: () => sent.length > 0 } as unknown as Store;
  const host = {
    isBusy: () => false,
    internal: async (id: string, command: string) => {
      sent.push(`${id} ${command}`);
      return true;
    },
  } as unknown as ConversationHost;
  return { row, store, host, sent };
}

test("a conversation whose model nobody signed in to waits, and greets after a sign-in", async () => {
  const { row, store, host, sent } = fakes("anthropic/claude");
  let signedIn: string[] = [];
  let asked = 0;
  const greeter = new Greeter({
    store,
    host,
    signedIn: async () => {
      asked += 1;
      return signedIn;
    },
    proven: () => true,
    stopped: () => false,
  });
  greeter.schedule(row.id, 0);
  await wait(20);
  assert.deepEqual(sent, []);
  // Signed in to another provider and made it the default.
  signedIn = ["local"];
  row.model = "local/m";
  greeter.poke();
  await wait(850);
  assert.deepEqual(sent, ["main_u1 /gooko-greet"]);
  assert.equal(asked, 2);
  // Greeted once only.
  greeter.poke();
  greeter.schedule(row.id, 0);
  await wait(20);
  assert.equal(sent.length, 1);
});

test("a conversation busy when its greeting is due (started, recycled) is greeted once it is free", async () => {
  const { row, store, host, sent } = fakes("local/m");
  let busy = true;
  (host as unknown as { isBusy: () => boolean }).isBusy = () => busy;
  const greeter = new Greeter({ store, host, signedIn: async () => ["local"], proven: () => true, stopped: () => false, retryMs: 10 });
  greeter.schedule(row.id, 0);
  await wait(40);
  assert.deepEqual(sent, []);
  busy = false;
  await wait(40);
  assert.deepEqual(sent, ["main_u1 /gooko-greet"]);
});

test("a sign-in while the provider list is being read is not lost", async () => {
  const { row, store, host, sent } = fakes("local/m");
  let signedIn: string[] = [];
  let release: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  const greeter = new Greeter({
    store,
    host,
    signedIn: async () => {
      if (first) {
        first = false;
        const before = signedIn;
        await slow;
        return before;
      }
      return signedIn;
    },
    proven: () => true,
    stopped: () => false,
  });
  greeter.schedule(row.id, 0);
  await wait(10);
  signedIn = ["local"];
  greeter.poke();
  release();
  await wait(30);
  assert.deepEqual(sent, ["main_u1 /gooko-greet"]);
});

test("on a new install a sign-in is not enough: the greeting waits for a passing connectivity test", async () => {
  const { row, store, host, sent } = fakes("local/m");
  let tested = "";
  const language = () => "Simplified Chinese";
  const greeter = new Greeter({ store, host, signedIn: async () => ["local"], proven: (model) => tested === model, stopped: () => false, language });
  greeter.schedule(row.id, 0);
  await wait(20);
  assert.deepEqual(sent, []);
  tested = "local/m";
  greeter.poke();
  await wait(850);
  assert.deepEqual(sent, ["main_u1 /gooko-greet Simplified Chinese"]);
});

test("a failing provider list greets as before", async () => {
  const { row, store, host, sent } = fakes("anthropic/claude");
  const greeter = new Greeter({
    store,
    host,
    signedIn: async () => {
      throw new Error("worker failed");
    },
    proven: () => true,
    stopped: () => false,
  });
  greeter.schedule(row.id, 0);
  await wait(20);
  assert.deepEqual(sent, ["main_u1 /gooko-greet"]);
});

test("nothing is sent while stopping", async () => {
  const { row, store, host, sent } = fakes("local/m");
  const greeter = new Greeter({ store, host, signedIn: async () => ["local"], proven: () => true, stopped: () => true });
  greeter.schedule(row.id, 0);
  await wait(20);
  assert.deepEqual(sent, []);
});

test("a conversation that only started has no messages", () => {
  const store = testStore(join(scratch("greeter"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const started = [
    { id: "a", type: "model_change" },
    { id: "b", type: "thinking_level_change" },
  ];
  store.appendEntries(TEST_MAIN, started);
  assert.equal(store.hasMessages(TEST_MAIN), false);
  const greeting = [{ id: "c", type: "custom_message" }];
  store.appendEntries(TEST_MAIN, greeting);
  assert.equal(store.hasMessages(TEST_MAIN), true);
});
