// One secret vault per person (docs/multi-user.md §4.5): their permanent secrets sealed in their own vault file
// (src/vault) with their own list; temporary ones and grants stay with each conversation inside it.
import { projectOwner } from "../access.ts";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { personSecretsFile } from "../people.ts";
import type { Store } from "../store.ts";
import { EnvelopeVault, VaultKey } from "./envelope.ts";
import { masterKeyStoreFor } from "./master-key.ts";
import { SecretVault } from "./secrets.ts";

export class SecretVaults {
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #key: VaultKey;
  readonly #vaults = new Map<string, SecretVault>();
  #serverVault?: EnvelopeVault;

  constructor(home: GookoHome, store: Store, key = new VaultKey(home.root, masterKeyStoreFor(home.root))) {
    this.#home = home;
    this.#store = store;
    this.#key = key;
  }

  /** Server-scoped vault (`server/secrets.vault.json`) for instance & transport secrets (never reachable by secret-get). */
  server(): EnvelopeVault {
    if (!this.#serverVault) {
      this.#serverVault = new EnvelopeVault({ root: this.#home.root, userId: "server", scope: "server", key: this.#key });
    }
    return this.#serverVault;
  }

  /** The vault of a person. */
  for(userId: string): SecretVault {
    let vault = this.#vaults.get(userId);
    if (!vault) {
      if (!this.#store.accounts.user(userId)) throw clientError(`Member not found: ${userId}`, `找不到这个成员：${userId}`, "not_found");
      const backend = new EnvelopeVault({ root: this.#home.root, userId, key: this.#key });
      const grantsKey = `conversation-grants:${userId}`;
      const projectGrantsKey = `project-grants:${userId}`;
      vault = new SecretVault({
        metaPath: personSecretsFile(this.#home, userId),
        backend,
        attention: this.#store.attention,
        // Authenticated with the server's sealed vault key so an agent shell cannot forge grants across restarts.
        conversationGrants: {
          load: () => {
            const srv = this.server();
            if (!srv.has(grantsKey)) return {};
            const parsed = JSON.parse(srv.get(grantsKey) ?? "{}") as Record<string, readonly string[]>;
            const live: Record<string, readonly string[]> = {};
            for (const [convId, names] of Object.entries(parsed)) {
              const row = this.#store.conversation(convId);
              if (row && row.userId === userId && row.status !== "archived") live[convId] = names;
            }
            return live;
          },
          save: (grants) => {
            const srv = this.server();
            if (Object.keys(grants).length === 0) {
              if (srv.has(grantsKey)) srv.delete(grantsKey);
            } else {
              srv.set(grantsKey, JSON.stringify(grants));
            }
          },
        },
        // The same for project grants. A project of someone else, or one removed meanwhile, is dropped for good: it does
        // not come back with a project of the same id. Missing means none (an entry can be deleted, never forged).
        projectGrants: {
          load: () => {
            const srv = this.server();
            if (!srv.has(projectGrantsKey)) return undefined;
            const parsed = JSON.parse(srv.get(projectGrantsKey) ?? "{}") as Record<string, readonly string[]>;
            const own = Object.entries(parsed).filter(([project]) => projectOwner(this.#home.root, project) === userId);
            if (own.length < Object.keys(parsed).length) srv.set(projectGrantsKey, JSON.stringify(Object.fromEntries(own)));
            return Object.fromEntries(own);
          },
          save: (grants) => {
            const srv = this.server();
            if (Object.keys(grants).length > 0) srv.set(projectGrantsKey, JSON.stringify(grants));
            else if (srv.has(projectGrantsKey)) srv.delete(projectGrantsKey);
          },
        },
        // Who used a project grant and when, by name only: a grant reaches every session of the project.
        onProjectUse: ({ conversationId, project, names }) =>
          console.error(`${new Date().toISOString()} secret ${names.join(",")} used by ${conversationId} via project ${project}`),
      });
      this.#vaults.set(userId, vault);
    }
    return vault;
  }

  /** The vault of the person a conversation belongs to. */
  ofConversation(id: string): SecretVault {
    const row = this.#store.conversation(id);
    if (!row) throw clientError(`Conversation not found: ${id}`, `找不到这个对话：${id}`, "not_found");
    return this.for(row.userId);
  }

  /** Wipes the master key held in memory and unsubscribes per-person vault listeners. */
  dispose(): void {
    for (const vault of this.#vaults.values()) vault.dispose();
    this.#vaults.clear();
    this.#key.dispose();
  }
}
