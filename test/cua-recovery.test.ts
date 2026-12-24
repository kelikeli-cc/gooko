// The managed browser's recovery from what cua-driver does to it (src/browser-control.ts), the driver answers read the
// same way for both controllers (src/computer-errors.ts), the session every call carries (src/computer-sessions.ts) and
// the arguments the driver is started with (src/mcp-stdio.ts). Driver answers below are the shapes cua-driver 0.78 sent
// on the wire; `node scripts/cua-live-check.mjs` runs the same paths against a real driver.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BrowserController, cuaProfileDir, type DriverResult, markProfileExitedCleanly } from "../src/browser-control.ts";
import { alive } from "../src/browser-profile.ts";
import { ComputerController } from "../src/computer-control.ts";
import { classifyDriverError, readDriverOutcome } from "../src/computer-errors.ts";
import { CuaSessions } from "../src/computer-sessions.ts";
import { LeaseManager } from "../src/lease.ts";
import { driverMcpArgs, StdioMcpClient } from "../src/mcp-stdio.ts";
import { scratch, within } from "./helpers.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A process standing in for a browser: alive until killed (and reaped, so not a zombie). */
function browserProcess(extraArgs: readonly string[] = []): ChildProcess & { readonly pid: number } {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "--", ...extraArgs], { stdio: "ignore" });
  if (!child.pid) throw new Error("no pid");
  return child as ChildProcess & { readonly pid: number };
}

/**
 * A stand-in browser whose parent never reaps it, as cua-driver leaves the Chrome it launched: killed, it stays a
 * zombie, and signal 0 still reaches it. The parent (`sh` turned into `sleep`) is killed after the test.
 */
async function unreapedProcess(): Promise<{ readonly pid: number; readonly parent: ChildProcess }> {
  const parent = spawn("/bin/sh", ["-c", "sleep 600 & echo $!; exec sleep 600"], { stdio: ["ignore", "pipe", "ignore"] });
  const line = await within(
    new Promise<string>((resolve) => parent.stdout?.once("data", (chunk: Buffer) => resolve(chunk.toString()))),
    5000,
    "the stand-in's pid",
  );
  return { pid: Number(line.trim()), parent };
}

async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGKILL");
  await exited;
}

interface FakeTab {
  readonly url: string;
  readonly title?: string;
  readonly active?: boolean | null;
}

/**
 * A driver with a browser: `browser_prepare` "launches" the next stand-in process, a bind issues a new target and new
 * tab ids every time (as cua-driver does), and `on` answers a tool first when it returns something.
 */
function fakeDriver(options: { readonly processes: (ChildProcess & { readonly pid: number })[]; tabs?: FakeTab[] }) {
  const calls: [string, Record<string, unknown>][] = [];
  let binds = 0;
  let current = -1;
  const state = {
    calls,
    tabs: options.tabs ?? [{ url: "https://example.com/", title: "Example", active: true }],
    launches: 0,
    ends: 0,
    on: undefined as ((tool: string, args: Record<string, unknown>) => DriverResult | undefined | Promise<DriverResult | undefined>) | undefined,
    get pid() {
      return options.processes[current]?.pid;
    },
  };
  const driver = {
    installed: () => true,
    end: async () => {
      state.ends += 1;
      calls.push(["end", {}]);
    },
    call: async (_key: string, tool: string, args: Record<string, unknown>): Promise<DriverResult> => {
      calls.push([tool, args]);
      const answer = await state.on?.(tool, args);
      if (answer) return answer;
      if (tool === "browser_prepare") {
        current += 1;
        state.launches += 1;
        return { ok: true, text: "", data: { prepared_pid: state.pid, side_effects: { launched_browser: true } } };
      }
      if (tool === "list_windows") return { ok: true, text: "", data: { windows: [{ window_id: 7, title: "Example" }] } };
      if (tool === "get_browser_state" && args.pid) {
        binds += 1;
        const tabs = state.tabs.map((t, i) => ({ tab_id: `tab-${binds}-${i}`, title: t.title, url: t.url, active: t.active ?? null }));
        return { ok: true, text: "", data: { target_id: `bt-${binds}`, tabs } };
      }
      return { ok: true, text: "done" };
    },
  };
  return { driver, state };
}

const tools = (calls: readonly [string, Record<string, unknown>][]) => calls.map(([tool]) => tool);

