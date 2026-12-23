import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BrowserController, type DriverResult, markProfileExitedCleanly, pickBrowserWindow } from "../src/browser-control.ts";
import { validateBrowserUrl } from "../src/browser-urls.ts";
import {
  extractBatchObservation,
  extractHotkeyKeys,
  extractRunSteps,
  inspectRunScript,
  inspectRunSteps,
  parseHealthReport,
  parseUpdateCheck,
  scanScript,
  scriptWaitMs,
} from "../src/computer-batch.ts";
import { MUTATING_COMPUTER_TOOLS, parsePermissionText } from "../src/computer-control.ts";
import { classifyDriverError } from "../src/computer-errors.ts";
import { BLOCKED_CHORDS, isBlockedHotkey, normalizeHotkeyChord } from "../src/computer-hotkeys.ts";
import { SESSION_TOOLS } from "../src/computer-sessions.ts";
import { SnapshotTracker } from "../src/computer-snapshots.ts";
import { CUA_DAEMON_LABEL, daemonPlist, driverPolicy, parseDaemonStatus } from "../src/cua-daemon.ts";
import { isAutomationAllowed } from "../src/gooko.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import { LeaseManager } from "../src/lease.ts";
import { loadSettings, saveSettings } from "../src/settings.ts";

test("LeaseManager enforces exclusive ownership, renewal, expiry, and releaseAll", () => {
  const leases = new LeaseManager();
  const a1 = leases.acquire("browser:u-test", "main", 10_000, 1_000);
  assert.equal(a1.ok, true);

  // Another conversation is rejected while lease is active.
  const b1 = leases.acquire("browser:u-test", "sess-1", 10_000, 5_000);
  assert.equal(b1.ok, false);
  if (!b1.ok) {
    assert.equal(b1.holder, "main");
    assert.equal(b1.retryAfterMs, 6_000);
  }

  // Same holder renews cleanly; independent resource is unaffected.
  const a2 = leases.acquire("browser:u-test", "main", 10_000, 6_000);
  assert.equal(a2.ok, true);
  assert.equal(leases.acquire("computer", "sess-1", 10_000, 6_000).ok, true);

  // Expiry hands ownership cleanly to waiting holder.
  const b2 = leases.acquire("browser:u-test", "sess-1", 10_000, 20_000);
  assert.equal(b2.ok, true);

  leases.releaseAll("sess-1");
  assert.equal(leases.inspect("browser:u-test", 21_000), undefined);
  assert.equal(leases.inspect("computer", 21_000), undefined);
});

test("validateBrowserUrl allows http(s) and Surge fake-IP while blocking unsafe schemes and metadata hosts", () => {
  assert.equal(validateBrowserUrl("https://github.com/acme").ok, true);
  assert.equal(validateBrowserUrl("http://127.0.0.1:5199").ok, true);
  assert.equal(validateBrowserUrl("http://198.18.0.42:8080").ok, true);

  assert.equal(validateBrowserUrl("file:///etc/passwd").ok, false);
  assert.equal(validateBrowserUrl("chrome://settings").ok, false);
  assert.equal(validateBrowserUrl("javascript:alert(1)").ok, false);
  assert.equal(validateBrowserUrl("http://169.254.169.254/latest/meta-data/").ok, false);
  assert.equal(validateBrowserUrl("http://metadata.google.internal/computeMetadata/v1/").ok, false);
  assert.equal(validateBrowserUrl("http://metadata.google.internal./computeMetadata/v1/").ok, false);
  assert.equal(validateBrowserUrl("http://[::ffff:169.254.169.254]/latest/meta-data/").ok, false);
});

test("isBlockedHotkey normalizes aliases and blocks lock/logout/sleep chords while allowing app shortcuts", () => {
  assert.equal(normalizeHotkeyChord(["Command", "Control", "Q"]), "cmd+ctrl+q");
  assert.equal(isBlockedHotkey(["cmd", "ctrl", "q"]), true);
  assert.equal(isBlockedHotkey(["Meta", "Control", "q"]), true);
  assert.equal(isBlockedHotkey(["Shift", "Command", "Q"]), true);
  assert.equal(isBlockedHotkey(["Option", "Command", "Eject"]), true);

  assert.equal(isBlockedHotkey(["cmd", "c"]), false);
  assert.equal(isBlockedHotkey(["cmd", "shift", "p"]), false);
  assert.equal(isBlockedHotkey(["ctrl", "c"]), false);
});

