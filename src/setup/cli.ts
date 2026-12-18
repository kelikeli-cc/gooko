// `node src/cli.ts doctor [--json] [--export <file>]`: the checks of doctor.ts on this home, as the terminal sees it
// (the server's own PATH may differ: Settings → System status shows the server's view).
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { inspectFilesStore } from "../files/gc.ts";
import type { GookoHome } from "../home.ts";
import { runWorker } from "../model-auth/manager.ts";
import { INSTALL_DIR } from "../release.ts";
import type { Store } from "../store.ts";
import { readServiceInfo } from "../update/control.ts";
import { liveStatus } from "../update/system.ts";
import { type DoctorCheck, diagnostics, doctorChecks, doctorExitCode, optionalTools } from "./doctor.ts";
import { setupStatus } from "./status.ts";

/** The service runs the install this command runs from. */
function ownInstall(serverDir: string): boolean {
  const service = readServiceInfo(serverDir);
  try {
    return service !== undefined && realpathSync(service.installDir) === realpathSync(INSTALL_DIR);
  } catch {
    return false;
  }
}

const MARK: Record<DoctorCheck["level"], string> = { ok: "ok  ", warn: "warn", fail: "FAIL" };

export async function doctorCommand(home: GookoHome, store: Store, args: readonly string[]): Promise<number> {
  const { values } = parseArgs({ args: [...args], options: { json: { type: "boolean", default: false }, export: { type: "string" } } });
  const status = await setupStatus({
    home,
    store,
    providers: async () => {
      const output = await runWorker(home, ["list"]);
      // A failure is "could not list", not "none" (status.ts).
      if (output.t !== "providers") throw new Error(output.t === "error" ? output.message : `unexpected answer ${output.t}`);
      return output.providers;
    },
  });
  const live = await liveStatus(join(home.root, "server")).then(
    (s) => {
      if (!s) return { running: false, detail: "not running" };
      const release = s.release ?? s.commit;
      if (!release) return { running: true, detail: `pid ${s.pid}` };
      // Compared with this install's release only when the service runs this install (not another worktree's).
      return ownInstall(join(home.root, "server"))
        ? { running: true, detail: `pid ${s.pid}`, release }
        : { running: true, detail: `pid ${s.pid}, running ${release}` };
    },
    (error: unknown) => ({ running: false, detail: `not answering: ${error instanceof Error ? error.message : String(error)}` }),
  );
  const checks = doctorChecks({
    home,
    status,
    live,
    files: await inspectFilesStore(home, store.files.db),
    tools: await optionalTools(),
  });
  if (values.export) {
    writeFileSync(values.export, diagnostics({ home, status, live, checks }), { mode: 0o600 });
    console.error(`diagnostics written to ${values.export}; read it before you share it`);
  }
  if (values.json) console.log(JSON.stringify(checks, null, 2));
  else {
    for (const check of checks) {
      console.log(`${check.info ? "--  " : MARK[check.level]}  ${check.title}: ${check.detail}`);
      if (check.hint) console.log(`      → ${check.hint}`);
    }
  }
  return doctorExitCode(checks);
}