test("a driver answer is read the same way for both controllers: refusals with or without isError, codes and hints", () => {
  // A browser tool's refusal: no isError, the code in `refusal`.
  const browserRefusal = readDriverOutcome(
    {
      structuredContent: {
        status: "refused",
        refusal: { code: "browser_endpoint_owner_mismatch", message: "…" },
        hint: "The DevTools endpoint found is not provably this browser's.",
      },
    },
    "refused (browser_endpoint_owner_mismatch): the isolated browser profile endpoint did not match live loopback socket ownership\nNext: The DevTools endpoint found is not provably this browser's.",
  );
  assert.deepEqual(browserRefusal, {
    failed: true,
    refused: true,
    code: "browser_endpoint_owner_mismatch",
    hint: "The DevTools endpoint found is not provably this browser's.",
  });
  // An action's refusal: `effect: "refused"`, the code under `error`, the call to make next.
  const action = readDriverOutcome(
    {
      structuredContent: {
        effect: "refused",
        error: { code: "browser_ref_stale", hint: "Read the page again." },
        next_call: { tool: "get_browser_state" },
        summary: "…",
      },
    },
    "refused (browser_ref_stale): ref p1:9 is stale",
  );
  assert.deepEqual(
    [action.failed, action.refused, action.code, action.hint, action.nextCall],
    [true, true, "browser_ref_stale", "Read the page again.", { tool: "get_browser_state" }],
  );
  // A computer tool's: isError, a top-level code, no `refused (` text: a failure, not known to be a refusal.
  const gone = readDriverOutcome(
    { isError: true, structuredContent: { code: "tool_invocation_failed" } },
    "Window target pid 999999, window_id 1 is stale or no longer running; refresh list_windows.",
  );
  assert.deepEqual(gone, { failed: true, refused: false, code: "tool_invocation_failed" });
  const stale = readDriverOutcome(
    { isError: true, structuredContent: { status: "refused", refusal: { code: "stale_element_token", message: "…" }, hint: "Read the window again." } },
    "element_token is stale; call get_window_state again to refresh\nNext: Read the window again.",
  );
  assert.deepEqual([stale.refused, stale.code, stale.hint], [true, "stale_element_token", "Read the window again."]);
  // Text alone, and success.
  assert.equal(readDriverOutcome({}, "refused (browser_binding_stale): target bt-1 is not a live binding").code, "browser_binding_stale");
  assert.deepEqual(readDriverOutcome({ structuredContent: { effect: "unverifiable", code: "x" } }, "dispatched click"), { failed: false, refused: false });

  // A window that is gone, as 0.78 says it (code tool_invocation_failed), and classification by code.
  const classified = classifyDriverError(
    "Window target pid 999999, window_id 1 is stale or no longer running; refresh list_windows.",
    "tool_invocation_failed",
  );
  assert.deepEqual([classified.code, classified.reason, classified.nextStep], ["CUA_UNAVAILABLE", "window_gone", "rediscover_windows"]);
  assert.equal(classifyDriverError("input would land on a prompt", "security_prompt_protected").reason, "security_prompt");
  assert.equal(classifyDriverError("needs a permission", "permission_required").reason, "app_control_not_allowed");
});

test("a tool the driver does not list still carries the conversation's session (a packed surface); list_sessions never does", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const client = {
    // What `cua-driver mcp` serves from 0.77 without --legacy-mcp.
    listTools: async () => [
      { name: "computer", inputSchema: { properties: { action: {} } } },
      { name: "browser", inputSchema: { properties: { action: {} } } },
    ],
    callTool: async (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      return { isError: false };
    },
  };
  const sessions = new CuaSessions((id) => `Alice · ${id}`);
  await sessions.call(client, "browser:u1", "get_browser_state", { pid: 1, window_id: 2 });
  assert.deepEqual(calls.at(-1), ["get_browser_state", { pid: 1, window_id: 2, session: "Alice · browser:u1" }]);
  await sessions.call(client, "c1", "list_sessions", {});
  assert.deepEqual(calls.at(-1), ["list_sessions", {}]);
  // A listed tool whose schema has no session is called without it.
  await sessions.call(client, "c1", "computer", { action: "x", session: "theirs" });
  assert.deepEqual(calls.at(-1), ["computer", { action: "x" }]);
});

/** A stand-in `cua-driver`: `manifest` as given, `mcp` a tiny MCP server whose tools depend on `--legacy-mcp`. */
function fakeDriverBinary(
  dir: string,
  manifestArgs: readonly string[] | "fails",
  packedByDefault: boolean,
  answers: Readonly<Record<string, unknown>> = {},
): string {
  const bin = join(dir, "cua-driver");
  const server = `
const argv = process.argv.slice(2);
if (argv[0] === "manifest") {
  ${manifestArgs === "fails" ? "process.exit(64);" : `console.log(JSON.stringify({ binary_version: "0.0.0", mcp_invocation: { args: ${JSON.stringify(manifestArgs)} } }));`}
  process.exit(0);
}
const legacy = argv.includes("--legacy-mcp");
const packed = ${packedByDefault} && !legacy;
const answers = ${JSON.stringify(answers)};
const tools = packed ? ["apps", "computer", "browser", "recording"] : ["list_windows", "get_window_state", "get_browser_state", ...Object.keys(answers)];
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id === undefined) continue;
    let result = {};
    if (msg.method === "initialize") result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0" } };
    else if (msg.method === "tools/list") result = { tools: tools.map((name) => ({ name, inputSchema: { type: "object", properties: { session: {} } } })) };
    else if (msg.method === "tools/call") result = answers[msg.params.name] ?? { content: [{ type: "text", text: argv.join(" ") }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  }
});
`;
  writeFileSync(bin, `#!${process.execPath}\n${server}`);
  chmodSync(bin, 0o755);
  return bin;
}

