// The owner's model sign-ins in the running server: after a change the model list is asked again and every
// conversation's Pi process restarts with the new sign-ins (a running turn first finishes); a few times a day the
// subscription logins are checked, and one that fails two checks in a row (not just a Mac waking up offline) is told to
// the owner. A turn its provider refused because the login expired tells them at once, and holds the scheduled tasks on
// that provider until the sign-ins change.
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pick } from "../client-errors.ts";
import type { ConversationHost } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { mainOf } from "../people.ts";
import { pushEvent } from "../push/notice.ts";
import type { PushService } from "../push/service.ts";
import { personLanguage } from "../reply-language.ts";
import type { ConversationRow, NoteDetails, Store } from "../store.ts";
import { expiredSignIn } from "./expired.ts";
import { ModelAuthManager } from "./manager.ts";
import { hostPiAuth } from "./pi-link.ts";

const CHECK_EVERY_MS = 6 * 3_600_000;
const FIRST_CHECK_MS = 5 * 60_000;

/** Failed checks in a row per provider, and those the owner was told about (kept across restarts). */
interface Alerts {
  failures: Record<string, number>;
  told: string[];
  /** Logins their provider called expired, and when the refused request began. */
  expired: Record<string, number>;
}

const alertsFile = (home: Pick<GookoHome, "root">) => join(home.root, "server", "model-auth-alerts.json");

function readAlerts(home: Pick<GookoHome, "root">): Alerts {
  try {
    const raw = JSON.parse(readFileSync(alertsFile(home), "utf8")) as Partial<Alerts>;
    return { failures: raw.failures ?? {}, told: Array.isArray(raw.told) ? raw.told : [], expired: raw.expired ?? {} };
  } catch {
    return { failures: {}, told: [], expired: {} };
  }
}

/** Providers whose sign-in stopped working (the owner was told), for Settings. */
export const failingSignIns = (home: Pick<GookoHome, "root">): readonly string[] => readAlerts(home).told;

type NoteTo = (conversation: string, subject: string, text: string, details: NoteDetails) => void;

export class ModelAuthLive {
  readonly manager: ModelAuthManager;
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #host: ConversationHost;
  readonly #push: Pick<PushService, "notify">;
  readonly #noteTo: NoteTo;
  #timer?: NodeJS.Timeout;
  #stopped = false;

