// Which saved secrets each project's coding sessions may use, by project id. Kept in the server's sealed vault
// (src/vault/vaults.ts) and never in secrets.json or project.json: a session's shell can edit both, and a grant it
// forged there would take effect at the next restart. A sealed entry can still be deleted, never forged: one that is
// missing means no grants. The SecretVault owns one and checks names against its backend.

import { clientError } from "../client-errors.ts";
import { VALID_PROJECT_ID } from "../projects/common.ts";
import { VALID_SECRET_NAME } from "./secret-validation.ts";

/**
 * Sealed persistence for grants by key (conversation or project id) → secret names (names only, never values).
 * `load` answers undefined when nothing was ever saved.
 */
export interface SealedGrantStore {
  load(): Record<string, readonly string[]> | undefined;
  save(grants: Record<string, readonly string[]>): void;
}

type Grants = Map<string, Set<string>>;

export class ProjectGrants {
  readonly #store: SealedGrantStore | undefined;
  readonly #exists: (name: string) => boolean;
  /** Undefined while the sealed grants could not be read (a locked Keychain): read again before they are used. */
  #grants: Grants | undefined;

  /** Opening writes nothing (the master key is needed only once something is granted). */
  constructor(store: SealedGrantStore | undefined, exists: (name: string) => boolean) {
    this.#store = store;
    this.#exists = exists;
    this.#grants = this.#read();
  }

  #read(): Grants | undefined {
    if (!this.#store) return new Map();
    try {
      const grants: Grants = new Map();
      for (const [project, names] of Object.entries(this.#store.load() ?? {})) {
        if (!VALID_PROJECT_ID.test(project) || !Array.isArray(names)) continue;
        const valid = new Set(names.filter((name): name is string => typeof name === "string" && VALID_SECRET_NAME.test(name) && this.#exists(name)));
        if (valid.size > 0) grants.set(project, valid);
      }
      return grants;
    } catch {
      return undefined;
    }
  }

  /** The grants, read again if they could not be before; nothing (none apply) while they still cannot. */
  #current(): Grants | undefined {
    this.#grants ??= this.#read();
    return this.#grants;
  }

  /** For a change: never written over grants that could not be read, which would drop every other project's. */
  #forChange(): Grants {
    const grants = this.#current();
    if (!grants) throw clientError("Saved secrets cannot be read right now; try again", "暂时读不到已保存的密钥，请稍后再试", "unavailable");
    return grants;
  }

  has(project: string, name: string): boolean {
    return this.#current()?.get(project)?.has(name) ?? false;
  }

  names(project: string): string[] {
    return [...(this.#current()?.get(project) ?? [])];
  }

  /** Replaces a project's grants with `names` (already checked). Kept only once saved. */
  set(project: string, names: ReadonlySet<string>): void {
    const grants = this.#forChange();
    const had = grants.get(project) ?? new Set<string>();
    if (had.size === names.size && [...names].every((name) => had.has(name))) return;
    const next = new Map(grants);
    if (names.size > 0) next.set(project, new Set(names));
    else next.delete(project);
    this.#save(next);
    this.#grants = next;
  }

  /** A saved secret was deleted: no project keeps it (grants that cannot be read now drop it when read: `exists`). */
  forget(name: string): void {
    const grants = this.#current();
    if (!grants || ![...grants.values()].some((names) => names.has(name))) return;
    const next: Grants = new Map();
    for (const [project, names] of grants) {
      const left = new Set([...names].filter((n) => n !== name));
      if (left.size > 0) next.set(project, left);
    }
    this.#save(next);
    this.#grants = next;
  }

  /** The projects a saved secret is granted to. */
  projectsOf(name: string): string[] {
    return [...(this.#current() ?? [])]
      .filter(([, names]) => names.has(name))
      .map(([project]) => project)
      .sort();
  }

  #save(grants: Grants): void {
    const out: Record<string, string[]> = {};
    for (const [project, names] of grants) if (names.size > 0) out[project] = [...names].sort();
    this.#store?.save(out);
  }
}
