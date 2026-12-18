import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BrowserController, type DriverResult } from "../src/browser-control.ts";
import { collectDownloads, folderNames } from "../src/browser-download.ts";
import { LeaseManager } from "../src/lease.ts";

const GUID_A = "6d6c2dbc-d418-4920-9224-272203d10e61";
const GUID_B = "2fdb3c70-2d82-48c7-aa22-47fbfa002080";
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4b00000000049454e44ae426082",
  "hex",
);
const now = new Date("2026-12-02T06:50:06Z");

test("a download is the GUID-named file that arrived, named after its type; nothing else in the folder is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-dl-"));
  writeFileSync(join(dir, "old.csv"), "a,b\n");
  const before = folderNames(dir);
  writeFileSync(join(dir, GUID_A), "Month,Service description,Cost\n2026-12,Translate,1142.5\n2026-12,Gemini,3.2\n");
  writeFileSync(join(dir, GUID_B), PNG);
  writeFileSync(join(dir, "cua-get_browser_state-1.png"), PNG);
  writeFileSync(join(dir, "notes.txt"), "mine");
  const files = await collectDownloads(dir, before, 0, now);
  assert.deepEqual(
    files.map((f) => [f.path.slice(dir.length + 1), f.bytes, f.type]).sort(),
    [
      ["download-20261202-065006.csv", 75, "text/csv"],
      ["download-20261202-065006.png", PNG.length, "image/png"],
    ].sort(),
  );
  assert.deepEqual(
    readdirSync(dir).sort(),
    ["cua-get_browser_state-1.png", "download-20261202-065006.csv", "download-20261202-065006.png", "notes.txt", "old.csv"].sort(),
  );

  // Two of the same type in one second: numbered.
  const later = folderNames(dir);
  writeFileSync(join(dir, GUID_B), PNG);
  assert.deepEqual(
    (await collectDownloads(dir, later, 0, now)).map((f) => f.path.slice(dir.length + 1)),
    ["download-20261202-065006-2.png"],
  );
});

test("one still growing is not taken for a finished download", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-dl-"));
  const before = folderNames(dir);
  writeFileSync(join(dir, GUID_A), "part");
  setTimeout(() => appendFileSync(join(dir, GUID_A), " more"), 20);
  assert.deepEqual(await collectDownloads(dir, before, 150, now), []);
  assert.deepEqual(readdirSync(dir), [GUID_A]);
});

test("a download the driver did not see finish (another tab or frame) still returns the file it saved", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-dl-"));
  const calls: [string, Record<string, unknown>, number | undefined][] = [];
  const driver = {
    installed: () => true,
    end: async () => undefined,
    call: async (_key: string, tool: string, args: Record<string, unknown>, _dir: string, timeoutMs?: number): Promise<DriverResult> => {
      calls.push([tool, args, timeoutMs]);
      if (tool === "browser_prepare") return { ok: true, text: "", data: { prepared_pid: process.pid } };
      if (tool === "list_windows") return { ok: true, text: "", data: { windows: [{ window_id: 7 }] } };
      if (tool === "get_browser_state") return { ok: true, text: "", data: { target_id: "bt-1", tabs: [{ tab_id: "t1", active: true }] } };
      if (tool === "browser_download") {
        writeFileSync(join(String(args.destination_root), GUID_A), "Month,Cost\n2026-12,1\n");
        return {
          ok: false,
          code: "browser_action_unavailable",
          text: "refused (browser_action_unavailable): the approved browser download did not complete within 30 seconds",
        };
      }
      return { ok: true, text: "done" };
    },
  };
  const browser = new BrowserController("u-dl", driver, new LeaseManager());
  const r = await browser.callTool("c1", "download", { ref: "p1:2" }, dir);
  assert.equal(r.ok, true);
  const data = r.data as { files: { path: string; type?: string }[]; note?: string };
  assert.equal(data.files.length, 1);
  assert.match(data.files[0]!.path, /\/download-\d{8}-\d{6}\.csv$/);
  assert.match(data.note ?? "", /did not confirm/);
  const download = calls.find(([tool]) => tool === "browser_download")!;
  assert.deepEqual(download[1], { ref: "p1:2", target_id: "bt-1", tab_id: "t1", destination_root: dir });
  assert.ok((download[2] ?? 0) > 30_000, "Gooko waits longer than the driver's own 30 s");

  // Nothing arrived: the driver's refusal as it was.
  driver.call = async (_key, tool, args, _dir, timeoutMs) => {
    calls.push([tool, args, timeoutMs]);
    return tool === "browser_download" ? { ok: false, code: "browser_ref_stale", text: "refused (browser_ref_stale)" } : { ok: true, text: "" };
  };
  assert.deepEqual(await browser.callTool("c1", "download", { ref: "p1:9" }, dir), {
    ok: false,
    code: "browser_ref_stale",
    error: "refused (browser_ref_stale)",
  });

  // Trusted click blocked by custom overlay/dropdown: adds dom_event retry hint once, not when already using dom_event.
  driver.call = async (_key, tool, args, _dir, timeoutMs) => {
    calls.push([tool, args, timeoutMs]);
    return tool === "browser_click"
      ? { ok: false, code: "browser_input_trust_unavailable", text: "refused (browser_input_trust_unavailable): another element covers it" }
      : { ok: true, text: "" };
  };
  const trustedBlocked = await browser.callTool("c1", "click", { ref: "p1:3" }, dir);
  assert.equal(trustedBlocked.ok, false);
  assert.equal(trustedBlocked.code, "browser_input_trust_unavailable");
  assert.match(trustedBlocked.error ?? "", /input_route: "dom_event"/);
  const domBlocked = await browser.callTool("c1", "click", { ref: "p1:3", input_route: "dom_event" }, dir);
  assert.equal(domBlocked.ok, false);
  assert.ok(!(domBlocked.error ?? "").includes('input_route: "dom_event"'));

  await browser.stop();
});
