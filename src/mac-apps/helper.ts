// Reminders and Calendar of the Mac the server runs on, through EventKit: `gooko-mac-apps`
// (apps/desktop/scripts/gooko-mac-apps.swift), a small program inside the installed Gooko Server.app, runs once per
// operation with JSON in and JSON out. It is in that bundle because macOS asks for, and remembers, the permission of the
// bundle whose launcher started the server; a program outside it would be refused without a prompt
// (docs/guardrails/electron-and-updater.md).

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { hostDisplayName } from "../hostname.ts";
import type { MacAppAccess, MacAppId, MacAppsStatus } from "../protocol.ts";
import { loadSettings } from "../settings.ts";
import { installedHelper } from "../update/system.ts";

export const MAC_APPS: readonly MacAppId[] = ["reminders", "calendar"];

/** EventKit answers in well under a second; without a signed-in desktop it may never. */
const CALL_MS = 30_000;
/** The person may be away from the Mac when macOS asks. */
const ASK_MS = 10 * 60_000;

/** A day (`YYYY-MM-DD`), or a moment: seconds since 1970, with the zone whose clock it was given in. */
export type MacWhen = { readonly day: string } | { readonly at: number; readonly zone?: string };

export interface MacPlace {
  readonly name: string;
  readonly writable: boolean;
  readonly isDefault: boolean;
}

export interface MacReminder {
  readonly id: string;
  readonly title: string;
  readonly list: string;
  readonly completed: boolean;
  readonly completedAt?: number;
  readonly due?: MacWhen;
  readonly priority?: number;
  readonly notes?: string;
  readonly repeats: boolean;
}

export interface MacEvent {
  readonly id: string;
  readonly title: string;
  readonly calendar: string;
  readonly start: MacWhen;
  readonly end: MacWhen;
  readonly location?: string;
  readonly notes?: string;
  readonly attendees: readonly string[];
  readonly repeats: boolean;
  readonly writable: boolean;
}

export interface MacData {
  readonly access?: Readonly<Record<MacAppId, MacAppAccess>>;
  readonly places?: readonly MacPlace[];
  readonly reminders?: readonly MacReminder[];
  readonly events?: readonly MacEvent[];
  readonly total?: number;
}

type Answer = { readonly ok: true; readonly data: MacData } | { readonly ok: false; readonly code: string; readonly message: string };

/** macOS does not let Gooko use the app: `access` says whether it was refused or never asked for. */
export class MacAppRefused extends Error {
  readonly access: string;
  constructor(access: string) {
    super(`macOS access is ${access}`);
    this.access = access;
  }
}

/** Runs the helper once: its operation, the input as JSON, how long it may take; what it printed. */
export type RunHelper = (helper: string, operation: string, input: string, timeoutMs: number) => Promise<string>;

const runHelper: RunHelper = (helper, operation, input, timeoutMs) =>
  new Promise((resolve, reject) => {
    const child = execFile(helper, [operation], { encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 32 * 2 ** 20 }, (error, stdout) => {
      if (!error) return resolve(stdout);
      reject(new Error(error.killed ? "macOS did not answer in time" : `the Reminders and Calendar helper failed: ${error.message}`));
    });
    // A helper that ended before reading its input says why through its exit.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });

export interface MacAppsOptions {
  readonly platform?: NodeJS.Platform;
  readonly run?: RunHelper;
}

export class MacApps {
  readonly #home: Pick<GookoHome, "root">;
  readonly #platform: NodeJS.Platform;
  readonly #run: RunHelper;
  readonly #asking = new Set<MacAppId>();

  constructor(home: Pick<GookoHome, "root">, options: MacAppsOptions = {}) {
    this.#home = home;
    this.#platform = options.platform ?? process.platform;
    this.#run = options.run ?? runHelper;
  }

  get #helper(): string {
    return join(installedHelper(join(this.#home.root, "server")), "Contents", "MacOS", "gooko-mac-apps");
  }

  /** Looked up each time: installing a newer Gooko.app brings the helper to a server that is running. */
  get unavailable(): MacAppsStatus["unavailable"] {
    if (this.#platform !== "darwin") return "mac";
    return existsSync(this.#helper) ? undefined : "app";
  }

  async call(operation: string, input: object = {}, timeoutMs = CALL_MS): Promise<MacData> {
    const answer = JSON.parse(await this.#run(this.#helper, operation, JSON.stringify(input), timeoutMs)) as Answer;
    if (answer.ok) return answer.data;
    throw answer.code === "not_allowed" ? new MacAppRefused(answer.message) : new Error(answer.message);
  }

  async status(): Promise<MacAppsStatus> {
    const { macApps } = loadSettings(this.#home);
    const { unavailable } = this;
    // macOS's answer matters only to an app that is on, and asking takes a process.
    const access =
      unavailable || !MAC_APPS.some((id) => macApps[id].enabled)
        ? undefined
        : await this.call("access").then(
            (data) => data.access,
            () => undefined,
          );
    const app = (id: MacAppId) => ({
      settings: macApps[id],
      ...(access ? { access: access[id] } : {}),
      ...(access?.[id] === "undecided" && this.#asking.has(id) ? { asking: true } : {}),
    });
    return { host: hostDisplayName(), ...(unavailable ? { unavailable } : {}), apps: { reminders: app("reminders"), calendar: app("calendar") } };
  }

  /** Has macOS ask on the Mac's screen, unless it is asking already; `status` tells how it went. */
  ask(app: MacAppId): void {
    if (this.unavailable) throw clientError("Reminders and Calendar are not available on this server", "这台服务端用不了提醒事项和日历");
    if (this.#asking.has(app)) return;
    this.#asking.add(app);
    void this.call("ask", { app }, ASK_MS)
      .catch((error: unknown) => console.error(`mac-apps: asking for ${app}: ${String(error)}`))
      .finally(() => this.#asking.delete(app));
  }
}