test("the driver is started with the arguments its manifest states, and with the full tool list when it serves a packed one", async (t) => {
  const root = scratch("cua-args");
  // 0.78: its manifest says --legacy-mcp.
  for (const dir of ["078", "073", "odd", "old", "packed"]) mkdirSync(join(root, dir));
  const current = fakeDriverBinary(join(root, "078"), ["mcp", "--legacy-mcp"], true);
  assert.deepEqual(await driverMcpArgs(current), ["mcp", "--legacy-mcp"]);
  const client = new StdioMcpClient(current);
  t.after(() => client.close());
  assert.deepEqual(
    (await client.listTools()).map((tool) => tool.name),
    ["list_windows", "get_window_state", "get_browser_state"],
  );
  const answer = await client.callTool("list_windows", {});
  assert.equal(answer.content?.[0]?.text, "mcp --legacy-mcp");

  // 0.73: plain `mcp` (it rejects the flag); something it does not know, or no manifest at all: plain `mcp` too.
  assert.deepEqual(await driverMcpArgs(fakeDriverBinary(join(root, "073"), ["mcp"], false)), ["mcp"]);
  assert.deepEqual(await driverMcpArgs(fakeDriverBinary(join(root, "odd"), ["mcp", "--socket", "/tmp/x"], false)), ["mcp"]);
  assert.deepEqual(await driverMcpArgs(fakeDriverBinary(join(root, "old"), "fails", false)), ["mcp"]);

  // A manifest that says plain `mcp` while the driver serves its packed tools: connected again with --legacy-mcp.
  const packed = new StdioMcpClient(fakeDriverBinary(join(root, "packed"), ["mcp"], true));
  t.after(() => packed.close());
  assert.ok((await packed.listTools()).some((tool) => tool.name === "get_window_state"));
  assert.equal((await packed.callTool("list_windows", {})).content?.[0]?.text, "mcp --legacy-mcp");
});

test("a new browser's window is waited for: no window yet and an uncorrelated window are 'not ready', then it fails with the driver's word", async (t) => {
  const processes = [browserProcess(), browserProcess()];
  t.after(() => Promise.all(processes.map(kill)));
  const { driver, state } = fakeDriver({ processes });
  let lists = 0;
  let refusals = 0;
  state.on = (tool, args) => {
    if (tool === "list_windows") lists += 1;
    if (tool === "list_windows" && lists === 1) return { ok: true, text: "Found 0 windows:", data: { windows: [] } };
    if (tool === "get_browser_state" && args.pid && refusals < 2) {
      refusals += 1;
      return {
        ok: false,
        refused: true,
        code: "browser_wrong_target_refused",
        text: "refused (browser_wrong_target_refused): no CDP target correlates with native window 7",
      };
    }
    return undefined;
  };
  const browser = new BrowserController("u-cold", driver, new LeaseManager(), { profileDir: join(scratch("cold"), "p") });
  const opened = await browser.callTool("c1", "open", { url: "https://example.com" }, "/tmp");
  assert.equal(opened.ok, true, opened.error);
  assert.equal(state.launches, 1);
  assert.equal(state.ends, 0);
  assert.deepEqual(tools(state.calls).slice(0, 6), [
    "browser_prepare",
    "list_windows",
    "list_windows",
    "get_browser_state",
    "list_windows",
    "get_browser_state",
  ]);

  // A window that never binds: given up after the wait, with what the driver said; one launch only, no session ended.
  await browser.stop();
  const ends = state.ends;
  state.calls.length = 0;
  state.on = (tool, args) =>
    tool === "get_browser_state" && args.pid
      ? {
          ok: false,
          refused: true,
          code: "browser_wrong_target_refused",
          text: "refused (browser_wrong_target_refused): no CDP target correlates with native window 7",
        }
      : undefined;
  const slow = new BrowserController("u-cold2", driver, new LeaseManager(), { bindWaitMs: 600, profileDir: join(scratch("cold2"), "p") });
  const failed = await slow.callTool("c1", "open", { url: "https://example.com" }, "/tmp");
  assert.equal(failed.code, "BROWSER_UNAVAILABLE");
  assert.match(failed.error ?? "", /no window opened that could be connected within 1 s .*no CDP target correlates/);
  assert.equal(tools(state.calls).filter((tool) => tool === "browser_prepare").length, 1);
  assert.equal(state.ends, ends);
});

test("a browser that went away starts again once, in the same session, and the call says what was open before", async (t) => {
  const processes = [browserProcess(), browserProcess(), browserProcess()];
  t.after(() => Promise.all(processes.map(kill)));
  const { driver, state } = fakeDriver({
    processes,
    tabs: [
      { url: "https://example.com/a", title: "A", active: true },
      { url: "https://example.com/b", title: "B" },
    ],
  });
  const browser = new BrowserController("u-gone", driver, new LeaseManager(), { profileDir: join(scratch("gone"), "p") });
  const listed = await browser.callTool("c1", "tabs", {}, "/tmp");
  const oldTab = (listed.data as { tabs: { tab: string }[] }).tabs[1]?.tab;
  assert.ok(oldTab);

  // Killed (the session idled out, or it crashed): the next read starts it once, no session ended.
  await kill(processes[0]!);
  state.calls.length = 0;
  const read = await browser.callTool("c1", "snapshot", {}, "/tmp");
  assert.equal(read.ok, true);
  assert.equal(state.launches, 2);
  assert.equal(state.ends, 0);
  assert.deepEqual(read.restarted, { previous_urls: ["https://example.com/a", "https://example.com/b"] });
  assert.match(read.note ?? "", /started again.*https:\/\/example\.com\/a/);

  // The next call is an ordinary one, and a tab id from before is unknown: said, not restarted.
  const stale = await browser.callTool("c1", "snapshot", { tab: oldTab }, "/tmp");
  assert.equal(stale.code, "TAB_NOT_FOUND");
  assert.equal(stale.restarted, undefined);
  assert.equal(state.launches, 2);

  // A click after a restart: its ref is from the pages that are gone, so it is not sent.
  await kill(processes[1]!);
  state.calls.length = 0;
  const click = await browser.callTool("c1", "click", { ref: "p3:1" }, "/tmp");
  assert.equal(click.code, "BROWSER_RESTARTED");
  assert.ok(click.restarted);
  assert.equal(tools(state.calls).includes("browser_click"), false);
  assert.equal(state.launches, 3);

  // At most one launch per call: the browser started for it goes away again during the call; it is not started a
  // second time.
  await kill(processes[2]!);
  const more = [browserProcess(), browserProcess()];
  t.after(() => Promise.all(more.map(kill)));
  processes.push(...more);
  state.on = async (tool) => {
    if (tool !== "browser_navigate") return undefined;
    await kill(more[0]!);
    return { ok: false, refused: true, code: "browser_binding_stale", text: "refused (browser_binding_stale): X11 window 7 is not owned by pid 1" };
  };
  const once = await browser.callTool("c1", "open", { url: "https://example.com/c" }, "/tmp");
  assert.equal(once.code, "BROWSER_UNAVAILABLE");
  assert.match(once.error ?? "", /started once in this call already/);
  assert.equal(state.launches, 4, "one launch for the call");
});