test("SnapshotTracker enforces token freshness, blocks secure fields by token and rect, and keeps read scope", () => {
  const tracker = new SnapshotTracker();
  tracker.recordObservation(
    "main",
    42,
    99,
    {
      elements: [
        { element_token: "tok-btn", role: "AXButton", frame: { x: 10, y: 10, width: 80, height: 30 } },
        { element_token: "tok-pwd", role: "AXSecureTextField", frame: { x: 10, y: 60, width: 200, height: 30 } },
      ],
    },
    { query: "Submit", max_elements: 40, max_depth: 6 },
  );

  // Fresh non-secure token passes.
  assert.equal(tracker.validateMutation("main", { pid: 42, window_id: 99, element_token: "tok-btn" }).ok, true);

  // Secure field blocked by token and by coordinates.
  const byTok = tracker.validateMutation("main", { pid: 42, window_id: 99, element_token: "tok-pwd" });
  assert.equal(byTok.ok, false);
  if (!byTok.ok) assert.equal(byTok.code, "SECURE_FIELD_BLOCKED");

  const byCoord = tracker.validateMutation("main", { pid: 42, window_id: 99, x: 50, y: 75 });
  assert.equal(byCoord.ok, false);
  if (!byCoord.ok) assert.equal(byCoord.code, "SECURE_FIELD_BLOCKED");

  // Windowless coordinate mutation still blocks secure frames tracked for this conversation.
  const windowlessCoord = tracker.validateMutation("main", { x: 50, y: 75 });
  assert.equal(windowlessCoord.ok, false);
  if (!windowlessCoord.ok) assert.equal(windowlessCoord.code, "SECURE_FIELD_BLOCKED");

  // Partial target (pid without window_id, or window_id without pid) still blocks secure frames and tokens.
  const pidOnlyCoord = tracker.validateMutation("main", { pid: 42, x: 50, y: 75 });
  assert.equal(pidOnlyCoord.ok, false);
  if (!pidOnlyCoord.ok) assert.equal(pidOnlyCoord.code, "SECURE_FIELD_BLOCKED");
  const windowOnlyCoord = tracker.validateMutation("main", { window_id: 99, x: 50, y: 75 });
  assert.equal(windowOnlyCoord.ok, false);
  if (!windowOnlyCoord.ok) assert.equal(windowOnlyCoord.code, "SECURE_FIELD_BLOCKED");
  const pidOnlyTok = tracker.validateMutation("main", { pid: 42, element_token: "tok-pwd" });
  assert.equal(pidOnlyTok.ok, false);
  if (!pidOnlyTok.ok) assert.equal(pidOnlyTok.code, "SECURE_FIELD_BLOCKED");

  // Windowless invalidation invalidates tracked tokens for this conversation.
  tracker.invalidate("main", undefined, undefined);
  const staleAfterWindowless = tracker.validateMutation("main", { pid: 42, window_id: 99, element_token: "tok-btn" });
  assert.equal(staleAfterWindowless.ok, false);
  if (!staleAfterWindowless.ok) assert.equal(staleAfterWindowless.code, "STALE_ELEMENT_TOKEN");
  assert.deepEqual(tracker.getScope("main", 42, 99), { query: "Submit", max_elements: 40, max_depth: 6 });

  // Line-by-line permission text parsing does not poison granted permissions when another is not granted.
  const mixed = parsePermissionText("Accessibility: granted\nScreen Recording: not granted");
  assert.equal(mixed.accessibility, true);
  assert.equal(mixed.screenRecording, false);
});

