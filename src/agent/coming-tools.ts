// Servers that are still connecting (an extension's pending namespaces). Durable lists them for scripts and has a call of
// one of their tools wait; when one does not come, a script reads why.
import { once } from "node:events";
import type { LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import type { ToolNamespace } from "@earendil-works/pi-durable";
import { messageOf } from "./core.ts";
import { durableNamespace } from "./loadout.ts";

type Coming = Pick<LoadExtensionsResult["runtime"], "pendingNamespaces">;

export class ComingTools {
  readonly #runtime: Coming;
  readonly #changed: () => void;
  readonly #seen = new WeakSet<object>();
  readonly #failures = new Map<string, string>();

  /** `changed`: one of them came, or will not. */
  constructor(runtime: Coming, changed: () => void) {
    this.#runtime = runtime;
    this.#changed = changed;
  }

  get namespaces(): ToolNamespace[] {
    return [...this.#runtime.pendingNamespaces.values()].map((coming) => {
      const { namespace, ready } = coming;
      if (!this.#seen.has(coming)) {
        this.#seen.add(coming);
        this.#failures.delete(namespace.name);
        void ready.catch((error) => this.#failures.set(namespace.name, messageOf(error))).then(this.#changed);
      }
      return { ...durableNamespace(namespace), pending: true };
    });
  }

  /** Resolves when none is still connecting, or when `signal` aborts. */
  async settled(signal: AbortSignal): Promise<void> {
    const coming = [...this.#runtime.pendingNamespaces.values()].map(({ ready }) => ready);
    if (coming.length === 0 || signal.aborted) return;
    await Promise.race([Promise.allSettled(coming), once(signal, "abort")]);
  }

  /** Why the servers named in `text` (a tool's name, a script) did not connect. */
  whyMissing(text: string): string | undefined {
    const named = [...this.#failures].filter(([server]) => new RegExp(`${RegExp.escape(server)}(__|[^\\w-]|$)`).test(text));
    return named.map(([server, reason]) => `${server} failed to connect: ${reason}`).join("\n") || undefined;
  }
}
