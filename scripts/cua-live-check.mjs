#!/usr/bin/env node
// Drives Gooko's own browser controller against an installed cua-driver: launch, tabs, new-tab detection, recovery
// after the browser is killed, unknown tabs, driver refusals, and (--idle) the keepalive across the driver's 300 s idle
// timeout. Not part of `pnpm test`: it needs a driver, a display and a browser the driver accepts.
//
//   pnpm test:cua-live                         serve its own test pages
//   pnpm test:cua-live -- --base http://127.0.0.1:8931    pages from elsewhere (index.html, two.html)
//   pnpm test:cua-live -- --bin /path/to/cua-driver --idle
//   pnpm test:cua-live -- --idle --no-keepalive    the control: this one is expected to fail the idle check
//
// Exits 1 when a check fails.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BrowserController } from "../src/browser-control.ts";
import { ComputerController, findCuaDriverBinary } from "../src/computer-control.ts";
import { LeaseManager } from "../src/lease.ts";
import { driverMcpArgs } from "../src/mcp-stdio.ts";

const { values } = parseArgs({
  options: {
    base: { type: "string" },
    bin: { type: "string" },
    idle: { type: "boolean", default: false },
    // The control for --idle: without the keepalive the driver should end the session and kill the browser.
    "no-keepalive": { type: "boolean", default: false },
    user: { type: "string", default: "live-check" },
  },
});
if (values.bin) process.env.GOOKO_CUA_DRIVER_BIN = values.bin;

const PAGES = {
  "/index.html": `<!doctype html><html><head><title>Probe Home</title></head><body>
<h1>Probe page</h1>
<a id="blank" href="/two.html" target="_blank">Open two in new tab</a>
<form><input id="name" aria-label="Name" type="text"><button type="button" id="btn" onclick="document.getElementById('out').textContent='clicked '+document.getElementById('name').value">Press</button></form>
<p id="out">idle</p>
</body></html>`,
  "/two.html": "<!doctype html><title>Page Two</title><h1>Second page</h1>",
};

