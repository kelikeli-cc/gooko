// What the model sign-in worker (worker.ts) and the server (manager.ts) say to each other, and what the app sees.

/** A provider as the app lists it: how to sign in, and whether (and how) it is signed in now. */
export interface ModelProvider {
  readonly id: string;
  readonly name: string;
  /** Sign in with an account (OAuth); `subscription` when it uses a paid plan. */
  readonly oauth?: { readonly name: string; readonly label?: string; readonly subscription: boolean };
  /** Paste an API key. */
  readonly apiKey?: { readonly name: string };
  readonly configured: boolean;
  /** Where the working credential comes from: `stored` is Gooko's own login, `environment` a variable, and so on. */
  readonly source?: string;
  /** The variable or file it came from, e.g. `ANTHROPIC_API_KEY`. */
  readonly label?: string;
  /** The kind of login Gooko stored, if any (what signing out removes). */
  readonly stored?: "oauth" | "api_key";
}

/** One question during a login; `select` answers with an option id, `manual_code` with the pasted address or code. */
export type LoginPrompt =
  | { readonly type: "text" | "secret" | "manual_code"; readonly message: string; readonly placeholder?: string }
  | { readonly type: "select"; readonly message: string; readonly options: readonly { id: string; label: string; description?: string }[] };

/** What a provider tells the person signing in. */
export type LoginEvent =
  | { readonly type: "info"; readonly message: string; readonly links?: readonly { url: string; label?: string }[] }
  | { readonly type: "auth_url"; readonly url: string; readonly instructions?: string }
  | {
      readonly type: "device_code";
      readonly userCode: string;
      readonly verificationUri: string;
      readonly intervalSeconds?: number;
      readonly expiresInSeconds?: number;
    }
  | { readonly type: "progress"; readonly message: string };

export type WorkerOutput =
  | { readonly t: "providers"; readonly providers: readonly ModelProvider[] }
  | { readonly t: "prompt"; readonly id: number; readonly prompt: LoginPrompt }
  | { readonly t: "prompt_closed"; readonly id: number }
  | { readonly t: "event"; readonly event: LoginEvent }
  /** The credential is saved; the provider's model list is being fetched (`done` follows). */
  | { readonly t: "stored" }
  /** `models`: after a login, the ids of what the provider offers with it. */
  | { readonly t: "done"; readonly warning?: string; readonly models?: readonly string[] }
  | { readonly t: "checked"; readonly results: readonly { provider: string; ok: boolean; error?: string; skipped?: true }[] }
  /** One small request to a model answered (`ok`), or the provider's error. */
  | { readonly t: "tested"; readonly ok: boolean; readonly error?: string }
  | { readonly t: "error"; readonly message: string };

export type WorkerInput = { readonly t: "answer"; readonly id: number; readonly value: string } | { readonly t: "cancel" };

export type ModelLoginPrompt = LoginPrompt & { readonly id: number };

/** A login in progress, as the app polls it (`models.auth.*` `status`). */
export interface ModelLoginView {
  readonly loginId: string;
  readonly provider: string;
  readonly method: "oauth" | "api_key";
  readonly state: "starting" | "waiting" | "done" | "error" | "cancelled";
  /** The question waiting for an answer. */
  readonly prompt?: ModelLoginPrompt;
  /** The page to open in a browser. */
  readonly authUrl?: string;
  readonly instructions?: string;
  readonly deviceCode?: { readonly userCode: string; readonly verificationUri: string; readonly expiresAt?: number };
  /** What the person has to know or do for this sign-in (Pi's `info`), which its progress lines are not. */
  readonly notice?: string;
  /** The provider's latest status lines, newest last (English: they come from Pi). */
  readonly messages: readonly string[];
  readonly error?: string;
  /** Signed in, but the model list could not be refreshed yet. */
  readonly warning?: string;
  /** Signed in; the provider's model list is still being fetched. */
  readonly refreshing?: boolean;
  /** How many of its models this sign-in turned on (src/model-auth/offer.ts). */
  readonly turnedOn?: number;
}

/** The last connectivity test: one small request to a model (`server/model-test.json`). */
export interface ModelTest {
  readonly at: number;
  /** provider/model */
  readonly model: string;
  readonly ok: boolean;
  /** Why it failed: the sign-in (sign in again), the network (proxy), or anything else. */
  readonly kind?: "auth" | "network" | "other";
  /** The provider's message (English). */
  readonly error?: string;
}

/** Whether Gooko uses the Pi sign-ins of the host's own Pi (src/model-auth/pi-link.ts). */
export interface PiLinkState {
  /** The host has a Pi with a sign-in file. */
  readonly available: boolean;
  /** Gooko's sign-ins are that file. */
  readonly linked: boolean;
  /** Linked, but the file is gone: sign in again or stop using it. */
  readonly dangling: boolean;
}
