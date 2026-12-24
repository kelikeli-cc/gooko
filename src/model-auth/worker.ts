// `node src/model-auth/worker.ts <list|login|logout|check|test> [provider] [oauth|api_key|model]` — model sign-ins through Pi's
// `ModelRuntime`, in a child process the server starts (src/model-auth/manager.ts). Its environment holds Gooko's Pi
// directory (`PI_CODING_AGENT_DIR`) and the proxy with `NODE_USE_ENV_PROXY=1`, so the provider requests go through it
// without the server's own traffic doing so. One JSON object per line on stdout; a login reads answers on stdin.
import { CredentialSynchronizationError, getAgentDir, ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { jsonLines } from "../jsonl.ts";
import type { WorkerInput, WorkerOutput, WorkerProvider } from "./types.ts";

type Interaction = Parameters<ModelRuntime["login"]>[2];
type Prompt = Parameters<Interaction["prompt"]>[0];

const send = (message: WorkerOutput) => process.stdout.write(`${JSON.stringify(message)}\n`);
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Providers someone can sign in to, plus any already configured another way (environment, models.json). */
async function list(runtime: ModelRuntime): Promise<WorkerProvider[]> {
  const stored = new Map((await runtime.listCredentials()).map((c) => [c.providerId, c.type]));
  return runtime
    .getProviders()
    .map((provider): WorkerProvider | undefined => {
      const { oauth, apiKey } = provider.auth;
      const status = runtime.getProviderAuthStatus(provider.id);
      if (!oauth && !apiKey?.login && !status.configured) return undefined;
      return {
        id: provider.id,
        name: provider.name,
        ...(oauth
          ? { oauth: { name: oauth.name, ...(oauth.loginLabel ? { label: oauth.loginLabel } : {}), subscription: oauth.isSubscription === true } }
          : {}),
        ...(apiKey?.login ? { apiKey: { name: apiKey.name } } : {}),
        configured: status.configured,
        ...(status.source ? { source: status.source } : {}),
        ...(status.label ? { label: status.label } : {}),
        ...(stored.has(provider.id) ? { stored: stored.get(provider.id) } : {}),
      };
    })
    .filter((p): p is WorkerProvider => p !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Signs in, asking the server for each answer; the stored credential never leaves this process. */
async function login(runtime: ModelRuntime, providerId: string, type: "oauth" | "api_key"): Promise<void> {
  const controller = new AbortController();
  const waiting = new Map<number, { resolve: (value: string) => void; reject: (error: Error) => void }>();
  let next = 0;
  const read = jsonLines((line) => {
    let input: WorkerInput;
    try {
      input = JSON.parse(line) as WorkerInput;
    } catch {
      return;
    }
    if (input.t === "cancel") controller.abort(new Error("Login cancelled"));
    else if (input.t === "answer") {
      waiting.get(input.id)?.resolve(input.value);
      waiting.delete(input.id);
    }
  });
  // The server went away: nobody can answer any more.
  const gone = () => controller.abort(new Error("Login cancelled"));
  process.stdin.on("data", read).once("end", gone);
  controller.signal.addEventListener("abort", () => {
    for (const pending of waiting.values()) pending.reject(new Error("Login cancelled"));
    waiting.clear();
  });
  const interaction: Interaction = {
    signal: controller.signal,
    prompt(prompt: Prompt) {
      const id = ++next;
      const { signal, ...shown } = prompt;
      return new Promise<string>((resolve, reject) => {
        if (controller.signal.aborted) return reject(new Error("Login cancelled"));
        waiting.set(id, { resolve, reject });
        send({ t: "prompt", id, prompt: shown });
        // The browser's callback can finish a step before the pasted address, closing just that prompt.
        signal?.addEventListener(
          "abort",
          () => {
            if (!waiting.delete(id)) return;
            send({ t: "prompt_closed", id });
            reject(signal.reason instanceof Error ? signal.reason : new Error("Prompt closed"));
          },
          { once: true },
        );
      });
    },
    notify: (event) => send({ t: "event", event }),
  };
  const settings = SettingsManager.create(process.cwd(), getAgentDir(), { projectTrusted: false });
  try {
    await runtime.login(providerId, type, interaction, { getDeviceId: () => settings.getOrCreateDeviceId() });
  } catch (error) {
    // Saved, and only Pi's own bookkeeping after it failed (or a cancel landed just then): the login counts.
    if (!(error instanceof CredentialSynchronizationError)) throw error;
  } finally {
    // Done reading: stdin no longer keeps the process alive.
    process.stdin.off("data", read).off("end", gone).pause();
  }
  send({ t: "stored" });
  // Dynamic catalogs stay empty until the first signed-in refresh; a failure here leaves the login in place.
  const refreshed = await runtime.refresh({ providers: [providerId], signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
  const refreshError = refreshed?.errors.get(providerId);
  const models = runtime
    .getAvailableSnapshot()
    .filter((m) => m.provider === providerId)
    .map((m) => m.id);
  send({ t: "done", models, ...(refreshError ? { warning: refreshError.message } : {}) });
}

/** Resolves every stored subscription login, refreshing the ones about to expire: those that fail need signing in again. */
async function check(runtime: ModelRuntime): Promise<void> {
  const results: { provider: string; ok: boolean; error?: string; skipped?: true }[] = [];
  // Well inside the server's limit: a refresh is not cut between the provider rotating a token and Pi saving it.
  const deadline = Date.now() + 60_000;
  for (const credential of await runtime.listCredentials()) {
    if (credential.type !== "oauth") continue;
    if (Date.now() > deadline) {
      results.push({ provider: credential.providerId, ok: true, skipped: true });
      continue;
    }
    try {
      const auth = await runtime.getAuth(credential.providerId, { signal: AbortSignal.timeout(30_000) });
      results.push(auth ? { provider: credential.providerId, ok: true } : { provider: credential.providerId, ok: false, error: "not signed in" });
    } catch (error) {
      results.push({ provider: credential.providerId, ok: false, error: errorText(error) });
    }
  }
  send({ t: "checked", results });
}

/** The smallest request a conversation would make: whether this model answers with the sign-in and network as they are. */
async function test(runtime: ModelRuntime, providerId: string, modelId: string): Promise<void> {
  const model = runtime.getModel(providerId, modelId);
  if (!model) {
    send({ t: "tested", ok: false, error: `no model ${providerId}/${modelId}` });
    return;
  }
  const reply = await runtime.completeSimple(
    model,
    { messages: [{ role: "user", content: "Reply with OK.", timestamp: Date.now() }] },
    { maxTokens: 16, maxRetries: 0, signal: AbortSignal.timeout(45_000) },
  );
  // Aborted is the 45 s limit: no answer in time, the network's.
  send(
    reply.stopReason === "aborted"
      ? { t: "tested", ok: false, error: `timed out after 45 s${reply.errorMessage ? `: ${reply.errorMessage}` : ""}` }
      : reply.stopReason === "error"
        ? { t: "tested", ok: false, error: reply.errorMessage ?? reply.stopReason }
        : { t: "tested", ok: true },
  );
}

const [op, provider, type] = process.argv.slice(2);
try {
  // Listing needs the availability check (which providers are configured); it reads the sign-ins, not the network.
  // A test fetches a provider's model list first if it has to, like a conversation.
  const runtime = await ModelRuntime.create({
    allowModelNetwork: op === "test",
    refreshOnCreate: op === "list" || op === "test",
    signal: AbortSignal.timeout(op === "test" ? 30_000 : 15_000),
  });
  if (op === "list") send({ t: "providers", providers: await list(runtime) });
  else if (op === "login" && provider && (type === "oauth" || type === "api_key")) await login(runtime, provider, type);
  else if (op === "logout" && provider) {
    await runtime.logout(provider);
    send({ t: "done" });
  } else if (op === "check") await check(runtime);
  else if (op === "test" && provider && type) await test(runtime, provider, type);
  else throw new Error(`usage: worker.ts list | login <provider> <oauth|api_key> | logout <provider> | check | test <provider> <model>`);
  await runtime.settleCredentialWrites();
} catch (error) {
  send({ t: "error", message: errorText(error) });
  process.exitCode = 1;
}
