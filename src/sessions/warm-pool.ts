// The warm worktree pool of projects that have it on: one standby worktree each, its setup already run, so a new
// session starts in a second instead of waiting for the setup. Filled at start and after each claim; looked at every
// REFRESH_MS and rebuilt in the background when its base moved in what the setup installs from (dependency locks,
// manifests, patches), so a session claiming it does not have to run the whole setup again.
import { type GookoHome, toolEnv } from "../home.ts";
import { hasWarmWorktree, loadProjects, type PrepareQueue, type Project, refillWarmWorktree, warmWorktreeStale } from "../projects.ts";

export const REFRESH_MS = 30 * 60_000;

export interface WarmPoolDeps {
  readonly home: GookoHome;
  readonly prepare: PrepareQueue;
  readonly stopSignal: AbortSignal;
  /** The project list changed (a slot became ready). */
  changed(): void;
  /** Work to wait for on shutdown. */
  trackJob(job: Promise<void>): void;
}

export class WarmPool {
  readonly #deps: WarmPoolDeps;
  readonly #jobs = new Map<string, { controller: AbortController; promise: Promise<void> }>();
  readonly #timers: NodeJS.Timeout[] = [];
  /** Fills asked for while another job of the project ran (a claim during a refresh): done once it settles. */
  readonly #fillAfter = new Set<string>();

  constructor(deps: WarmPoolDeps) {
    this.#deps = deps;
  }

  start(): void {
    const fill = setTimeout(() => {
      for (const project of loadProjects(this.#deps.home)) if (project.warmPool && !hasWarmWorktree(project)) this.fill(project.id);
    }, 5000);
    const refresh = setInterval(() => {
      for (const project of loadProjects(this.#deps.home)) {
        if (!project.warmPool) continue;
        if (hasWarmWorktree(project)) this.#refresh(project.id);
        else this.fill(project.id);
      }
    }, REFRESH_MS);
    fill.unref();
    refresh.unref();
    this.#timers.push(fill, refresh);
  }

  stop(): void {
    for (const timer of this.#timers.splice(0)) clearTimeout(timer);
  }

  /** Builds the project's standby worktree if it has none (and none is being built). */
  fill(projectId: string): void {
    if (this.#jobs.has(projectId)) {
      this.#fillAfter.add(projectId);
      return;
    }
    this.#run(projectId, "fill", async (project, env, signal) => {
      if (hasWarmWorktree(project)) return false;
      return refillWarmWorktree(project, this.#deps.prepare, env, signal);
    });
  }

  /** Stops building or refreshing the project's standby worktree. */
  async cancel(projectId: string): Promise<void> {
    this.#fillAfter.delete(projectId);
    const active = this.#jobs.get(projectId);
    if (!active) return;
    active.controller.abort();
    await active.promise.catch(() => undefined);
  }

  #refresh(projectId: string): void {
    this.#run(projectId, "refresh", async (project, env, signal) => {
      if (!(await warmWorktreeStale(project, env, signal))) return false;
      return refillWarmWorktree(project, this.#deps.prepare, env, signal, { replace: true });
    });
  }

  #run(projectId: string, kind: string, job: (project: Project, env: NodeJS.ProcessEnv, signal: AbortSignal) => Promise<boolean>): void {
    const { stopSignal } = this.#deps;
    if (stopSignal.aborted || this.#jobs.has(projectId)) return;
    const project = loadProjects(this.#deps.home).find((p) => p.id === projectId);
    if (!project?.git || !project.warmPool) return;
    const controller = new AbortController();
    const onStop = () => controller.abort();
    stopSignal.addEventListener("abort", onStop, { once: true });
    const started = Date.now();
    const promise = job(project, { ...process.env, ...toolEnv(this.#deps.home) }, controller.signal)
      .then((built) => {
        if (!built || controller.signal.aborted) return;
        console.log(`${new Date().toISOString()} warm ${projectId}: ${kind} ready in ${Math.round((Date.now() - started) / 1000)}s`);
        this.#deps.changed();
      })
      .catch((error) => console.error(`warm ${projectId}: ${kind} failed: ${String(error).slice(0, 300)}`))
      .finally(() => {
        stopSignal.removeEventListener("abort", onStop);
        if (this.#jobs.get(projectId)?.controller !== controller) return;
        this.#jobs.delete(projectId);
        if (this.#fillAfter.delete(projectId) && !controller.signal.aborted) this.fill(projectId);
      });
    this.#jobs.set(projectId, { controller, promise });
    this.#deps.trackJob(promise);
  }
}