test("a killed browser its driver has not reaped yet (a zombie) is gone: the next call starts it again", async (t) => {
  const zombie = await unreapedProcess();
  const next = browserProcess();
  t.after(() => Promise.all([kill(zombie.parent), kill(next)]));
  const { driver, state } = fakeDriver({ processes: [{ pid: zombie.pid } as ChildProcess & { readonly pid: number }, next] });
  const browser = new BrowserController("u-zombie", driver, new LeaseManager(), { profileDir: join(scratch("zombie"), "p") });
  assert.equal((await browser.callTool("c1", "tabs", {}, "/tmp")).ok, true);
  assert.equal(alive(zombie.pid), true);

  process.kill(zombie.pid, "SIGKILL");
  for (let i = 0; i < 50 && alive(zombie.pid); i += 1) await sleep(20);
  assert.equal(alive(zombie.pid), false, "a zombie is not a running browser");
  const read = await browser.callTool("c1", "snapshot", {}, "/tmp");
  assert.equal(read.ok, true);
  assert.equal(state.launches, 2);
  assert.ok(read.restarted);
});

test("a binding that went wrong while the browser runs is bound again, and the tab the call used carries over; actions are not replayed", async (t) => {
  const processes = [browserProcess()];
  t.after(() => Promise.all(processes.map(kill)));
  const { driver, state } = fakeDriver({
    processes,
    tabs: [
      { url: "https://example.com/a", title: "A", active: true },
      { url: "https://example.com/b", title: "B" },
    ],
  });
  const browser = new BrowserController("u-bind", driver, new LeaseManager(), { profileDir: join(scratch("bind"), "p") });
  // Two listings, each with its own ids: the first's still work (its binding lives as long as the browser).
  const first = (await browser.callTool("c1", "tabs", {}, "/tmp")).data as { tabs: { tab: string; active: boolean }[] };
  const second = (await browser.callTool("c1", "tabs", {}, "/tmp")).data as { tabs: { tab: string }[] };
  assert.notEqual(first.tabs[1]?.tab, second.tabs[1]?.tab);
  state.calls.length = 0;
  assert.equal((await browser.callTool("c1", "snapshot", { tab: first.tabs[1]?.tab }, "/tmp")).ok, true);
  const read = state.calls.find(([tool, args]) => tool === "get_browser_state" && args.snapshot_format)?.[1];
  // The first bind was the launch's own; the first listing is the second.
  assert.deepEqual([read?.target_id, read?.tab_id], ["bt-2", "tab-2-1"]);

  // Wrong target while the browser runs: bound again (no session ended, nothing launched), the same page acted on.
  state.on = (tool, args) => {
    if (tool !== "browser_click" || args.target_id !== "bt-2") return undefined;
    return { ok: false, refused: true, code: "browser_wrong_target_refused", text: "refused (browser_wrong_target_refused): the window changed" };
  };
  state.calls.length = 0;
  const clicked = await browser.callTool("c1", "click", { ref: "p1:2", tab: first.tabs[1]?.tab }, "/tmp");
  assert.equal(clicked.ok, true, clicked.error);
  assert.deepEqual(tools(state.calls).slice(0, 4), ["browser_click", "list_windows", "get_browser_state", "browser_motion_policy"]);
  const retried = state.calls.filter(([tool]) => tool === "browser_click").at(-1)?.[1];
  assert.deepEqual([retried?.target_id, retried?.tab_id], ["bt-4", "tab-4-1"]);
  assert.deepEqual([state.launches, state.ends], [1, 0]);

  // A timeout on an action: it may have happened, so it is not sent again.
  state.on = (tool) => (tool === "browser_click" ? { ok: false, code: "DRIVER_ERROR", text: "MCP request timed out after 30000ms" } : undefined);
  state.calls.length = 0;
  const timedOut = await browser.callTool("c1", "click", { ref: "p1:2" }, "/tmp");
  assert.equal(timedOut.code, "DRIVER_ERROR");
  assert.equal(tools(state.calls).filter((tool) => tool === "browser_click").length, 1);

  // A read that lost its connection (a very large page): bound again and read once more.
  let dropped = false;
  state.on = (tool, args) => {
    if (tool !== "get_browser_state" || !args.snapshot_format || dropped) return undefined;
    dropped = true;
    return { ok: false, refused: false, text: "CDP socket closed during DOM.getDocument" };
  };
  state.calls.length = 0;
  const big = await browser.callTool("c1", "snapshot", {}, "/tmp");
  assert.equal(big.ok, true);
  assert.equal(tools(state.calls).filter((tool) => tool === "get_browser_state").length, 3);

  // An id no listing gave: Gooko's own code with the tabs as they are, the browser left as it is.
  state.on = undefined;
  state.calls.length = 0;
  const unknown = await browser.callTool("c1", "click", { ref: "p1:2", tab: "tab-nope" }, "/tmp");
  assert.equal(unknown.code, "TAB_NOT_FOUND");
  assert.equal((unknown.data as { tabs: unknown[] }).tabs.length, 2);
  assert.deepEqual(tools(state.calls), ["get_browser_state"]);
  assert.deepEqual([state.launches, state.ends], [1, 0]);
});

