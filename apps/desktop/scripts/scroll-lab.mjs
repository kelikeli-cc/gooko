#!/usr/bin/env node
// Scroll lab: what the reader sees in a conversation, checked in a real Chromium. Builds src/scrollLab (the real
// Conversation, a made-up history, turns replayed the way the host streams them) and runs every scenario in a hidden
// Electron window; fails when one moves what the reader looks at or loses the bottom.
//   pnpm test:scroll [scenario ...] [--shots <dir>]   (screenshots: a scenario asks with request({ snap }))
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const shotsAt = args.indexOf("--shots");
const shots = shotsAt >= 0 ? resolve(args[shotsAt + 1] ?? "/tmp/scroll-lab") : undefined;
const only = args.filter((a, i) => !a.startsWith("--") && (shotsAt < 0 || i !== shotsAt + 1)).join(",");

if (shots) mkdirSync(shots, { recursive: true });
const out = mkdtempSync(join(tmpdir(), "scroll-lab-"));
try {
  await build({
    root,
    configFile: join(root, "vite.config.ts"),
    logLevel: "warn",
    // Named `index`: StyleX puts its CSS into the `index` stylesheet.
    build: { outDir: out, emptyOutDir: true, rolldownOptions: { input: { index: join(root, "scroll-lab.html") } } },
  });
  const electron = createRequire(import.meta.url)("electron");
  const child = spawn(electron, [...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), join(root, "scripts", "scroll-lab-runner.cjs")], {
    env: { ...process.env, LAB_DIST: out, LAB_SCENARIOS: only, ...(shots ? { LAB_SHOTS: shots } : {}) },
    // Chromium logs noise on stderr; LAB_VERBOSE=1 shows it.
    stdio: ["ignore", "pipe", process.env.LAB_VERBOSE ? "inherit" : "ignore"],
  });
  let buffered = "";
  let failed = 0;
  let total = 0;
  child.stdout.on("data", (chunk) => {
    buffered += chunk;
    let nl = buffered.indexOf("\n");
    while (nl >= 0) {
      const line = buffered.slice(0, nl);
      buffered = buffered.slice(nl + 1);
      nl = buffered.indexOf("\n");
      if (!line.trim()) continue;
      const result = JSON.parse(line);
      total += 1;
      const bad = result.error ? [{ name: "error", detail: result.error }] : result.checks.filter((c) => !c.ok);
      if (bad.length) failed += 1;
      console.log(`${bad.length ? "✗" : "✓"} ${result.name}`);
      for (const c of result.checks ?? []) if (!c.ok) console.log(`    ✗ ${c.name}: ${c.detail}`);
      if (bad.length && result.info) console.log(`    info: ${JSON.stringify(result.info)}`);
      if (result.error) console.log(`    ${result.error.split("\n").slice(0, 4).join("\n    ")}`);
    }
  });
  const code = await new Promise((done) => child.on("exit", (c, signal) => done(signal ? `${signal}` : c)));
  if (code !== 0) console.log(`electron exited with ${code}`);
  console.log(`\n${total - failed}/${total} scenarios passed`);
  process.exitCode = failed > 0 || code !== 0 || total === 0 ? 1 : 0;
} finally {
  rmSync(out, { recursive: true, force: true });
}
