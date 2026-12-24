// The `model_auth` answers (src/model-auth/types.ts on the server).

export interface ModelProvider {
  id: string;
  name: string;
  oauth?: { name: string; label?: string; subscription: boolean };
  apiKey?: { name: string };
  configured: boolean;
  /** `stored`: Gooko's own sign-in; `environment`: a variable on the host; others: Pi's configuration. */
  source?: string;
  label?: string;
  stored?: "oauth" | "api_key";
}

export type ModelLoginPrompt = { id: number } & (
  | { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string }
  | { type: "select"; message: string; options: { id: string; label: string; description?: string }[] }
);

export interface ModelLoginView {
  loginId: string;
  provider: string;
  method: "oauth" | "api_key";
  state: "starting" | "waiting" | "done" | "error" | "cancelled";
  prompt?: ModelLoginPrompt;
  authUrl?: string;
  instructions?: string;
  deviceCode?: { userCode: string; verificationUri: string; expiresAt?: number };
  notice?: string;
  messages: string[];
  error?: string;
  warning?: string;
  refreshing?: boolean;
  /** How many of its models this sign-in turned on. */
  turnedOn?: number;
}

export interface PiLinkState {
  available: boolean;
  linked: boolean;
  dangling: boolean;
}

export interface ModelAuthList {
  providers: ModelProvider[];
  piLink: PiLinkState;
  /** Providers whose sign-in failed two checks in a row. */
  failing: string[];
  login?: ModelLoginView;
}

/** The plan a subscription sign-in uses, from Pi's name for it: "Anthropic (Claude Pro/Max)" → "Claude Pro/Max". */
export function planName(provider: Pick<ModelProvider, "oauth">): string | undefined {
  if (!provider.oauth?.subscription) return undefined;
  const plan = provider.oauth.name
    .match(/\(([^)]+)\)/)?.[1]
    ?.replace(/\s*subscription$/i, "")
    .trim();
  return plan || undefined;
}