test("a running browser whose last window was closed is started again at once, not waited on", async (t) => {
  // Chrome on macOS keeps running when its last window is closed (by the person, or a page): the binding goes stale and
  // `list_windows` lists nothing, not even a minimized window. No window comes back by itself.
  const profileDir = join(scratch("windowless"), "p");
  const windowless = browserProcess([`--user-data-dir=${profileDir}`]);
  t.after(() => kill(windowless));
  await sleep(100);
  const processes = [browserProcess()];
  t.after(() => Promise.all(processes.map(kill)));
  const { driver, state } = fakeDriver({ processes });
  const browser = new BrowserController("u-windowless", driver, new LeaseManager(), { bindWaitMs: 60_000, profileDir });
  assert.equal((await browser.callTool("c1", "open", { url: "https://example.com/a" }, "/tmp")).ok, true);
  assert.equal(state.launches, 0, "the browser on the profile was bound as it is");

  state.on = (tool, args) => {
    if (tool === "browser_navigate" && args.target_id === "bt-1") {
      return { ok: false, refused: true, code: "browser_binding_stale", text: "refused (browser_binding_stale): macOS window 7 is no longer available" };
    }
    if (tool === "list_windows" && args.pid === windowless.pid) return { ok: true, text: "Found 0 windows:", data: { windows: [] } };
    return undefined;
  };
  state.calls.length = 0;
  const opened = await within(browser.callTool("c1", "open", { url: "https://example.com/b" }, "/tmp"), 5_000, "the open after the window closed");
  assert.equal(opened.ok, true, opened.error);
  assert.deepEqual(opened.restarted, { previous_urls: ["https://example.com/"] });
  assert.deepEqual([state.launches, state.ends], [1, 0]);
  await within(
    windowless.exitCode !== null || windowless.signalCode !== null ? Promise.resolve() : new Promise((resolve) => windowless.once("exit", resolve)),
    2_000,
    "the windowless browser's exit",
  );
  assert.equal(windowless.signalCode, "SIGTERM");
  const navigated = state.calls.filter(([tool]) => tool === "browser_navigate").at(-1)?.[1];
  assert.equal(navigated?.url, "https://example.com/b");
});

test("a tab an action opens is said and becomes the default; with no tab marked active, the new one is taken", async (t) => {
  const processes = [browserProcess()];
  t.after(() => Promise.all(processes.map(kill)));
  const { driver, state } = fakeDriver({ processes, tabs: [{ url: "https://example.com/", title: "Home", active: null }] });
  const browser = new BrowserController("u-newtab", driver, new LeaseManager(), { profileDir: join(scratch("newtab"), "p") });
  assert.equal((await browser.callTool("c1", "snapshot", {}, "/tmp")).ok, true);
  // A target=_blank link: the driver calls the click unverifiable and stays on the old tab.
  state.on = (tool) => {
    if (tool !== "browser_click") return undefined;
    state.tabs = [
      { url: "https://example.com/", title: "Home", active: null },
      { url: "https://example.com/two", title: "Two", active: null },
    ];
    return { ok: true, text: "dispatched click; application effect is unverifiable", data: { effect: "unverifiable" } };
  };
  const clicked = await browser.callTool("c1", "click", { ref: "p1:0" }, "/tmp");
  assert.deepEqual(clicked.new_tab, { tab: "tab-2-1", title: "Two", url: "https://example.com/two", opened: true });
  state.on = undefined;
  state.calls.length = 0;
  await browser.callTool("c1", "snapshot", {}, "/tmp");
  const read = state.calls.find(([tool, args]) => tool === "get_browser_state" && args.snapshot_format)?.[1];
  assert.equal(read?.tab_id, "tab-2-1");

  // Nothing changed: no note, the default stays.
  state.calls.length = 0;
  const plain = await browser.callTool("c1", "click", { ref: "p2:0" }, "/tmp");
  assert.equal(plain.new_tab, undefined);
  assert.equal(state.calls.find(([tool]) => tool === "browser_click")?.[1].tab_id, "tab-2-1");
});

