// Real Pi E2E for background commands (src/jobs/jobs.ts): a real `pi --mode rpc` with the zero-quota scripted provider
// calls start_job through the Gooko bridge as in production; the server runs the command with that Pi's environment,
// and its end comes back as a message after the turn that was running when it ended. test/jobs.test.ts fakes the host.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type BackgroundPump, createHostBackgroundPump } from "../../src/background/pump.ts";
import { ConversationHost } from "../../src/conversations.ts";
import { ensurePersonPiDir } from "../../src/gooko/person.ts";
import { WakeGate } from "../../src/gooko/wake-gate.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import { handleJobDialog } from "../../src/jobs/dialog.ts";
import { Jobs } from "../../src/jobs/jobs.ts";
import type { ServerMessage } from "../../src/protocol.ts";
import { bridgeMethod } from "../../src/shared/bridge-methods.ts";
import { Store } from "../../src/store.ts";
import { tmpRoot, within } from "../helpers.ts";

const SCRIPTED_EXT = fileURLToPath(new URL("../fixtures/scripted-provider-ext.ts", import.meta.url));

interface Entry {
  readonly message?: { readonly role?: string; readonly toolName?: string; readonly content?: unknown };
}

/** A session on a real Pi whose bridge reaches a real Jobs. */
async function lab(name: string, env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpRoot(), `gooko-e2e-${name}-`));
  const home = gookoHome({ GOOKO_HOME: root });
  prepareHome(home);
  const store = new Store(join(root, "app.sqlite"));
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  const host = new ConversationHost(home, store, { model: "gooko-scripted/default", stopTimeoutMs: 5_000, env });
  const gate = new WakeGate({
    isArchived: (id) => !store.conversation(id) || store.conversation(id)?.status === "archived",
    awaitingOwnerInput: (id) => store.attention.hasOpen(id),
    isRunning: (id) => host.isRunning(id),
    sessionSlotFree: (id) => host.sessionSlotFree(id),
    isBusy: (id) => host.isBusy(id),
    busyRetryMs: 100,
  });
  let stopped = false;
  const pump: BackgroundPump = createHostBackgroundPump(store, host, gate, { isStopped: () => stopped, retryMs: 200 });
  const jobs = new Jobs({ home, store, host, pollMs: 100, mergeMs: 100, onPoke: (id) => pump.poke(id) });
  pump.register(jobs);
  host.setHooks({
    launch: async () => ({ args: ["--no-approve", "-e", SCRIPTED_EXT], appendSystemPrompt: "Scripted E2E background commands." }),
    // Background-command tools + `/gooko-wake` claim handler.
    dialog: async (row, method, payload) => {
      if (method === "wake_claim") return pump.handleWakeClaim(row.id, (payload as { idle?: unknown } | null)?.idle === true);
      return bridgeMethod(method)?.area === "jobs" ? handleJobDialog(jobs, row, method, (payload ?? {}) as Record<string, unknown>) : null;
    },
    stored: (row, persisted) => pump.onEntriesPersisted(row.id, persisted),
    settled: (row) => pump.poke(row.id),
    backgroundRelease: (id, reason) => pump.releaseUnpersisted(id, reason),
    slotFreed: (userId) => pump.slotFreed(userId),
  });
  const conv = `e2e-${name}-conv`;
  const owner = store.accounts.owner().id;
  ensurePersonPiDir(home, owner);
  host.create(conv, "session", repo, "E2E Jobs", owner);

  let settle: (() => void) | undefined;
  const unwatch = host.watchConversation(conv, (msg: ServerMessage) => {
    if (msg.t === "live" && (msg.event as { type?: unknown }).type === "agent_settled") settle?.();
  });
  const entries = () => store.entries(conv, 500).map((row) => row.entry as Entry);
  const text = (entry: Entry) => JSON.stringify(entry.message?.content ?? "");

  /** Resolves when the turn that runs next (or now) has settled. */
  const settled = () =>
    new Promise<void>((resolve) => {
      settle = resolve;
    });
  const close = async () => {
    stopped = true;
    pump.dispose();
    jobs.stop();
    unwatch();
    await host.drainAll(5_000);
    store.close();
    rmSync(root, { recursive: true, force: true });
  };
  return { store, host, jobs, conv, entries, text, settled, close };
}

