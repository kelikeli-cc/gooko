// The desktop app's error log (apps/desktop/electron/error-log.ts): it says where an error happened and quotes nothing
// of a conversation or a secret.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const { createErrorLog, describeError } = require("../apps/desktop/electron/error-log.ts");

const FRAMES = [
  "    at renderTurn (file:///Applications/My%20App/dist/assets/index-BAq9xSZR.js:12:3456)",
  "    at async file:///Applications/My%20App/dist/assets/index-BAq9xSZR.js:7:89",
].join("\n");

/** An error as the window reports it: Chromium puts the message at the head of the stack. */
const report = (name: string, message: string) => ({ name, message, stack: `${name}: ${message}\n${FRAMES}` });

function thrownBy(run: () => unknown): { name: string; message: string } {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  return assert.fail("expected an error");
}

test("an error is written with the engine's own message and its places in the app's files", () => {
  assert.equal(
    describeError({
      ...report("TypeError", "Cannot read properties of undefined (reading 'entries')"),
      componentStack: "\n    at Turn (file:///Applications/My%20App/dist/assets/index-BAq9xSZR.js:3:4)\n    at div",
    }),
    [
      "TypeError: Cannot read properties of undefined (reading 'entries')",
      "    at renderTurn index-BAq9xSZR.js:12:3456",
      "    at index-BAq9xSZR.js:7:89",
      "  in components",
      "    at Turn index-BAq9xSZR.js:3:4",
    ].join("\n"),
  );
  assert.match(
    describeError(report("Error", "Minified React error #31; visit https://react.dev/errors/31?args[]=my%20diary for the full message")),
    /^Error: Minified React error #31\n/,
  );
  assert.match(
    describeError({
      name: "Error",
      message: "x",
      stack: "Error: x\n    at save (/Applications/My App/Contents/Resources/app.asar/dist-electron/main.cjs:5:6)",
    }),
    /\n {4}at save main\.cjs:5:6$/,
  );
});

test("an error that quotes a conversation, a path or a secret is written without the quote", () => {
  const secret = `ghp_${"a1".repeat(18)}`;
  const quoting = [
    thrownBy(() => JSON.parse(`diary ${secret}`)),
    thrownBy(() => Object.defineProperty(Object.freeze({}), `diary ${secret}`, { value: 1 })),
    thrownBy(() => "in" in (`diary ${secret}` as unknown as object)),
    thrownBy(() => (undefined as unknown as Record<string, unknown>)[secret]),
    { name: "Error", message: `cannot open /Users/me/diary-${secret}.txt` },
    { name: `diary ${secret}`, message: "" },
    // A message that itself quotes a stack: its lines are not the error's own places.
    { name: "Error", message: `the command failed\n    at diary (file:///${secret}/diary.js:1:2)` },
  ];
  for (const { name, message } of quoting) {
    const written = describeError(report(name, message));
    assert.doesNotMatch(written, /ghp_|diary|Users/, message);
    assert.match(written, /at renderTurn index-BAq9xSZR\.js:12:3456/, "where it happened is still there");
  }
});

test("a repeating error is written once, a flood of different ones stops, and a full log starts over", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-error-log-"));
  try {
    const file = join(dir, "logs", "desktop.log");
    const start = () => createErrorLog({ getPath: () => join(dir, "logs"), getVersion: () => "0.3.6" }, () => new Date(0));
    const log = start();
    log.write("the window failed");
    assert.equal(readFileSync(file, "utf8"), "1970-01-01T00:00:00.000Z 0.3.6 the window failed\n");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    log.write("again");
    const twice = readFileSync(file, "utf8");
    log.write("again");
    assert.equal(readFileSync(file, "utf8"), twice);
    for (let i = 0; i < 1000; i++) log.write(`different ${i}`);
    assert.ok(readFileSync(file, "utf8").split("\n").length < 300);

    writeFileSync(file, "x".repeat(1024 * 1024 + 1));
    start().write("fresh");
    assert.equal(readFileSync(file, "utf8"), "1970-01-01T00:00:00.000Z 0.3.6 fresh\n");
    assert.ok(existsSync(`${file}.old`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only Gooko's own page writes to the log", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-error-log-"));
  try {
    const file = join(dir, "desktop.log");
    let listener: ((event: unknown, report: unknown) => void) | undefined;
    createErrorLog({ getPath: () => dir, getVersion: () => "0.3.6" }).registerIpc({
      ipcMain: { on: (_channel: string, answer: typeof listener) => (listener = answer) },
      trusted: (event: unknown) => event === "own page",
    });
    listener!("another page", { source: "error", name: "TypeError" });
    listener!("own page", { source: "constructor", name: "TypeError" });
    assert.equal(existsSync(file), false);
    listener!("own page", { source: "render", ...report("RangeError", "Invalid array length") });
    assert.match(readFileSync(file, "utf8"), /rendering failed\n {2}RangeError: Invalid array length\n/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