test("the browser's session is kept alive while it is in use, by pings that never wait, hold the lease or outlive the window", async (t) => {
  const processes = [browserProcess()];
  t.after(() => Promise.all(processes.map(kill)));
  const { driver, state } = fakeDriver({ processes });
  const leases = new LeaseManager();
  const browser = new BrowserController("u-keep", driver, leases, { pingEveryMs: 40, keepAliveMs: 300, profileDir: join(scratch("keep"), "p") });
  await browser.callTool("c1", "snapshot", {}, "/tmp");
  const pid = state.pid;
  state.calls.length = 0;
  await sleep(150);
  const pings = state.calls.filter(([tool]) => tool === "list_windows");
  assert.ok(pings.length >= 2, `pinged ${pings.length} times`);
  assert.deepEqual(pings[0]?.[1], { pid });

  // A failed ping changes nothing.
  state.on = (tool) => (tool === "list_windows" ? { ok: false, code: "DRIVER_ERROR", text: "driver down" } : undefined);
  await sleep(100);
  assert.deepEqual([state.launches, state.ends], [1, 0]);
  state.on = undefined;

  // No ping while a call is in flight.
  let release: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const original = driver.call;
  driver.call = async (key, tool, args) => {
    if (tool === "browser_navigate") await slow;
    return await original(key, tool, args);
  };
  const pending = browser.callTool("c1", "open", { url: "https://example.com/x" }, "/tmp");
  await sleep(20);
  state.calls.length = 0;
  await sleep(120);
  assert.equal(state.calls.filter(([tool]) => tool === "list_windows").length, 0);
  release();
  await pending;
  driver.call = original;

  // The window ends KEEPALIVE after the last call; the lease is not held by it.
  assert.ok(leases.release("browser:u-keep", "c1"));
  await sleep(450);
  state.calls.length = 0;
  await sleep(150);
  assert.equal(state.calls.length, 0, "no pings after the window");

  // The person signing in by hand keeps it going too; stopping the browser stops the pings.
  await browser.openForLogin("/tmp");
  await sleep(100);
  assert.ok(state.calls.some(([tool]) => tool === "list_windows"));
  await browser.stop();
  state.calls.length = 0;
  await sleep(150);
  assert.deepEqual(tools(state.calls), []);
});

test("a browser left on the profile is bound when this session owns it, else closed before the one launch", async (t) => {
  const root = scratch("orphan");
  const profileDir = join(root, "profiles", "u-orphan");
  mkdirSync(join(profileDir, "Profile 1"), { recursive: true });
  writeFileSync(join(profileDir, "Profile 1", "Preferences"), JSON.stringify({ profile: { exit_type: "Crashed", exited_cleanly: false } }));
  // Chrome's command line, as pgrep sees it.
  const ours = browserProcess([`--user-data-dir=${profileDir}`]);
  t.after(() => kill(ours));
  await sleep(100);
  const processes = [browserProcess()];
  t.after(() => Promise.all(processes.map(kill)));
  const { driver, state } = fakeDriver({ processes });

  // (b) Gooko lost track of a browser its session still owns: bound as it is, nothing launched.
  const adopting = new BrowserController("u-orphan", driver, new LeaseManager(), { profileDir });
  const adopted = await adopting.callTool("c1", "snapshot", {}, "/tmp");
  assert.equal(adopted.ok, true);
  assert.deepEqual(state.calls.slice(0, 2), [
    ["list_windows", { pid: ours.pid }],
    ["get_browser_state", { pid: ours.pid, window_id: 7 }],
  ]);
  assert.deepEqual([state.launches, state.ends], [0, 0]);

  // (a) One no session owns (a driver that restarted left it): closed, the profile marked clean, launched once.
  state.calls.length = 0;
  state.on = (tool, args) =>
    tool === "get_browser_state" && args.pid === ours.pid
      ? {
          ok: false,
          refused: true,
          code: "browser_consent_required",
          text: "refused (browser_consent_required): Cua is not attached to this browser window yet.",
        }
      : undefined;
  const fresh = new BrowserController("u-orphan", driver, new LeaseManager(), { profileDir });
  const read = await fresh.callTool("c1", "snapshot", {}, "/tmp");
  assert.equal(read.ok, true, read.error);
  await within(
    ours.exitCode !== null || ours.signalCode !== null ? Promise.resolve() : new Promise((resolve) => ours.once("exit", resolve)),
    2_000,
    "the old browser's exit",
  );
  assert.equal(ours.signalCode, "SIGTERM");
  assert.deepEqual(tools(state.calls).slice(0, 4), ["list_windows", "get_browser_state", "browser_prepare", "list_windows"]);
  assert.deepEqual([state.launches, state.ends], [1, 0]);
  assert.equal(JSON.parse(readFileSync(join(profileDir, "Profile 1", "Preferences"), "utf8")).profile.exit_type, "Normal");
});

test("the browser's profile is where the driver keeps it, every profile of it is marked clean, and odd agent input fails early", async () => {
  assert.equal(cuaProfileDir("u1", "linux", { HOME: "/home/me" }), "/home/me/.local/state/cua-driver/browser-profiles/u1");
  assert.equal(cuaProfileDir("u1", "linux", { HOME: "/home/me", XDG_STATE_HOME: "/state" }), "/state/cua-driver/browser-profiles/u1");
  assert.match(cuaProfileDir("u1", "darwin"), /Library\/Application Support\/CuaDriver\/BrowserProfiles\/u1$/);

  const dir = scratch("profiles");
  for (const name of ["Default", "Profile 1", "Profile 12", "System Profile"]) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "Preferences"), JSON.stringify({ profile: { exit_type: "Crashed", exited_cleanly: false } }));
  }
  markProfileExitedCleanly(dir);
  const exit = (name: string) => JSON.parse(readFileSync(join(dir, name, "Preferences"), "utf8")).profile.exit_type;
  assert.deepEqual(["Default", "Profile 1", "Profile 12", "System Profile"].map(exit), ["Normal", "Normal", "Normal", "Crashed"]);

  const { driver, state } = fakeDriver({ processes: [] });
  const browser = new BrowserController("u-args", driver, new LeaseManager(), { profileDir: join(dir, "p") });
  const pointer = await browser.callTool("c1", "pointer", { action: "click", ref: "p1:1" }, "/tmp");
  assert.equal(pointer.code, "INVALID_ARGS");
  assert.match(pointer.error ?? "", /"hover" \| "right_click" \| "double_click" \| "scroll" \| "drag".*click tool/);
  assert.deepEqual(state.calls, []);
});

