// The temporary folder of a test file: everything it makes goes in one, and goes with it when the file passes. A full run
// makes some 300 MB (a database per store, logs of tens of MB), which nothing else would remove.
//
// TMPDIR itself points there, so what the code under test and its children put in the system's temporary folder (Pi's
// `pi-bash-*.log`) is in it too. A file that fails, times out or is killed keeps its folder and says where it is.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A Gooko session's TMPDIR has its id in it (`main_u…`), and a `:` there splits a PATH entry built from it, so a stub put
// first on PATH would be missed and the real command run.
const root = mkdtempSync(join(tmpdir().includes(":") ? "/tmp" : tmpdir(), "gooko-test-"));
process.env.TMPDIR = root;

process.on("exit", (code) => {
  if (code !== 0) {
    console.error(`Files of the failed test: ${root}`);
    return;
  }
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 2 });
  } catch {
    // A child still writing there: no reason to fail a test that passed.
  }
});

/** A new folder in the test file's own. */
export const scratch = (name: string) => mkdtempSync(join(root, `${name}-`));
