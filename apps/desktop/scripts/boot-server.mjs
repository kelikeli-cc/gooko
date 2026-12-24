// Boots a packaged server (app-smoke.mjs, scripts/server-package.mjs) on a free port of this machine alone, waits until
// it reports the release it should be, and stops it again.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { liveStatus } from "../../../src/update/system.ts";

const READY_MS = 90_000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

/**
 * Runs `command` with `env` alone and `home` as Gooko's home, and `whileUp` (given that environment) once it reports
 * `release`. Throws with the end of its output when it does not get there.
 */
export async function bootServer({ command, args, cwd, env, home, release }, whileUp) {
  const full = { ...env, GOOKO_HOME: home, GOOKO_PORT: String(await freePort()), GOOKO_SMOKE: "1" };
  const child = spawn(command, args, { cwd, env: full, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output = `${output}${chunk}`.slice(-8000)));
  let ended;
  const exited = new Promise((done) =>
    child.once("exit", (code, signal) => {
      ended = code ?? signal;
      done();
    }),
  );
  try {
    const deadline = Date.now() + READY_MS;
    for (;;) {
      if (ended !== undefined) throw new Error(`the server exited (${ended}) before it was ready:\n${output}`);
      const status = await liveStatus(join(home, "server")).catch(() => undefined);
      if (status) {
        if (status.release !== release) throw new Error(`the server reports ${status.release ?? status.commit}, expected ${release}`);
        break;
      }
      if (Date.now() > deadline) throw new Error(`the server was not ready in ${READY_MS / 1000} s:\n${output}`);
      await sleep(250);
    }
    await whileUp(full);
  } finally {
    if (ended === undefined) {
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(20_000).then(() => child.kill("SIGKILL"))]);
    }
  }
}