test("a system password dialog on screen is said as what is known, with the browser's own error", async () => {
  const { driver, state } = fakeDriver({ processes: [] });
  state.on = (tool) =>
    tool === "browser_prepare"
      ? { ok: false, refused: true, code: "browser_route_unavailable", text: "refused (browser_route_unavailable): an OS security prompt is open" }
      : undefined;
  const told: string[] = [];
  const browser = new BrowserController("u-dialog", driver, new LeaseManager(), {
    systemDialogOpen: async () => true,
    onSystemDialog: (id) => told.push(id),
    profileDir: join(scratch("dialog"), "p"),
  });
  const result = await browser.callTool("c1", "open", { url: "https://example.com" }, "/tmp");
  assert.equal(result.code, "SYSTEM_DIALOG_WAITING");
  assert.match(result.error ?? "", /system password dialog .*cannot start while it is.*Do not try to type the password/);
  assert.match(result.error ?? "", /an OS security prompt is open/);
  assert.deepEqual(told, ["c1"]);
});

/**
 * A driver that reads one window as 0.78 does: Markdown only unless `tree_format` asks for elements, and a `since` read
 * gives the changed rows only (none here) and names the focused row. Row [2] is a password field. `max_depth: 7`
 * stands for a diff whose rows were renumbered (`reindexed:`). An action's `observe` and `run_steps`' observe read the
 * same way; an observe with `include_accessibility_tree: false` is a screenshot with a snapshot id and no tree.
 */
function windowDriverBinary(dir: string): string {
  const bin = join(dir, "cua-driver");
  const server = `
if (process.argv[2] === "manifest") {
  console.log(JSON.stringify({ binary_version: "0.78.0", mcp_invocation: { args: ["mcp", "--legacy-mcp"] } }));
  process.exit(0);
}
let n = 0;
const read = (a) => {
  const snap = "s0000000" + ++n;
  const head = "window_id=7 pid=42 elements=4 snapshot_id=" + snap;
  const withElements = a.tree_format === "elements" || a.tree_format === "both";
  if (a.since) {
    const diff = a.max_depth === 7 ? "reindexed: rows renumbered" : "no change since " + a.since + "; rows and indices are as before";
    const focused = { element_index: 2, element_token: snap + ":2", role: "AXTextField" };
    return { structuredContent: { snapshot_id: snap, since: a.since, since_status: "no_change", tree_diff: diff, diff_counts: {}, focused_element: focused, ...(withElements ? { elements: [] } : {}) },
      content: [{ type: "text", text: head + "\\n\\n" + diff }] };
  }
  const tree = '- [0] AXWindow\\n  - [1] AXStaticText = "Sign in"\\n  - [2] AXTextField [actions=[confirm]]\\n  - [3] AXButton "OK" [actions=[press]]';
  const elements = [
    { element_index: 2, element_token: snap + ":2", role: "AXTextField", subrole: "AXSecureTextField", frame: { x: 100, y: 100, w: 200, h: 20 } },
    { element_index: 3, element_token: snap + ":3", role: "AXButton", label: "OK", frame: { x: 100, y: 140, w: 60, h: 20 } },
  ];
  return { structuredContent: { snapshot_id: snap, tree_format: a.tree_format ?? "markdown", tree_markdown: tree, ...(withElements ? { elements } : {}) },
    content: [{ type: "text", text: head + "\\n\\n" + tree }] };
};
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id === undefined) continue;
    let result = {};
    if (msg.method === "initialize") result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0" } };
    else if (msg.method === "tools/list")
      result = { tools: ["list_windows", "get_window_state", "type_text", "click", "run_steps"].map((name) => ({ name, inputSchema: { type: "object", properties: { session: {} } } })) };
    else if (msg.method === "tools/call") {
      const a = msg.params.arguments ?? {};
      if (msg.params.name === "get_window_state") result = read(a);
      else if (msg.params.name === "run_steps" && a.observe) {
        const state = a.observe.include_accessibility_tree === false ? { snapshot_id: "s99990001", pid: 42, window_id: 7 } : read(a.observe).structuredContent;
        result = { structuredContent: { ok: true, observation: { ok: true, state } }, content: [{ type: "text", text: "1 step ok" }] };
      } else result = { content: [{ type: "text", text: "done" }] };
    }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
  }
});
`;
  writeFileSync(bin, `#!${process.execPath}\n${server}`);
  chmodSync(bin, 0o755);
  return bin;
}

