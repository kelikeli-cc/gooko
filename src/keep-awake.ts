// Host keep-awake controller modeled after Cindy's prevent-app-suspension semantics: keeps the host Mac from
// system sleep while allowing the display to sleep/lock normally. Uses macOS `/usr/bin/caffeinate -i -s -w <pid>`
// so the assertion is released automatically if the server exits unexpectedly.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { KeepAwakeMode } from "./protocol.ts";

export interface KeepAwakeBackend {
  readonly supported: boolean;
  start(): void;
  stop(): void;
  isActive(): boolean;
}

export function createMacCaffeinateBackend(binary = "/usr/bin/caffeinate"): KeepAwakeBackend {
  let child: ChildProcess | undefined;
  const supported = process.platform === "darwin" && existsSync(binary);
  return {
    supported,
    start() {
      if (!supported || this.isActive()) return;
      // -i: prevent idle system sleep, -s: prevent system sleep on AC, -w <pid>: auto-release when server exits.
      // Intentionally omits -d so the display sleeps and locks normally (same as Cindy's prevent-app-suspension).
      const proc = spawn(binary, ["-i", "-s", "-w", String(process.pid)], { stdio: "ignore" });
      proc.unref();
      child = proc;
      proc.once("exit", () => {
        if (child === proc) child = undefined;
      });
      proc.once("error", () => {
        if (child === proc) child = undefined;
      });
    },
    stop() {
      const proc = child;
      child = undefined;
      if (!proc) return;
      try {
        proc.kill("SIGTERM");
      } catch {
        // already exited
      }
    },
    isActive() {
      return Boolean(child && child.exitCode === null && child.signalCode === null);
    },
  };
}

export class KeepAwakeController {
  readonly #backend: KeepAwakeBackend;
  #mode: KeepAwakeMode = "running";
  #activeCount = 0;

  constructor(backend: KeepAwakeBackend = createMacCaffeinateBackend()) {
    this.#backend = backend;
  }

  get supported(): boolean {
    return this.#backend.supported;
  }

  get mode(): KeepAwakeMode {
    return this.#mode;
  }

  get active(): boolean {
    return this.#backend.isActive();
  }

  setMode(mode: KeepAwakeMode): void {
    this.#mode = mode;
    this.#sync();
  }

  setActiveCount(count: number): void {
    this.#activeCount = Math.max(0, Math.floor(count));
    this.#sync();
  }

  stop(): void {
    this.#mode = "off";
    this.#activeCount = 0;
    this.#backend.stop();
  }

  status(): { mode: KeepAwakeMode; active: boolean; supported: boolean } {
    return { mode: this.#mode, active: this.active, supported: this.supported };
  }

  #sync(): void {
    const want = this.#mode === "always" || (this.#mode === "running" && this.#activeCount > 0);
    if (want) {
      if (!this.#backend.isActive()) this.#backend.start();
    } else if (this.#backend.isActive()) {
      this.#backend.stop();
    }
  }
}
