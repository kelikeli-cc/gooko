// Every person's own managed browser (docs/multi-user.md §4.5): their cua-driver profile, logins, session and lease
// (src/browser-control.ts), and what the shared computer needs to know about the people at it.

import { assistantSlugFromId } from "../assistant.ts";
import { BrowserController as Browser, type BrowserController, type BrowserDriver } from "../browser-control.ts";
import { clientError } from "../client-errors.ts";
import type { ComputerController, ComputerPeople } from "../computer-control.ts";
import type { GookoHome } from "../home.ts";
import type { LeaseInfo, LeaseManager } from "../lease.ts";
import { say } from "../local-text.ts";
import { mainOf } from "../people.ts";
import type { AutomationLeaseView } from "../protocol.ts";
import type { PushNotifyEvent } from "../push/routing.ts";
import type { PushService } from "../push/service.ts";
import { personLanguage } from "../reply-language.ts";
import type { Store } from "../store.ts";
import { readIdentity } from "./identity.ts";

/** How often a person is told a password dialog holds their browser. */
const DIALOG_NOTICE_MS = 10 * 60_000;

/** The managed browsers' way to cua-driver: through the computer's one connection (src/computer-control.ts). */
export function computerDriver(computer: () => ComputerController): BrowserDriver {
  return {
    installed: () => computer().installed(),
    call: (key, tool, args, dir, timeoutMs) => computer().driverCall(key, tool, args, dir, timeoutMs),
    end: (key) => computer().endSession(key),
  };
}

export class Browsers {
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #leases: LeaseManager;
  readonly #driver: BrowserDriver;
  readonly #browsers = new Map<string, BrowserController>();
  readonly #push: () => Pick<PushService, "notify"> | undefined;
  /** When each person was last told a password dialog holds their browser. */
  readonly #toldDialog = new Map<string, number>();

  constructor(
    home: GookoHome,
    store: Store,
    leases: LeaseManager,
    driver: BrowserDriver,
    push: () => Pick<PushService, "notify"> | undefined = () => undefined,
  ) {
    this.#home = home;
    this.#store = store;
    this.#leases = leases;
    this.#driver = driver;
    this.#push = push;
  }

  /** The managed browser of a person. */
  for(userId: string): BrowserController {
    let browser = this.#browsers.get(userId);
    if (!browser) {
      if (!this.#store.accounts.user(userId)) throw clientError(`Member not found: ${userId}`, `找不到这个成员：${userId}`);
      browser = new Browser(userId, this.#driver, this.#leases, { onSystemDialog: (conversationId) => this.#systemDialog(userId, conversationId) });
      this.#browsers.set(userId, browser);
    }
    return browser;
  }

  /**
   * A password dialog on the host Mac holds a person's browser: only someone at the Mac can answer it, so the person is
   * told on their devices (once in DIALOG_NOTICE_MS), not only the conversation that hit it.
   */
  #systemDialog(userId: string, conversationId: string, now = Date.now()): void {
    if (now - (this.#toldDialog.get(userId) ?? 0) < DIALOG_NOTICE_MS) return;
    this.#toldDialog.set(userId, now);
    const row = this.#store.conversation(conversationId);
    const kind = row?.kind === "assistant" || row?.kind === "session" ? row.kind : "main";
    const language = personLanguage(this.#home, this.#store, userId);
    const event: PushNotifyEvent = {
      userId,
      conversationId: kind === "main" ? mainOf(userId) : conversationId,
      conversationKind: kind,
      // As its replies are (src/push/triggers.ts).
      senderId: kind === "assistant" ? (assistantSlugFromId(conversationId) ?? conversationId) : kind,
      title: (kind !== "main" && row?.title) || readIdentity(this.#home, userId).name,
      body: say(
        language,
        "A Keychain prompt is holding up the browser. Enter the password or dismiss it on the Mac.",
        "钥匙串弹窗拦住了浏览器，到 Mac 上输入密码或关闭",
      ),
      kind: "reply",
    };
    void this.#push()
      ?.notify(event)
      .catch(() => undefined);
  }

  /** What the shared computer needs to know about the people at it (src/computer-control.ts). */
  computerPeople(running: (conversationId: string) => boolean): ComputerPeople {
    const personOf = (id: string) => this.#store.conversation(id)?.userId ?? "";
    return {
      holderLabel: (holder, waiting) => {
        if (personOf(holder) === personOf(waiting)) return `conversation ${holder}`;
        const user = this.#store.accounts.user(personOf(holder));
        return user ? `${readIdentity(this.#home, user.id).name} (${user.name}'s Gooko)` : "someone else";
      },
      beforeCapture: (id) => this.hideAllBut(personOf(id)),
      foreignPids: (id) => this.pidsOfOthers(personOf(id)),
      running,
      sessionLabel: (id) => {
        // A person's browser runs in a session of its own (`browser:<userId>`).
        if (id.startsWith("browser:")) return `${this.#store.accounts.user(id.slice(8))?.name ?? ""} · Browser`;
        const row = this.#store.conversation(id);
        const person = this.#store.accounts.user(row?.userId ?? "")?.name ?? "";
        const title = row?.kind === "main" ? readIdentity(this.#home, row.userId).name : (row?.title ?? id);
        return person ? `${person} · ${title}` : title;
      },
    };
  }

  /** Hides every managed Chrome but this person's, before their screen is captured. */
  async hideAllBut(userId: string): Promise<void> {
    await Promise.all(this.#others(userId).map((browser) => browser.hide()));
  }

  /** Process ids of every managed Chrome but this person's: never acted on for them. */
  async pidsOfOthers(userId: string): Promise<Set<number>> {
    return new Set((await Promise.all(this.#others(userId).map((browser) => browser.pids()))).flat());
  }

  async stop(): Promise<void> {
    await Promise.allSettled([...this.#browsers.values()].map((browser) => browser.stop()));
  }

  #others(userId: string): BrowserController[] {
    return this.#store.accounts
      .listUsers()
      .filter((u) => u.id !== userId)
      .map((u) => this.for(u.id));
  }
}

/** A lease as `viewer` sees it: their own conversation by title, someone else's only by whose it is. */
export function leaseView(store: Store, lease: LeaseInfo | undefined, viewer: string): AutomationLeaseView | undefined {
  if (!lease) return undefined;
  const conv = store.conversation(lease.holder);
  if (conv && conv.userId !== viewer) return { holder: "", holderTitle: store.accounts.user(conv.userId)?.name ?? "", expiresAt: lease.expiresAt };
  return { holder: lease.holder, holderTitle: conv?.title, expiresAt: lease.expiresAt };
}