test("a password field stays one through 0.78's Markdown reads and diff reads: typing into it is refused", async (t) => {
  const root = scratch("cua-secure");
  const before = process.env.GOOKO_CUA_DRIVER_BIN;
  process.env.GOOKO_CUA_DRIVER_BIN = windowDriverBinary(root);
  const computer = new ComputerController(new LeaseManager());
  t.after(async () => {
    await computer.stop();
    if (before === undefined) delete process.env.GOOKO_CUA_DRIVER_BIN;
    else process.env.GOOKO_CUA_DRIVER_BIN = before;
  });
  const win = { pid: 42, window_id: 7 };
  const snapshotOf = (r: { data?: unknown }) => /snapshot_id=(s\d+)/.exec(JSON.stringify(r.data))?.[1];
  const type = (token: string) => computer.callTool("c1", "type_text", { ...win, element_token: token, text: "x", delivery_mode: "background" }, root);

  // The agent reads as the driver's guide says (Markdown by default): the field is still known as a password field.
  const first = await computer.callTool("c1", "get_window_state", win, root);
  const s1 = snapshotOf(first);
  assert.ok(s1);
  assert.equal((await type(`${s1}:2`)).code, "SECURE_FIELD_BLOCKED");
  assert.equal((await computer.callTool("c1", "click", { ...win, x: 150, y: 110, background: true }, root)).code, "SECURE_FIELD_BLOCKED");

  // A diff read names a new snapshot and none of the unchanged rows: row [2] is the same field under the new id.
  const s2 = snapshotOf(await computer.callTool("c1", "get_window_state", { ...win, since: "latest" }, root));
  assert.ok(s2 && s2 !== s1);
  assert.equal((await type(`${s2}:2`)).code, "SECURE_FIELD_BLOCKED");
  assert.equal((await type(`${s2}:3`)).ok, true);

  // Rows renumbered: which one is the field is not known until a full read, which the next read becomes.
  const s3 = snapshotOf(await computer.callTool("c1", "get_window_state", { ...win, since: "latest", max_depth: 7 }, root));
  assert.ok(s3);
  assert.equal((await type(`${s3}:3`)).code, "STALE_ELEMENT_TOKEN");
  const full = await computer.callTool("c1", "get_window_state", { ...win, since: "latest" }, root);
  assert.doesNotMatch(JSON.stringify(full.data), /no change since/);
  const s4 = snapshotOf(full);
  assert.ok(s4);
  assert.equal((await type(`${s4}:2`)).code, "SECURE_FIELD_BLOCKED");
  assert.equal((await type(`${s4}:3`)).ok, true);

  // An action's observe and run_steps' observe read the tree with its elements as well (each in a conversation of its
  // own, so no read before counts).
  const typeIn = (conversation: string, token: string) =>
    computer.callTool(conversation, "type_text", { ...win, element_token: token, text: "x", delivery_mode: "background" }, root);
  const latestSnapshot = async (conversation: string) =>
    snapshotOf(await computer.callTool(conversation, "get_window_state", { ...win, since: "latest", include_screenshot: false }, root));
  await computer.callTool("c1", "release_lease", {}, root);
  const clicked = await computer.callTool("c2", "click", { ...win, x: 150, y: 150, background: true, observe: {} }, root);
  assert.equal(clicked.ok, true);
  assert.equal((await typeIn("c2", `${await latestSnapshot("c2")}:2`)).code, "SECURE_FIELD_BLOCKED");
  const steps = { steps: [{ tool: "click", args: { ...win, x: 150, y: 150, background: true } }] };
  await computer.callTool("c2", "release_lease", {}, root);
  assert.equal((await computer.callTool("c3", "run_steps", { ...steps, observe: true }, root)).ok, true);
  assert.equal((await typeIn("c3", `${await latestSnapshot("c3")}:2`)).code, "SECURE_FIELD_BLOCKED");

  // A screenshot-only observe says nothing of the fields: the read before stands, and its snapshot id gives no token.
  const shot = await computer.callTool("c3", "run_steps", { ...steps, observe: { include_accessibility_tree: false } }, root);
  assert.equal(shot.ok, true);
  assert.equal((await typeIn("c3", "s99990001:3")).code, "STALE_ELEMENT_TOKEN");
});

test("the computer counts a refusal without isError as a failure, and passes the driver's code and next step on", async (t) => {
  const root = scratch("cua-computer");
  const bin = fakeDriverBinary(root, ["mcp", "--legacy-mcp"], false, {
    // As 0.78 answers a window that is gone, and an action refused before it was done (no isError).
    get_window_state: {
      isError: true,
      structuredContent: { code: "tool_invocation_failed" },
      content: [{ type: "text", text: "Window target pid 999999, window_id 1 is stale or no longer running; refresh list_windows." }],
    },
    click: {
      structuredContent: { status: "refused", refusal: { code: "target_occluded", message: "another window covers the target" }, hint: "Raise it first." },
      content: [{ type: "text", text: "refused (target_occluded): another window covers the target" }],
    },
    get_accessibility_tree: { content: [{ type: "text", text: "{}" }] },
  });
  const before = process.env.GOOKO_CUA_DRIVER_BIN;
  process.env.GOOKO_CUA_DRIVER_BIN = bin;
  const computer = new ComputerController(new LeaseManager());
  t.after(async () => {
    await computer.stop();
    if (before === undefined) delete process.env.GOOKO_CUA_DRIVER_BIN;
    else process.env.GOOKO_CUA_DRIVER_BIN = before;
  });

  const gone = await computer.callTool("c1", "get_window_state", { pid: 999999, window_id: 1 }, root);
  assert.deepEqual(
    [gone.ok, gone.code, gone.reason, gone.next_step, gone.driver_code],
    [false, "CUA_UNAVAILABLE", "window_gone", "rediscover_windows", "tool_invocation_failed"],
  );

  const refused = await computer.callTool("c1", "click", { pid: 1, window_id: 2, x: 5, y: 5, background: true }, root);
  assert.equal(refused.ok, false);
  assert.equal(refused.driver_code, "target_occluded");
  assert.match(refused.error ?? "", /another window covers the target\nNext: Raise it first\./);

  // Retired upstream: neither offered nor run.
  const listed = await computer.listTools();
  assert.equal(listed.ok && listed.tools?.some((tool) => tool.name === "get_accessibility_tree"), false);
  assert.equal((await computer.callTool("c1", "get_accessibility_tree", {}, root)).code, "NOT_AVAILABLE");
});