// What cua-driver 0.73 returns (recorded from a real `get_window_state` / `run_steps` on a password dialog): tokens are
// `<snapshot_id>:<row>` and appear in no field of the default Markdown read, which every token click was refused against.
test("SnapshotTracker: a narrowed read keeps a password field off limits, and a target named like one is refused", () => {
  const tracker = new SnapshotTracker();
  const pin = {
    element_index: 2,
    element_token: "s1:2",
    role: "AXTextField",
    subrole: "AXSecureTextField",
    label: "PIN",
    frame: { x: 10, y: 10, w: 100, h: 20 },
  };
  const ok = (snap: string) => ({ element_index: 3, element_token: `${snap}:3`, role: "AXButton", label: "OK", frame: { x: 10, y: 50, w: 40, h: 20 } });
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s1", elements: [pin, ok("s1")] });

  // A read narrowed by `query` lists the button only: the field's row is not taken unseen, nor its point.
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s2", elements: [ok("s2")] }, { query: "OK" });
  assert.equal(tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s2:3" }).ok, true);
  const unseen = tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s2:2" });
  assert.equal(!unseen.ok && unseen.code, "STALE_ELEMENT_TOKEN");
  const point = tracker.validateMutation("c", { pid: 1, window_id: 2, x: 20, y: 15 });
  assert.equal(!point.ok && point.code, "SECURE_FIELD_BLOCKED");

  // Named instead of given by token: by its role, by the label it was seen with, or by a name that says password on a
  // text field. A button named "Forgot password" is not one.
  const named = (args: Record<string, unknown>) => tracker.validateMutation("c", { pid: 1, window_id: 2, ...args });
  for (const args of [{ role: "AXSecureTextField" }, { role: "textfield", name: "PIN" }, { name: "Password" }, { role: "textfield", name: "密码" }]) {
    const r = named(args);
    assert.equal(!r.ok && r.code, "SECURE_FIELD_BLOCKED", JSON.stringify(args));
  }
  assert.equal(named({ role: "button", name: "Forgot password" }).ok, true);
  assert.equal(named({ role: "textfield", name: "Email" }).ok, true);
});

test("SnapshotTracker keeps a password field through diff reads, unless the diff lists that row as something else", () => {
  const field = (snap: string, secure: boolean) => ({
    element_index: 2,
    element_token: `${snap}:2`,
    role: "AXTextField",
    ...(secure ? { subrole: "AXSecureTextField" } : {}),
    frame: { x: 10, y: 10, w: 100, h: 20 },
  });
  const diff = (snap: string, since: string, elements: unknown[]) => ({ snapshot_id: snap, since, tree_diff: "~ [2]", diff_counts: {}, elements });
  const tracker = new SnapshotTracker();
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s1", elements: [field("s1", true)] });
  tracker.recordObservation("c", 1, 2, diff("s2", "s1", []));
  const kept = tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s2:2" });
  assert.equal(!kept.ok && kept.code, "SECURE_FIELD_BLOCKED", "an unchanged row keeps what it was");
  tracker.recordObservation("c", 1, 2, diff("s3", "s2", [field("s3", false)]));
  assert.equal(tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s3:2" }).ok, true, "the diff says the row is a plain field now");

  // A diff against a read not recorded here (a run_script read in between), or with nothing recorded: its rows cannot
  // be told apart, so no token is taken until a full read, and the next read is sent without `since`.
  tracker.recordObservation("c", 1, 2, { snapshot_id: "s4", elements: [field("s4", true)] });
  assert.equal(tracker.sinceFor("c", 1, 2, "latest"), "s4");
  tracker.recordObservation("c", 1, 2, diff("s6", "s5", []));
  const unknownBase = tracker.validateMutation("c", { pid: 1, window_id: 2, element_token: "s6:2" });
  assert.equal(!unknownBase.ok && unknownBase.code, "STALE_ELEMENT_TOKEN");
  assert.equal(tracker.sinceFor("c", 1, 2, "latest"), undefined);
  tracker.recordObservation("c", 9, 9, diff("s7", "s1", []));
  assert.equal(tracker.validateMutation("c", { pid: 9, window_id: 9, element_token: "s7:2" }).ok, false, "a diff with nothing recorded");
  assert.equal(tracker.sinceFor("c", 8, 8, "latest"), undefined, "a window never read is read in full");

  // A full read that writes `diff_counts: null` is not a diff; a row written with a leading zero is not a row.
  const button = { element_index: 1, element_token: "s8:1", role: "AXButton", label: "OK" };
  tracker.recordObservation("c", 3, 3, { snapshot_id: "s8", diff_counts: null, elements: [button, field("s8", true)] });
  assert.equal(tracker.validateMutation("c", { pid: 3, window_id: 3, element_token: "s8:1" }).ok, true);
  assert.equal(tracker.validateMutation("c", { pid: 3, window_id: 3, element_token: "s8:02" }).ok, false);
});

test("SnapshotTracker accepts cua-driver's snapshot tokens from Markdown, diff and elements reads", () => {
  const header = "window_id=186318 pid=29362 elements=5 snapshot_id=s00000002 ui_tree_revision=1797558080689562";
  const tree = '- [0] AXWindow [actions=[raise]]\n  - [2] AXTextField [actions=[confirm]]\n  - [3] AXButton "OK" [actions=[press]]\n';
  const markdown = { pid: 29362, window_id: 186318, snapshot_id: "s00000002", tree_format: "markdown", tree_markdown: tree };

  const tracker = new SnapshotTracker();
  tracker.recordObservation("c", 29362, 186318, markdown);
  assert.equal(tracker.validateMutation("c", { element_token: "s00000002:3" }).ok, true, "a row of the read, no pid or window_id given");
  assert.equal(tracker.validateMutation("c", { pid: 29362, window_id: 186318, element_token: "s00000002:3" }).ok, true);
  const other = tracker.validateMutation("c", { element_token: "s00000001:3" });
  assert.equal(!other.ok && other.code, "STALE_ELEMENT_TOKEN", "an older snapshot's token");
  assert.equal(tracker.validateMutation("c", { element_token: "s00000002:x" }).ok, false);
  assert.equal(tracker.validateMutation("elsewhere", { element_token: "s00000002:3" }).ok, false, "another conversation's read");

  // The text form alone (header + tree) is enough as well.
  const fromText = new SnapshotTracker();
  fromText.recordObservation("c", 29362, 186318, `${header}\nelement_token for row [N] = s00000002:N (row [1] is "s00000002:1")\n\n${tree}`);
  assert.equal(fromText.validateMutation("c", { element_token: "s00000002:3" }).ok, true);

  // A diff read gives a new snapshot for the same rows; the one before is stale.
  tracker.recordObservation("c", 29362, 186318, {
    ...markdown,
    snapshot_id: "s00000003",
    since: "s00000002",
    invalidated_snapshot_ids: ["s00000002"],
    tree_markdown: undefined,
    tree_diff:
      "no change since s00000002; focused element is [2] AXTextField. Rows and indices are as before; use snapshot_id s00000003 in element_tokens (s00000003:N).",
  });
  assert.equal(tracker.validateMutation("c", { element_token: "s00000003:3" }).ok, true);
  assert.equal(tracker.validateMutation("c", { element_token: "s00000002:3" }).ok, false);

  // An action on the window stales its tokens until the next read.
  tracker.invalidate("c", undefined, undefined);
  assert.equal(tracker.validateMutation("c", { element_token: "s00000003:3" }).ok, false);

  // `tree_format: "elements"`: the password field is `AXTextField` with subrole `AXSecureTextField`, frame in x/y/w/h.
  tracker.recordObservation("c", 29362, 186318, {
    pid: 29362,
    window_id: 186318,
    snapshot_id: "s00000005",
    elements: [
      { element_index: 2, element_token: "s00000005:2", role: "AXTextField", subrole: "AXSecureTextField", frame: { x: 769, y: 336, w: 382, h: 26 } },
      { element_index: 3, element_token: "s00000005:3", role: "AXButton", label: "OK", frame: { x: 1069, y: 380, w: 82, h: 26 } },
    ],
  });
  const byToken = tracker.validateMutation("c", { element_token: "s00000005:2" });
  assert.equal(!byToken.ok && byToken.code, "SECURE_FIELD_BLOCKED");
  const byPoint = tracker.validateMutation("c", { pid: 29362, window_id: 186318, x: 800, y: 345 });
  assert.equal(!byPoint.ok && byPoint.code, "SECURE_FIELD_BLOCKED");
  assert.equal(tracker.validateMutation("c", { element_token: "s00000005:3" }).ok, true);

  // `run_steps` with `observe`: the read is under `observation.state`.
  const batch = extractBatchObservation(
    {
      ok: true,
      steps: [{ index: 0, ok: true, tool: "move_cursor" }],
      observation: { ok: true, tool: "get_window_state", state: { ...markdown, snapshot_id: "s00000004" } },
    },
    { pid: 29362, window_id: 186318, observe: { include_screenshot: false } },
    [],
  );
  assert.equal(batch?.pid, 29362);
  assert.equal(batch?.windowId, 186318);
  tracker.recordObservation("c", batch?.pid, batch?.windowId, batch?.payload);
  assert.equal(tracker.validateMutation("c", { element_token: "s00000004:3" }).ok, true);
});

test("classifyDriverError recognizes macOS per-app AXError -25211, screen lock, and window loss", () => {
  const denied = classifyDriverError("AXUIElementCopyAttributeValue failed with kAXErrorAPIDisabled (-25211)");
  assert.equal(denied.code, "CUA_UNAVAILABLE");
  assert.equal(denied.reason, "app_control_not_allowed");
  assert.equal(denied.nextStep, "check_permissions");

  const locked = classifyDriverError("Cannot deliver foreground input: screen is locked");
  assert.equal(locked.code, "CUA_UNAVAILABLE");
  assert.equal(locked.reason, "screen_locked");

  const gone = classifyDriverError("Window not found for pid 123");
  assert.equal(gone.code, "CUA_UNAVAILABLE");
  assert.equal(gone.reason, "window_gone");

  const asleep = classifyDriverError("refused (display_asleep): the display is off");
  assert.deepEqual([asleep.code, asleep.reason, asleep.nextStep], ["CUA_UNAVAILABLE", "display_asleep", "retry"]);
  const prompt = classifyDriverError("refused (security_prompt_protected): input would land on a macOS security prompt");
  assert.deepEqual([prompt.code, prompt.reason, prompt.nextStep], ["REFUSED", "security_prompt", "ask_person"]);
  const policy = classifyDriverError("hotkey failed: Permission denied: user policy: tool 'hotkey' is not allowed by the Rego policy");
  assert.deepEqual([policy.code, policy.reason], ["REFUSED", "policy"]);
});

test("the cua-driver daemon runs under launchd with a policy that refuses every blocked chord and the driver's settings", () => {
  const policy = driverPolicy();
  assert.match(policy, /^package cua\.policy$/m);
  for (const chord of BLOCKED_CHORDS) assert.ok(policy.includes(JSON.stringify(chord)), chord);
  assert.match(policy, /denied_tools := \{"install_extension", "install_ffmpeg", "set_config"\}/);
  assert.match(policy, /"command": "cmd"/);
  assert.match(policy, /input\.arguments\.modifiers/);

  const plist = daemonPlist("/Applications/CuaDriver.app/Contents/MacOS/cua-driver", "/Users/a&b/.gooko/server/cua-driver-policy.rego", "/tmp/cua.log");
  assert.ok(plist.includes(`<string>${CUA_DAEMON_LABEL}</string>`));
  assert.ok(plist.includes("<key>CUA_DRIVER_POLICY_FILE</key>\n    <string>/Users/a&amp;b/.gooko/server/cua-driver-policy.rego</string>"));
  assert.ok(plist.includes("<string>serve</string>"));
  // With its gate the driver refuses the browser too until both permissions are there, and opens a guide of its own.
  assert.ok(plist.includes("<string>--no-permissions-gate</string>"));

  const sha = "4070e61169b4f0495a74116aabcf4c002a4967381c54a7e69cfa251f7af50aba";
  assert.deepEqual(
    parseDaemonStatus(`Cua Driver daemon is running
  socket: /Users/x/Library/Caches/cua-driver/cua-driver.sock
  pid: 59725
  tool calls: open
  permission mode: standard (built_in_default)
  user policy: configured=true, active=true, valid=true
  user policy sha256: ${sha}
  managed policy: configured=false, active=false, valid=true`),
    { running: true, pid: 59725, policyActive: true, policyValid: true, policySha: sha },
  );
  assert.deepEqual(parseDaemonStatus("Cua Driver daemon is not running"), { running: false, policyActive: false, policyValid: true });
});

test("settings default browserControl and computerControl to main+session only (routines off) and persist updates", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-auto-settings-"));
  try {
    const home = gookoHome({ GOOKO_HOME: dir });
    prepareHome(home);
    const initial = loadSettings(home);
    assert.deepEqual(initial.browserControl, { enabled: true, scopes: { main: true, session: true, run: false } });
    assert.deepEqual(initial.computerControl, { enabled: true, scopes: { main: true, session: true, run: false } });

    const saved = saveSettings(home, {
      browserControl: { enabled: false, scopes: { main: true, session: false, run: false } },
      computerControl: { enabled: true, scopes: { main: true, session: true, run: true } },
    });
    assert.deepEqual(saved.browserControl, { enabled: false, scopes: { main: true, session: false, run: false } });
    assert.deepEqual(saved.computerControl, { enabled: true, scopes: { main: true, session: true, run: true } });

    assert.equal(isAutomationAllowed(initial.browserControl, "main"), true);
    assert.equal(isAutomationAllowed(initial.browserControl, "session"), true);
    assert.equal(isAutomationAllowed(initial.browserControl, "run"), false);
    assert.equal(isAutomationAllowed(saved.browserControl, "main"), false);
    assert.equal(isAutomationAllowed(saved.computerControl, "run"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the computer is taken in turn: a second conversation waits for the first, a third waits behind it", async () => {
  const leases = new LeaseManager();
  assert.ok(leases.acquire("computer", "a", 60_000).ok);
  const order: string[] = [];
  const b = leases.acquireInTurn("computer", "b", { timeoutMs: 2_000, pollMs: 10 }).then((r) => order.push(`b:${r.ok}`));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const c = leases.acquireInTurn("computer", "c", { timeoutMs: 2_000, pollMs: 10 }).then((r) => order.push(`c:${r.ok}`));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(order, []);
  leases.release("computer", "a");
  await b;
  assert.deepEqual(order, ["b:true"]);
  leases.release("computer", "b");
  await c;
  assert.deepEqual(order, ["b:true", "c:true"]);

  // Waiting ends when the time is up or the turn is over, and says who holds it.
  const late = await leases.acquireInTurn("computer", "d", { timeoutMs: 30, pollMs: 10 });
  assert.equal(late.ok, false);
  assert.equal(!late.ok && late.holder, "c");
  let running = true;
  const stopped = leases.acquireInTurn("computer", "e", { timeoutMs: 5_000, pollMs: 10, wanted: () => running });
  running = false;
  assert.equal((await stopped).ok, false);
});

test("the holder renews wherever it stands, and a stopped turn never takes the computer", async () => {
  const leases = new LeaseManager();
  assert.ok(leases.acquire("computer", "a", 60_000).ok);
  const waiting = leases.acquireInTurn("computer", "b", { timeoutMs: 500, pollMs: 10 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await leases.acquireInTurn("computer", "a", { timeoutMs: 100, pollMs: 10 })).ok, true);
  assert.equal((await waiting).ok, false);
  leases.release("computer", "a");
  assert.equal((await leases.acquireInTurn("computer", "c", { timeoutMs: 100, pollMs: 10, wanted: () => false })).ok, false);
  assert.equal(leases.inspect("computer"), undefined);
});

test("a person's browser starts on their cua-driver profile in their own session, and binds again (no restart) when the binding went stale", async () => {
  const calls: [string, string, Record<string, unknown>][] = [];
  const pid = process.pid;
  let staleOnce = false;
  let unboundOnce = false;
  const driver = {
    installed: () => true,
    end: async (key: string) => void calls.push([key, "end", {}]),
    call: async (key: string, tool: string, args: Record<string, unknown>): Promise<DriverResult> => {
      calls.push([key, tool, args]);
      if (tool === "browser_prepare") return { ok: true, text: "", data: { prepared_pid: pid } };
      if (tool === "list_windows") return { ok: true, text: "", data: { windows: [{ window_id: 7 }] } };
      if (tool === "get_browser_state" && args.pid) {
        return { ok: true, text: "", data: { target_id: `bt-${pid}`, tabs: [{ tab_id: "t1", active: true }, { tab_id: "t2" }] } };
      }
      if (tool === "browser_click" && staleOnce) {
        staleOnce = false;
        return { ok: false, code: "browser_binding_stale", text: "refused (browser_binding_stale)" };
      }
      if (tool === "browser_click" && unboundOnce) {
        unboundOnce = false;
        // As the driver says it once its session idled out and ended the binding (no code of its own).
        return {
          ok: false,
          text: `target bt-${pid} is not a live binding in this session — re-run get_browser_state with pid + window_id\nNext: The browser window or process changed since you bound it.`,
        };
      }
      return { ok: true, text: "done" };
    },
  };
  const browser = new BrowserController("u-bob", driver, new LeaseManager());
  assert.equal((await browser.callTool("c1", "open", { url: "https://example.com" }, "/tmp")).ok, true);
  assert.deepEqual(
    calls.map(([key, tool]) => `${key} ${tool}`),
    [
      "browser:u-bob browser_prepare",
      "browser:u-bob list_windows",
      "browser:u-bob get_browser_state",
      "browser:u-bob browser_motion_policy",
      "browser:u-bob browser_navigate",
    ],
  );
  assert.deepEqual(calls[0]?.[2].profile, { mode: "isolated_named", name: "u-bob" });
  assert.deepEqual(calls[3]?.[2], { target_id: `bt-${process.pid}`, tab_id: "t1", mode: "reduce" });
  assert.deepEqual(calls[4]?.[2], { target_id: `bt-${process.pid}`, tab_id: "t1", url: "https://example.com/" });
  assert.equal((await browser.callTool("c2", "click", { ref: "p1:3" }, "/tmp")).code, "RESOURCE_BUSY");
  assert.equal((await browser.callTool("c1", "open", { url: "http://169.254.169.254/" }, "/tmp")).code, "URL_BLOCKED");

  // Agent can explicitly restore default animations on a tab via `motion`, and invalid modes fail before lease.
  assert.equal((await browser.callTool("c2", "motion", { mode: "bogus" }, "/tmp")).code, "INVALID_ARGS");
  assert.equal((await browser.callTool("c1", "motion", { mode: "default" }, "/tmp")).ok, true);
  assert.deepEqual(calls.at(-1), ["browser:u-bob", "browser_motion_policy", { mode: "default", target_id: `bt-${process.pid}`, tab_id: "t1" }]);

  // Repeated calls on the same tab do not resend `browser_motion_policy`, while a different tab applies it once lazily.
  // After an action that may open a tab, one bind looks at the tabs.
  calls.length = 0;
  assert.equal((await browser.callTool("c1", "click", { ref: "p1:1" }, "/tmp")).ok, true);
  assert.deepEqual(
    calls.map(([, tool]) => tool),
    ["browser_click", "get_browser_state"],
  );
  calls.length = 0;
  assert.equal((await browser.callTool("c1", "click", { ref: "p2:1", tab: "t2" }, "/tmp")).ok, true);
  assert.deepEqual(
    calls.map(([, tool]) => tool),
    ["browser_motion_policy", "browser_click", "get_browser_state"],
  );
  assert.deepEqual(calls[0]?.[2], { target_id: `bt-${process.pid}`, tab_id: "t2", mode: "reduce" });

  // The binding went stale while the browser runs: bound again and the click made once more, in the same browser.
  // No session ended, nothing started again; what the agent passed for the session or target is not used.
  staleOnce = true;
  calls.length = 0;
  const clickedSameIds = await browser.callTool("c1", "click", { ref: "p1:3", session: "mine", target_id: "x" }, "/tmp");
  assert.equal(clickedSameIds.ok, true);
  assert.deepEqual(
    calls.map(([, tool]) => tool),
    ["browser_click", "list_windows", "get_browser_state", "browser_click", "get_browser_state"],
  );
  assert.deepEqual(calls[3]?.[2], { ref: "p1:3", target_id: `bt-${process.pid}`, tab_id: "t1" });
  assert.equal(calls.filter(([, tool]) => tool === "browser_prepare" || tool === "end").length, 0);

  // A refusal that is not about the binding (a stale ref) is the agent's to fix: said as it is, nothing done about it.
  calls.length = 0;
  const original = driver.call;
  driver.call = async (key, tool, args) =>
    tool === "browser_click"
      ? { ok: false, code: "browser_ref_stale", refused: true, text: "refused (browser_ref_stale): ref p1:3 is stale" }
      : original(key, tool, args);
  const staleRef = await browser.callTool("c1", "click", { ref: "p1:3" }, "/tmp");
  driver.call = original;
  assert.equal(staleRef.code, "browser_ref_stale");
  assert.deepEqual(
    calls.map(([, tool]) => tool),
    [],
  );

  // The binding gone with the driver's session (no code of its own): bound again the same way.
  unboundOnce = true;
  calls.length = 0;
  assert.equal((await browser.callTool("c1", "click", { ref: "p1:3" }, "/tmp")).ok, true);
  assert.deepEqual(
    calls.map(([, tool]) => tool),
    ["browser_click", "list_windows", "get_browser_state", "browser_click", "get_browser_state"],
  );
  assert.equal(pid, process.pid);
  await browser.stop();
  assert.deepEqual(calls.at(-1), ["browser:u-bob", "end", {}]);
});

test("pickBrowserWindow skips hidden untitled Chrome helper windows and openForLogin resets stale sessions cleanly", async () => {
  assert.equal(
    pickBrowserWindow([
      { window_id: 10288, layer: 0, is_on_screen: false, title: "", z_index: null, bounds: { width: 1038, height: 458 } },
      { window_id: 10273, layer: 0, is_on_screen: true, title: "Blockaid Docs", z_index: 0, bounds: { width: 1200, height: 959 } },
    ]),
    10273,
  );
  assert.equal(pickBrowserWindow([{ window_id: 7 }]), 7);
  assert.equal(pickBrowserWindow([]), undefined);

  const calls: [string, Record<string, unknown>][] = [];
  let prepareFailOnce = true;
  const driver = {
    installed: () => true,
    end: async () => void calls.push(["end", {}]),
    call: async (_key: string, tool: string, args: Record<string, unknown>): Promise<DriverResult> => {
      calls.push([tool, args]);
      if (tool === "browser_prepare") {
        if (prepareFailOnce) {
          prepareFailOnce = false;
          return { ok: false, code: "browser_binding_stale", text: "refused (browser_binding_stale): browser process 83644 arguments are unavailable" };
        }
        return { ok: true, text: "", data: { prepared_pid: process.pid } };
      }
      if (tool === "list_windows") {
        return {
          ok: true,
          text: "",
          data: {
            windows: [
              { window_id: 10288, layer: 0, is_on_screen: false, title: "", z_index: null },
              { window_id: 10273, layer: 0, is_on_screen: true, title: "Sign in", z_index: 0 },
            ],
          },
        };
      }
      if (tool === "get_browser_state") return { ok: true, text: "", data: { target_id: "bt-1", tabs: [{ tab_id: "t1", active: true }] } };
      if (tool === "bring_to_front") return { ok: true, text: "", data: { activated: true, window_id: args.window_id } };
      return { ok: true, text: "" };
    },
  };
  const browser = new BrowserController("u-login-test", driver, new LeaseManager());
  const status = await browser.openForLogin("/tmp");
  assert.equal(status.running, true);
  assert.deepEqual(
    calls.map(([tool]) => tool),
    ["browser_prepare", "end", "browser_prepare", "list_windows", "get_browser_state", "bring_to_front"],
  );
  assert.deepEqual(calls.at(-1), ["bring_to_front", { pid: process.pid, window_id: 10273 }]);
});

test("the sign-in window opens without the Accessibility permission, and still fails when it stayed behind", async () => {
  // What cua-driver 0.78.0 answered without the permission: in front, but the focused window cannot be read.
  let inFront = true;
  const driver = {
    installed: () => true,
    end: async () => undefined,
    call: async (_key: string, tool: string): Promise<DriverResult> => {
      if (tool === "browser_prepare") return { ok: true, text: "", data: { prepared_pid: process.pid } };
      if (tool === "list_windows") return { ok: true, text: "", data: { windows: [{ window_id: 7, layer: 0, is_on_screen: true, title: "" }] } };
      if (tool === "get_browser_state") return { ok: true, text: "", data: { target_id: "bt-1", tabs: [{ tab_id: "t1", active: true }] } };
      if (tool !== "bring_to_front") return { ok: true, text: "" };
      return {
        ok: false,
        code: "bring_to_front_exact_window_unverified",
        text: "not verified",
        data: { process_activated: true, exact_window_effect: { front_in_process_on_display: inFront }, observed: { focused_window_id: null } },
      };
    },
  };
  const browser = new BrowserController("u-login-unseen", driver, new LeaseManager());
  assert.equal((await browser.openForLogin("/tmp")).running, true);
  inFront = false;
  await assert.rejects(browser.openForLogin("/tmp"), /bring the browser to the front/);
  await browser.stop();
});

test("a browser opening on a 'Restore pages?' bubble binds its tab window, and a crashed profile is marked clean before launch", async () => {
  const calls: [string, Record<string, unknown>][] = [];
  const driver = {
    installed: () => true,
    end: async () => undefined,
    call: async (_key: string, tool: string, args: Record<string, unknown>): Promise<DriverResult> => {
      calls.push([tool, args]);
      if (tool === "browser_prepare") return { ok: true, text: "", data: { prepared_pid: process.pid } };
      if (tool === "list_windows") {
        return {
          ok: true,
          text: "",
          data: {
            windows: [
              { window_id: 20, layer: 0, is_on_screen: true, title: "about:blank", z_index: 1, bounds: { width: 1200, height: 900 } },
              { window_id: 21, layer: 0, is_on_screen: true, title: "Restore pages?", z_index: 0, bounds: { width: 400, height: 150 } },
            ],
          },
        };
      }
      if (tool === "get_browser_state" && args.window_id === 21) {
        return {
          ok: false,
          code: "browser_wrong_target_refused",
          text: "refused (browser_wrong_target_refused): no CDP target correlates with native window 21",
        };
      }
      if (tool === "get_browser_state") return { ok: true, text: "", data: { target_id: "bt-1", tabs: [{ tab_id: "t1", active: true }] } };
      return { ok: true, text: "" };
    },
  };
  const browser = new BrowserController("u-restore-test", driver, new LeaseManager());
  assert.equal((await browser.callTool("c1", "tabs", {}, "/tmp")).ok, true);
  assert.deepEqual(
    calls.filter(([tool]) => tool === "get_browser_state").map(([, args]) => args.window_id),
    [21, 20, 20],
  );
  assert.equal(calls.filter(([tool]) => tool === "browser_prepare").length, 1);

  // Screenshots come as JPEG at a screen-sized long edge, or a clipped region at full detail.
  calls.length = 0;
  await browser.callTool("c1", "screenshot", {}, "/tmp");
  await browser.callTool("c1", "screenshot", { clip: { x: 0, y: 0, width: 200, height: 100 } }, "/tmp");
  const shots = calls.filter(([tool]) => tool === "get_browser_state").map(([, args]) => args);
  assert.deepEqual(
    shots.map((a) => [a.include_screenshot, a.screenshot_format, a.max_image_dimension, a.screenshot_clip]),
    [
      [true, "jpeg", 1366, undefined],
      [true, "jpeg", undefined, { x: 0, y: 0, width: 200, height: 100 }],
    ],
  );

  const dir = mkdtempSync(join(tmpdir(), "gooko-profile-"));
  try {
    mkdirSync(join(dir, "Default"));
    const prefs = join(dir, "Default", "Preferences");
    writeFileSync(prefs, JSON.stringify({ profile: { exit_type: "Crashed", exited_cleanly: false, name: "Person 1" }, other: 1 }));
    markProfileExitedCleanly(dir);
    assert.deepEqual(JSON.parse(readFileSync(prefs, "utf8")), { profile: { exit_type: "Normal", exited_cleanly: true, name: "Person 1" }, other: 1 });
    writeFileSync(prefs, "not json");
    markProfileExitedCleanly(dir);
    assert.equal(readFileSync(prefs, "utf8"), "not json");
    markProfileExitedCleanly(join(dir, "missing"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectRunScript refuses blocked chords, other people's windows and password fields in a script's text", () => {
  const deps = { foreignPids: new Set<number>(), secureTokens: new Set<string>() };
  const calculator = `const app = await cua.getApp("Calculator");
    for (const key of ["AC", "1", "2", "multiply", "1", "2", "equals"]) await app.click({role: "button", name: key});
    const [display] = await app.query({role: "statictext"});
    return display.value;`;
  assert.equal(inspectRunScript({ script: calculator }, deps).ok, true);
  assert.equal(inspectRunScript({ script: 'const a = await cua.getApp("TextEdit"); await a.hotkey(["cmd", "s"]);' }, deps).ok, true);

  // Blocked chords however they are written: an array, a `+` string, `press_key` with modifiers, keys in variables.
  const blocked = [
    'await (await cua.getApp("Finder")).hotkey(["ctrl", "cmd", "q"]);',
    "await app.pressKey('cmd+ctrl+q');",
    'await cua.call("press_key", { key: "Q", modifiers: ["Command", "Shift"] });',
    'const mods = ["cmd", "ctrl"]; const k = `q`; await app.hotkey([...mods, k]);',
  ];
  for (const script of blocked) {
    const r = inspectRunScript({ script }, deps);
    assert.equal(!r.ok && r.code, "HOTKEY_BLOCKED", script);
  }
  // Comments are not code, and the same keys without a key press are not a chord.
  assert.equal(inspectRunScript({ script: '// never hotkey(["ctrl","cmd","q"])\nawait app.hotkey(["cmd", "c"]);' }, deps).ok, true);
  assert.equal(inspectRunScript({ script: 'await app.typeText("cmd"); await app.typeText("ctrl"); await app.typeText("q");' }, deps).ok, true);

  // Another person's browser: their pid, or Chrome by name while theirs runs.
  const foreign = { ...deps, foreignPids: new Set([4242]) };
  for (const script of [
    "await cua.getApp({pid: 4242, windowId: 7})",
    'await cua.call("click", {pid: "4242", x: 1, y: 1})',
    'await cua.getApp("Google Chrome")',
    'await cua.getApp("Microsoft Edge")',
    'await cua.getApp("Brave Browser")',
  ]) {
    const r = inspectRunScript({ script }, foreign);
    assert.equal(!r.ok && r.code, "FOREIGN_WINDOW", script);
  }
  assert.equal(inspectRunScript({ script: 'await cua.getApp("com.google.Chrome")' }, deps).ok, true);
  assert.equal(inspectRunScript({ script: calculator }, foreign).ok, true);

  // Password fields: a token seen as secure, or typing at a password-like target.
  const seen = { ...deps, secureTokens: new Set(["tok_pw"]) };
  for (const [script, d] of [
    ['await app.click("tok_pw")', seen],
    ['await app.typeText("hunter2", {role: "AXSecureTextField"})', deps],
    ['await app.setValue({role: "textfield", name: "密码"}, "x")', deps],
  ] as const) {
    const r = inspectRunScript({ script }, d);
    assert.equal(!r.ok && r.code, "SECURE_FIELD_BLOCKED", script);
  }
  assert.equal(inspectRunScript({ script: 'await app.query({name: "Password"})' }, deps).ok, true);

  // biome-ignore lint/suspicious/noTemplateCurlyInString: the script under test has a template literal
  assert.deepEqual(scanScript('a("x\\"y", `t${b("z")}u`) /* "c" */ // \'d\''), { strings: ['x"y', "t u"], code: "a( ,  )  " });
  assert.equal(scriptWaitMs({}), 45_000);
  assert.equal(scriptWaitMs({ timeout_ms: 500_000 }), 135_000);
});

test("extractRunSteps, inspectRunSteps, and extractBatchObservation enforce boundaries and preserve SnapshotTracker safety", () => {
  const tracker = new SnapshotTracker();
  tracker.recordObservation("c1", 100, 1, {
    elements: [
      { element_token: "tok_ok", role: "AXButton" },
      { element_token: "tok_pw", role: "AXSecureTextField", frame: { x: 10, y: 10, width: 100, height: 30 } },
    ],
  });
  const foregroundTools = new Set(["click", "type_text", "hotkey", "press_key"]);
  const baseDeps = {
    foreignPids: new Set([999]),
    sessionTools: SESSION_TOOLS,
    isBrowserOnly: (tool: string) => tool.startsWith("browser_") || tool === "get_browser_state" || tool === "page",
    mutatingTools: MUTATING_COMPUTER_TOOLS,
    foregroundTools,
    validateMutation: (args: Readonly<Record<string, unknown>>) => tracker.validateMutation("c1", args),
  };

  // Supports { tool, args } and shorthand { click: { ... }, delay_ms } while inheriting top-level pid/window_id/delivery_mode.
  const steps = extractRunSteps({
    pid: 100,
    window_id: 1,
    delivery_mode: "background",
    steps: [
      { tool: "click", args: { element_token: "tok_ok" } },
      { type_text: { role: "textfield", name: "Search", text: "hi" }, delay_ms: 150 },
    ],
  });
  assert.equal(steps.length, 2);
  assert.equal(steps[0]?.tool, "click");
  assert.equal(steps[0]?.args.pid, 100);
  assert.equal(steps[1]?.tool, "type_text");
  assert.equal(steps[1]?.args.delivery_mode, "background");
  assert.deepEqual(extractHotkeyKeys({ modifiers: ["cmd", "ctrl"], key: "q" }), ["cmd", "ctrl", "q"]);

  // Background batch does not require foreground wait; foreground_fallback flips it to true.
  const okBg = inspectRunSteps({ pid: 100, window_id: 1, delivery_mode: "background", steps: [{ click: { element_token: "tok_ok" } }] }, baseDeps);
  assert.equal(okBg.ok, true);
  if (okBg.ok) {
    assert.equal(okBg.hasMutating, true);
    assert.equal(okBg.needsForegroundWait, false);
  }
  const okFallback = inspectRunSteps(
    { pid: 100, window_id: 1, delivery_mode: "background", foreground_fallback: true, steps: [{ click: { element_token: "tok_ok" } }] },
    baseDeps,
  );
  assert.equal(okFallback.ok && okFallback.needsForegroundWait, true);

  // Blocks session lifecycle tools and browser-only tools inside substeps.
  const badSession = inspectRunSteps({ steps: [{ tool: "end_session", args: {} }] }, baseDeps);
  assert.equal(!badSession.ok && badSession.code, "NOT_AVAILABLE");
  const badBrowser = inspectRunSteps({ steps: [{ browser_click: { ref: "p1:1" } }] }, baseDeps);
  assert.equal(!badBrowser.ok && badBrowser.code, "USE_BROWSER_TOOL");

  // Blocks dangerous hotkeys in both `hotkey` and `press_key` + `modifiers`, even with sibling metadata keys.
  const badHotkey = inspectRunSteps({ steps: [{ hotkey: { keys: ["ctrl", "cmd", "q"] }, delay_ms: 50 }] }, baseDeps);
  assert.equal(!badHotkey.ok && badHotkey.code, "HOTKEY_BLOCKED");
  const badPressKey = inspectRunSteps({ steps: [{ press_key: { key: "q", modifiers: ["Command", "Control"] } }] }, baseDeps);
  assert.equal(!badPressKey.ok && badPressKey.code, "HOTKEY_BLOCKED");

  // Blocks targeting another person's browser pid either at top level or inside a step.
  const badTopPid = inspectRunSteps({ pid: 999, steps: [{ click: { x: 1, y: 1 } }] }, baseDeps);
  assert.equal(!badTopPid.ok && badTopPid.code, "FOREIGN_WINDOW");
  const badStepPid = inspectRunSteps({ steps: [{ tool: "click", args: { pid: 999, x: 1, y: 1 } }] }, baseDeps);
  assert.equal(!badStepPid.ok && badStepPid.code, "FOREIGN_WINDOW");

  // Blocks secure password field tokens inside substeps while still allowing role/name targeting.
  const badPw = inspectRunSteps({ pid: 100, window_id: 1, steps: [{ tool: "type_text", args: { element_token: "tok_pw", text: "s" } }] }, baseDeps);
  assert.equal(!badPw.ok && badPw.code, "SECURE_FIELD_BLOCKED");
  const okByName = inspectRunSteps({ pid: 100, window_id: 1, steps: [{ click: { role: "button", name: "Submit" } }] }, baseDeps);
  assert.equal(okByName.ok, true);

  // `extractBatchObservation` extracts real observe payloads and ignores empty/failed/echo-only payloads.
  const stepTargets = extractRunSteps({ steps: [{ click: { pid: 100, window_id: 1, x: 5, y: 5 } }] });
  const goodObs = extractBatchObservation(
    { steps: [{ ok: true }], observe: { elements: [{ element_token: "tok_new", role: "AXButton" }] } },
    { observe: { include_screenshot: false } },
    stepTargets,
  );
  assert.equal(goodObs?.pid, 100);
  assert.equal(goodObs?.windowId, 1);
  assert.equal(extractBatchObservation({ steps: [{ element_token: "tok_echo" }] }, { observe: {} }, stepTargets), undefined);
  assert.equal(extractBatchObservation({ observe: { ok: false, error: "window closed" } }, { observe: {} }, stepTargets), undefined);
  assert.equal(extractBatchObservation({ observe: {} }, { observe: {} }, stepTargets), undefined);
});

test("parseHealthReport and parseUpdateCheck parse cua-driver v1 diagnostics and release status", () => {
  const health = parseHealthReport(
    JSON.stringify({
      schema_version: "1",
      driver_version: "v0.69.2",
      overall: "degraded",
      checks: [
        { name: "tcc_accessibility", status: "pass", message: "granted" },
        { name: "tcc_screen_recording", status: "fail", message: "missing", hint: "Grant Screen Recording in System Settings" },
        { name: "virtual_display", status: "warn", message: "fallback", hint: "Display driver needs restart" },
      ],
    }),
  );
  assert.deepEqual(health, {
    version: "0.69.2",
    overall: "degraded",
    accessibility: true,
    screenRecording: false,
    hints: ["Display driver needs restart"],
  });

  const upd = parseUpdateCheck(JSON.stringify({ current_version: "v0.69.2", latest_version: "v0.70.2", update_available: true }));
  assert.deepEqual(upd, { currentVersion: "0.69.2", latestVersion: "0.70.2", updateAvailable: true });
  assert.deepEqual(parseUpdateCheck(JSON.stringify({ current_version: "0.70.2", latest_version: "v0.70.2", update_available: true })), {
    currentVersion: "0.70.2",
    latestVersion: "0.70.2",
    updateAvailable: false,
  });
  assert.equal(parseUpdateCheck(JSON.stringify({ error: "offline", update_available: true })), undefined);
  assert.equal(parseUpdateCheck("[]"), undefined);
  assert.equal(parseHealthReport("not json"), undefined);
  assert.equal(parseUpdateCheck("not json"), undefined);
});