  constructor(
    { home, store, host, push }: { home: GookoHome; store: Store; host: ConversationHost; push: Pick<PushService, "notify"> },
    noteTo: NoteTo,
    changed: () => void = () => undefined,
  ) {
    this.#home = home;
    this.#store = store;
    this.#host = host;
    this.#push = push;
    this.#noteTo = noteTo;
    this.manager = new ModelAuthManager(home, (change) => {
      host.forgetModels();
      for (const conversation of host.list()) void host.recycle(conversation.id).catch(() => undefined);
      changed();
      // Signed in (or out) again: an earlier failure of it is over. Another sign-in file: all of them are.
      if (change.provider) this.#forget(change.provider);
      else this.#save({ failures: {}, told: [], expired: {} });
      if (change.link === "repaired")
        this.#tell(
          `Pi’s sign-in file on the host (${hostPiAuth()}) is gone, so Gooko went back to its own sign-ins. Sign in again in Settings → Models & providers if none work.`,
          `主机上 Pi 的登录文件（${hostPiAuth()}）已不存在，Gooko 已改回用自己的登录。如果没有可用的登录，请在「设置 → 模型与服务商」里重新登录。`,
        );
    });
  }

  start(): void {
    const run = (delay: number) => {
      if (this.#stopped) return;
      this.#timer = setTimeout(() => {
        void this.check()
          .catch((error) => console.error(`${new Date().toISOString()} model sign-in check:`, error instanceof Error ? error.message : error))
          .finally(() => run(CHECK_EVERY_MS));
      }, delay);
      this.#timer.unref();
    };
    const repaired = this.manager.repairLink();
    // First-run setup opens on this list: read before someone waits for it.
    if (!this.#store.answeredBefore()) void repaired.then(() => this.manager.providers()).catch(() => undefined);
    run(FIRST_CHECK_MS);
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.manager.stop();
  }

  /** Entries a conversation just stored: a reply refused because its provider's login expired is told at once. */
  stored(_row: Pick<ConversationRow, "id" | "kind">, entries: readonly unknown[]): void {
    for (const entry of entries) {
      const refused = expiredSignIn(entry);
      // Signed in again since that request began: what it was refused with is gone.
      if (!refused || this.#signInsChangedSince(refused.at)) continue;
      const { failures, told, expired } = readAlerts(this.#home);
      const known = told.includes(refused.provider);
      this.#save({ failures, told: known ? told : [...told, refused.provider], expired: { ...expired, [refused.provider]: refused.at } });
      if (!known) void this.#tellExpired(refused.provider);
    }
  }

  /**
   * Whether a scheduled task on this model waits: its login expired and the sign-ins are still the same. Read from the
   * file, so a sign-in the server did not see (`gooko auth login`) lets it go on too.
   */
  holds(model: string | undefined): boolean {
    const at = readAlerts(this.#home).expired[model?.split("/")[0] ?? ""];
    return at !== undefined && !this.#signInsChangedSince(at);
  }

  #signInsChangedSince(at: number): boolean {
    try {
      return statSync(join(this.#home.piDir, "auth.json")).mtimeMs > at;
    } catch {
      return true;
    }
  }

  async #tellExpired(provider: string): Promise<void> {
    const name = (await this.manager.providers().catch(() => [])).find((p) => p.id === provider)?.name ?? provider;
    this.#tell(
      `Your ${name} sign-in has expired. Sign in again in Settings → Models & providers. Scheduled tasks that use it wait until then.`,
      `${name} 的登录已过期，请前往「设置 → 模型与服务商」重新登录。用到它的定时任务会等你登录后再运行。`,
    );
  }

  /** Notes each login that failed two checks in a row, once: until it works again. */
  async check(): Promise<void> {
    await this.manager.repairLink();
    const { failing, skipped } = await this.manager.check();
    if (this.#stopped) return;
    const before = readAlerts(this.#home);
    // One not reached this time (the check ran out of time) keeps what it had.
    const failures = Object.fromEntries([
      ...failing.map((provider) => [provider, (before.failures[provider] ?? 0) + 1]),
      ...skipped.flatMap((provider) => (provider in before.failures ? [[provider, before.failures[provider]]] : [])),
    ]);
    const fresh = failing.filter((provider) => (failures[provider] ?? 0) >= 2 && !before.told.includes(provider));
    if (fresh.length) {
      const names = new Map((await this.manager.providers().catch(() => [])).map((p) => [p.id, p.name]));
      const list = fresh.map((provider) => names.get(provider) ?? provider).join(", ");
      this.#tell(
        `Your ${list} sign-in couldn’t be refreshed and may have expired. Sign in again in Settings → Models & providers.`,
        `${list} 的登录信息刷新失败，可能已过期或失效，请前往「设置 → 模型与服务商」重新登录`,
      );
    }
    const told = [...before.told.filter((provider) => failing.includes(provider) || skipped.includes(provider)), ...fresh];
    const expired = Object.fromEntries(Object.entries(before.expired).filter(([provider]) => failing.includes(provider) || skipped.includes(provider)));
    this.#save({ failures, told, expired });
  }

  #tell(en: string, zh: string): void {
    if (this.#stopped) return;
    const owner = this.#store.accounts.owner().id;
    const main = mainOf(owner);
    const language = personLanguage(this.#home, this.#store, owner);
    const title = pick({ en: "Model sign-in", zh: "模型登录" }, language);
    const text = pick({ en, zh }, language);
    // As a routine's finding, the one kind of note whose words show without opening it.
    this.#noteTo(main, "model-sign-in", text, { kind: "routine", routine: title });
    if (this.#store.setUnread(main, true)) this.#host.listChanged();
    void this.#push.notify(pushEvent({ home: this.#home, store: this.#store }, owner, main, { title, body: text, kind: "routine" })).catch(() => undefined);
  }

  #forget(provider: string): void {
    const alerts = readAlerts(this.#home);
    if (!(provider in alerts.failures) && !alerts.told.includes(provider) && !(provider in alerts.expired)) return;
    delete alerts.failures[provider];
    delete alerts.expired[provider];
    this.#save({ ...alerts, told: alerts.told.filter((p) => p !== provider) });
  }

  #save(alerts: Alerts): void {
    try {
      writeFileSync(alertsFile(this.#home), JSON.stringify(alerts));
    } catch (error) {
      console.error(`${new Date().toISOString()} model sign-in alerts:`, error instanceof Error ? error.message : error);
    }
  }
}
