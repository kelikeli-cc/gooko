// What a model sign-in shows next, read from the server's view of it (`model_auth`). Pi words its questions in English
// and for a terminal; what is known of them is worded here, and the ones with one sensible answer are not asked.
// Framework-free so `node --test` reads it directly.
import { providerName } from "./loginWords.ts";
import type { ModelLoginPrompt, ModelLoginView, ModelProvider } from "./modelAuthTypes.ts";

export type LoginMethod = "oauth" | "api_key";
/**
 * `browser`: the sign-in page sends the browser back by itself. `code`: it shows a code to paste. `device`: a code to
 * enter there. `answer`: a key or a line of text. `choose`: a choice only the person can make.
 */
export type LoginStep = "connecting" | "browser" | "code" | "device" | "answer" | "choose" | "finishing" | "done" | "failed";

export const loginEnded = (state: ModelLoginView["state"]) => state === "done" || state === "error" || state === "cancelled";

/** The page sends the browser back to a port on the host: a browser elsewhere ends on an address that does not open. */
export function returnsToHost(authUrl: string | undefined): boolean {
  try {
    const query = new URL(authUrl ?? "").searchParams;
    // OpenRouter's own name for it is `callback_url`.
    const back = new URL(query.get("redirect_uri") ?? query.get("callback_url") ?? "");
    return back.hostname === "localhost" || back.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

const BROWSER = "browser";
/** Ways that work with the browser on another computer than the host. */
const ELSEWHERE = ["copy_code", "device_code", "device-code"];

/** Pi asks how to sign in; where the person sits answers it. Undefined when there is a way not known here: then ask. */
export function ownWay(prompt: ModelLoginPrompt | undefined, onHost: boolean): string | undefined {
  if (prompt?.type !== "select") return undefined;
  const ids = prompt.options.map((option) => option.id);
  if (!ids.includes(BROWSER) || !ids.every((id) => id === BROWSER || ELSEWHERE.includes(id))) return undefined;
  return onHost ? BROWSER : (ELSEWHERE.find((id) => ids.includes(id)) ?? BROWSER);
}

export function loginStep(login: ModelLoginView | undefined, onHost: boolean): LoginStep {
  if (!login) return "connecting";
  if (login.state === "done") return "done";
  if (loginEnded(login.state)) return "failed";
  const { prompt } = login;
  if (prompt?.type === "select") return ownWay(prompt, onHost) ? "connecting" : "choose";
  if (prompt?.type === "manual_code") return returnsToHost(login.authUrl) ? "browser" : "code";
  if (prompt) return "answer";
  if (login.deviceCode) return "device";
  // The page was opened and nothing is asked any more: the provider is answering.
  return login.authUrl || login.messages.length > 0 ? "finishing" : "connecting";
}

/** What to do in the browser, true for the whole of a sign-in: which way it goes is known once its page or code is there. */
export function loginIntro(login: ModelLoginView | undefined, onHost: boolean): "browser" | "address" | "code" | "device" | undefined {
  if (login?.deviceCode) return "device";
  if (login?.authUrl) return !returnsToHost(login.authUrl) ? "code" : onHost ? "browser" : "address";
  return onHost ? "browser" : undefined;
}

/** Pi says when a question may be left empty ("blank for github.com", "press Enter to continue"); an account id may not. */
export const mayBeBlank = (prompt: ModelLoginPrompt | undefined) => prompt?.type === "text" && /\bblank\b|press enter/i.test(prompt.message);

/** What people call the account; brand names, the same in every language. A key belongs to the company, except Gemini's. */
export function accountName(provider: Pick<ModelProvider, "id" | "name">, method: LoginMethod | undefined): string {
  if (provider.id === "google") return "Gemini";
  if (method !== "oauth") return providerName(provider);
  return { anthropic: "Claude", openai: "ChatGPT", "openai-codex": "ChatGPT" }[provider.id] ?? providerName(provider);
}

/** Pi's progress lines ("Exchanging authorization code…") say what the step already shows; a notice is worth reading. */
export const loginNotice = (login: ModelLoginView | undefined): string | undefined => (login?.links?.length ? login.messages.at(-1) : undefined);