let server;
let base = values.base?.replace(/\/$/, "");
if (!base) {
  server = createServer((req, res) => {
    const page = PAGES[req.url ?? ""];
    res.writeHead(page ? 200 : 404, { "content-type": "text/html" });
    res.end(page ?? "not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
}

const bin = findCuaDriverBinary(process.env, { fresh: true });
if (!bin) {
  console.error("FAIL no cua-driver found (GOOKO_CUA_DRIVER_BIN, ~/.local/bin, PATH)");
  process.exit(1);
}
console.log(`driver ${bin}, MCP args: ${(await driverMcpArgs(bin)).join(" ")}, pages ${base}`);

const evidence = mkdtempSync(join(tmpdir(), "cua-live-"));
const computer = new ComputerController(new LeaseManager());
/** Every browser the driver launched for this check, by its pid. */
const launches = [];
const driver = {
  installed: () => computer.installed(),
  call: async (key, tool, args, dir, timeoutMs) => {
    const r = await computer.driverCall(key, tool, args, dir, timeoutMs);
    if (process.env.CUA_LIVE_TRACE)
      console.log(`  · ${tool} ${JSON.stringify(args).slice(0, 160)} → ${r.ok ? "ok" : `${r.code}`} ${r.text.slice(0, 200).replace(/\n/g, " ")}`);
    if (tool === "browser_prepare" && r.ok && r.data?.side_effects?.launched_browser) launches.push(r.data.prepared_pid);
    return r;
  },
  end: (key) => computer.endSession(key),
};
const browser = new BrowserController(values.user, driver, new LeaseManager(), values["no-keepalive"] ? { keepAliveMs: 0 } : {});
const conv = "live-check";
const call = (name, args = {}) => browser.callTool(conv, name, args, evidence);
/** Signal 0 reaches a zombie too: a killed browser its driver has not reaped yet. */
const alive = (pid) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return true;
  }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** The ref of the snapshot's element named `name`. */
const refOf = (snapshot, name) => {
  let found;
  const walk = (node) => {
    if (found || !node || typeof node !== "object") return;
    if (typeof node.ref === "string" && node.name === name) found = node.ref;
    for (const value of Object.values(node)) walk(value);
  };
  walk(snapshot);
  return found;
};
const pageOf = (r) => JSON.stringify(r.data ?? "").match(/https?:\/\/[^"\s]+?\.html/)?.[0];

let failed = 0;
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failed += 1;
};
const brief = (r) => JSON.stringify({ ok: r.ok, code: r.code, error: r.error?.slice(0, 300), note: r.note, new_tab: r.new_tab, restarted: r.restarted });

try {
  // 1. Launch and open a page.
  const opened = await call("open", { url: `${base}/index.html`, snapshot: true });
  const pid = launches.at(-1);
  check(
    "launch + open page",
    opened.ok && launches.length === 1 && pid !== undefined && pageOf(opened)?.endsWith("/index.html"),
    `launches=${launches.length} pid=${pid}`,
  );

  // 2. Tab ids of an earlier listing keep working after a later one (each bind issues new ids).
  const first = await call("tabs");
  const second = await call("tabs");
  const tab = first.data?.tabs?.[0]?.tab;
  check(
    "tabs twice give new ids",
    first.ok && second.ok && tab !== undefined && tab !== second.data?.tabs?.[0]?.tab,
    `${tab} then ${second.data?.tabs?.[0]?.tab}`,
  );
  const snap = await call("snapshot", { tab });
  const typed = await call("type", { tab, ref: refOf(snap.data, "Name"), text: "gooko" });
  const pressed = await call("click", { tab, ref: refOf(snap.data, "Press"), input_route: "dom_event" });
  const after = await call("snapshot", { tab, query: "clicked" });
  check("act with the first listing's tab id", snap.ok && typed.ok && pressed.ok && JSON.stringify(after.data).includes("clicked gooko"), brief(pressed));

  // 3. A target=_blank link: the new tab is said and used next.
  const home = await call("snapshot");
  const link = await call("click", { ref: refOf(home.data, "Open two in new tab"), input_route: "dom_event" });
  const next = await call("snapshot");
  check(
    "new tab detected and used next",
    link.ok && link.new_tab?.opened === true && link.new_tab.url?.endsWith("/two.html") && pageOf(next)?.endsWith("/two.html"),
    `${brief(link)} next=${pageOf(next)}`,
  );

  // 4. An unknown tab id: Gooko's own code, the browser left alone.
  const unknown = await call("snapshot", { tab: "tab-00000000-not-a-tab" });
  check(
    "unknown tab id → TAB_NOT_FOUND, same browser",
    unknown.code === "TAB_NOT_FOUND" && Array.isArray(unknown.data?.tabs) && alive(pid) && launches.length === 1,
    brief(unknown),
  );

  // 5. A refused action keeps the driver's code; an action the pointer tool does not have fails before the driver.
  const refused = await call("click", { ref: "p999:1", input_route: "dom_event" });
  check("refused action surfaces the driver code", !refused.ok && /^browser_/.test(refused.code ?? "") && alive(pid), brief(refused));
  const pointer = await call("pointer", { action: "click", ref: "p1:1" });
  check("pointer action click → INVALID_ARGS", pointer.code === "INVALID_ARGS", pointer.error);

  // 6. The browser killed: the next call starts it once, in the same session, and says what was open.
  process.kill(pid, "SIGKILL");
  for (let i = 0; i < 50 && alive(pid); i += 1) await sleep(100);
  const reopened = await call("open", { url: `${base}/index.html` });
  const relaunched = launches.at(-1);
  check(
    "killed browser → one relaunch, restart reported",
    reopened.ok &&
      launches.length === 2 &&
      relaunched !== pid &&
      alive(relaunched) &&
      (reopened.restarted?.previous_urls ?? []).some((u) => u.endsWith(".html")),
    brief(reopened),
  );
  const stale = await call("click", { ref: refOf(home.data, "Press"), tab, input_route: "dom_event" });
  check("an old tab id after the restart → a clear error, no relaunch", !stale.ok && launches.length === 2, brief(stale));

  // 7. --idle: nothing for 5.5 minutes, past the driver's 300 s idle timeout; the keepalive holds the session.
  if (values.idle) {
    console.log("idle 330 s …");
    await sleep(330_000);
    const later = await call("snapshot");
    check("browser alive after 330 s idle (keepalive)", alive(relaunched) && later.ok && launches.length === 2, `${brief(later)} launches=${launches.length}`);
  }
} catch (error) {
  check("no exception", false, error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  await browser.stop();
  await computer.stop();
  server?.close();
  rmSync(evidence, { recursive: true, force: true });
}
console.log(failed === 0 ? "all checks passed" : `${failed} check(s) failed`);
process.exit(failed === 0 ? 0 : 1);