test("real Pi E2E background command: started through the bridge with Pi's environment, its end told after the running turn", { timeout: 90_000 }, async () => {
  const { store, host, jobs, conv, entries, text, settled, close } = await lab("jobs");
  try {
    jobs.start();
    const first = settled();
    const call = JSON.stringify({ command: "echo kind=$GOOKO_KIND job=$GOOKO_JOB_ID; sleep 1.5; exit 5", description: "E2E job" });
    assert.deepEqual(await host.command("start", conv, { type: "prompt", message: `[TOOLJSON:start_job:${call}]` }), {
      t: "ack",
      key: "start",
      status: "accepted",
      disposition: "started",
    });
    await within(first, 30_000, "the start_job turn");
    // The turn's last entries reach the store just after it settles.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const result = entries().find((entry) => entry.message?.role === "toolResult" && entry.message.toolName === "start_job");
    assert.ok(result, "start_job ran");
    const id = /job_[0-9a-f]{8}/.exec(text(result))?.[0];
    assert.ok(id, text(result));

    // A turn that runs past the command's end: its news waits for it.
    assert.equal((await host.command("busy", conv, { type: "prompt", message: "[HOLD_STREAM] busy" })).t, "ack");
    // Background job ends while busy turn runs: delivered via `/gooko-wake` custom message (`gooko-job`) after the turn settles.
    const answered = () => {
      const rows = store.entries(conv, 500);
      const at = rows.findIndex((row) => (row.entry as { type?: string; customType?: string }).type === "custom_message" && row.intent === "job");
      return at >= 0 && rows.slice(at + 1).some((row) => (row.entry as Entry).message?.role === "assistant");
    };
    const deadline = Date.now() + 45_000;
    while (!answered()) {
      if (Date.now() > deadline) throw new Error("timed out waiting for the wake-up and its reply");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const rows = store.entries(conv, 500);
    const triggers = rows.flatMap((row, index) => {
      const entry = row.entry as Entry & { type?: string; customType?: string; content?: unknown };
      if (entry.message?.role === "user") return [{ index, intent: row.intent, text: text(entry) }];
      if (entry.type === "custom_message" && row.intent === "job") return [{ index, intent: row.intent, text: JSON.stringify(entry.content ?? "") }];
      return [];
    });
    const busy = triggers.find((item) => item.text.includes("HOLD_STREAM"))!;
    const woke = triggers.find((item) => item.intent === "job");
    assert.ok(woke, JSON.stringify(triggers.map((item) => item.text.slice(0, 120))));
    assert.match(woke.text, new RegExp(`${id} \\\\"E2E job\\\\".*exited with code 5`));
    // After the busy turn's reply, not in the middle of it.
    const busyReply = entries().findIndex((entry, index) => index > busy.index && entry.message?.role === "assistant" && text(entry).includes("twelve"));
    assert.ok(busyReply > busy.index && woke.index > busyReply, `busy ${busy.index}, its reply ${busyReply}, woke ${woke.index}`);

    // The command ran with the environment of the conversation's Pi.
    const log = readFileSync(jobs.list(store.conversation(conv)!)[0]!.logPath, "utf8");
    assert.equal(log.trim(), `kind=session job=${id}`);
  } finally {
    await close();
  }
});

test("real Pi E2E bash: a command that takes long frees the turn, what follows it waits, and its end comes as a message", { timeout: 90_000 }, async () => {
  const { store, host, jobs, conv, entries, text, settled, close } = await lab("bash", { GOOKO_BASH_FOREGROUND_MS: "700" });
  try {
    jobs.start();
    const first = settled();
    const slow = JSON.stringify({ command: "echo begun; sleep 4; echo finished; exit 6", description: "Slow check" });
    const after = JSON.stringify({ command: "echo too early" });
    assert.equal((await host.command("start", conv, { type: "prompt", message: `[TOOLJSON:bash:${slow}] [TOOLJSON:bash:${after}]` })).t, "ack");
    await within(first, 30_000, "the turn with the slow command");
    await new Promise((resolve) => setTimeout(resolve, 300));
    const row = store.conversation(conv)!;
    const [job] = jobs.list(row);
    assert.deepEqual([job?.state, job?.description, jobs.runningCount(row)], ["running", "Slow check", 1], "the turn ended before the command");
    const results = entries().filter((entry) => entry.message?.role === "toolResult");
    assert.match(text(results[0]!), new RegExp(`goes on in the background as ${job!.id}.*begun`));
    assert.match(text(results[1]!), /Not run: the command before it/);

    const deadline = Date.now() + 30_000;
    const news = () => store.entries(conv, 500).filter((each) => (each.entry as { type?: string }).type === "custom_message" && each.intent === "job");
    while (news().length === 0) {
      if (Date.now() > deadline) throw new Error("timed out waiting for the end to be told");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(news().length, 1, "told once");
    assert.match(JSON.stringify(news()[0]!.entry), new RegExp(`${job!.id}.*Slow check.*exited with code 6.*finished`));
  } finally {
    await close();
  }
});

test("real Pi E2E background command: one that ends while the turn runs is told in that turn, and wakes nobody after", { timeout: 90_000 }, async () => {
  const { store, host, jobs, conv, entries, text, settled, close } = await lab("in-turn");
  try {
    jobs.start();
    const job = JSON.stringify({ command: "echo checked; exit 3", description: "Quick check" });
    const other = JSON.stringify({ command: "sleep 1.5; echo other work" });
    const first = settled();
    assert.equal((await host.command("go", conv, { type: "prompt", message: `[TOOLJSON:start_job:${job}] [TOOLJSON:bash:${other}]` })).t, "ack");
    await within(first, 30_000, "the turn");
    // Past the time others that may end too are waited for, and a wake-up's turn.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const results = entries().filter((entry) => entry.message?.role === "toolResult");
    const said = results.filter((entry) => text(entry).includes("A background command you started ended"));
    assert.equal(said.length, 1);
    assert.match(text(said[0]!), /Quick check.*exited with code 3.*checked/);
    assert.equal(store.entries(conv, 500).filter((row) => row.intent === "job").length, 0, "no message of its own");
    assert.equal(jobs.pendingCount(store.conversation(conv)!), 0);
  } finally {
    await close();
  }
});

test("real Pi E2E job_status with wait_seconds: comes back when the command ends, or when the person writes", { timeout: 90_000 }, async () => {
  const { store, host, jobs, conv, entries, text, settled, close } = await lab("wait");
  try {
    jobs.start();
    const start = (seconds: number, description: string) => `[TOOLJSON:start_job:${JSON.stringify({ command: `sleep ${seconds}; echo done`, description })}]`;
    const wait = `[TOOLJSON:job_status:${JSON.stringify({ wait_seconds: 60 })}]`;
    const waited = () => entries().filter((entry) => entry.message?.role === "toolResult" && entry.message.toolName === "job_status");
    const first = settled();
    await host.command("one", conv, { type: "prompt", message: `${start(2, "Short")} ${wait}` });
    await within(first, 30_000, "the turn that waits");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.match(text(waited()[0]!), /A background command you started ended.*Short/);

    const second = settled();
    await host.command("two", conv, { type: "prompt", message: `${start(40, "Long")} ${wait}` });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await host.command("three", conv, { type: "prompt", message: "how is it going?" });
    await within(second, 20_000, "the turn its person wrote into");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.match(text(waited()[1]!), /a message for you came in/);
    assert.equal(jobs.runningCount(store.conversation(conv)!), 1, "the command goes on");
  } finally {
    await close();
  }
});

test("real Pi E2E background command: one that ends as the turn closes or is stopped still wakes the conversation", { timeout: 90_000 }, async () => {
  const { store, host, jobs, conv, settled, close } = await lab("unread");
  try {
    jobs.start();
    const start = (seconds: number, description: string) => `[TOOLJSON:start_job:${JSON.stringify({ command: `sleep ${seconds}`, description })}]`;
    const told = (description: string) =>
      store.entries(conv, 500).filter((row) => row.intent === "job" && JSON.stringify(row.entry).includes(description)).length;
    const toldOnce = async (description: string) => {
      const deadline = Date.now() + 20_000;
      while (told(description) === 0) {
        if (Date.now() > deadline) throw new Error(`never told: ${description}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      assert.equal(told(description), 1);
    };
    // The next turn's only call is the one that closes it: its result is stored, and no request reads it.
    const first = settled();
    await host.command("one", conv, { type: "prompt", message: start(2, "Ends at the close") });
    await within(first, 30_000, "the turn that starts it");
    await host.command("close", conv, {
      type: "prompt",
      message: '[DELAY:3000] [SAY:All done.] [TOOLJSON:wrap_up:{"todo":"Look","replies":[{"label":"Go on"}]}]',
    });
    await toldOnce("Ends at the close");

    const long = JSON.stringify({ command: "sleep 30" });
    await host.command("two", conv, { type: "prompt", message: `${start(1, "Ends before Stop")} [TOOLJSON:bash:${long}]` });
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    assert.equal((await host.command("stop", conv, { type: "abort" })).t, "ack");
    await toldOnce("Ends before Stop");
  } finally {
    await close();
  }
});
