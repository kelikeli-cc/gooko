// The connectivity test of first-run setup and Settings: one small request to a model through the sign-in worker
// (worker.ts `test`), with the sign-ins and the proxy a conversation would use. The last result is kept in
// `server/model-test.json` for the setup status and `doctor`.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ClientLanguage, clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { runWorker } from "./manager.ts";
import type { ModelTest } from "./types.ts";

const file = (home: GookoHome) => join(home.root, "server", "model-test.json");
const MODEL_REF = /^([a-z0-9][a-z0-9._-]{0,63})\/(\S{1,200})$/;

/** What to do about a failed request: sign in again (`auth`), check the network or proxy (`network`), or neither. */
export function classifyModelError(message: string): ModelTest["kind"] {
  // A proxy refusing (407) is the network's, though it says "authentication"; so is a provider refusing the
  // country or region the request comes from (a 403), which a proxy fixes and signing in again does not.
  if (
    /\b407\b|proxy|unsupported_country|country, region|region (is )?not supported|not available in your (country|region)|location is not supported|request not allowed/i.test(
      message,
    )
  )
    return "network";
  if (
    /\b(401|403)\b|unauthori[sz]ed|forbidden|authenticat|invalid[\s_-]*(x-)?(api[\s_-]*key|token|credential)|not signed in|log ?in again|expired|revoked/i.test(
      message,
    )
  )
    return "auth";
  if (
    /ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|socket|fetch failed|network|timed? ?out|timeout|\bTLS\b|certificate|getaddrinfo/i.test(
      message,
    )
  )
    return "network";
  return "other";
}

export function readModelTest(home: GookoHome): ModelTest | undefined {
  try {
    const raw = JSON.parse(readFileSync(file(home), "utf8")) as ModelTest;
    return typeof raw.at === "number" && typeof raw.model === "string" && typeof raw.ok === "boolean" ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** Localizes Gooko's own worker errors in a stored `ModelTest` for display, leaving provider messages as-is. */
export function localizeModelTest(test: ModelTest, language?: ClientLanguage): ModelTest {
  if (language !== "zh-CN" || !test.error) return test;
  const error = localizeModelTestError(test.error);
  return error === test.error ? test : { ...test, error };
}

function localizeModelTestError(message: string): string {
  const missing = /^no model (.+)$/.exec(message);
  if (missing) return `找不到模型 ${missing[1]}`;
  const timedOut = /^timed out after 45 s(?:: (.+))?$/.exec(message);
  if (timedOut) return timedOut[1] ? `请求超时（45 秒）：${timedOut[1]}` : "请求超时（45 秒）";
  const unexpected = /^unexpected answer: (.+)$/.exec(message);
  if (unexpected) return `登录服务返回了意外结果：${unexpected[1]}`;
  if (message === "not signed in") return "尚未登录";
  return message;
}

/** Sends `model` (provider/id) one small request and keeps the result. */
export async function testModel(home: GookoHome, model: string, run = runWorker): Promise<ModelTest> {
  const ref = MODEL_REF.exec(model);
  if (!ref) throw clientError(`Invalid model format (use provider/model): ${model}`, `模型格式无效（应为 provider/model）：${model}`, "invalid_params");
  let result: ModelTest;
  try {
    const output = await run(home, ["test", ref[1]!, ref[2]!], 90_000);
    const error = output.t === "tested" ? output.error : output.t === "error" ? output.message : `unexpected answer: ${output.t}`;
    result =
      output.t === "tested" && output.ok
        ? { at: Date.now(), model, ok: true }
        : { at: Date.now(), model, ok: false, kind: classifyModelError(error ?? ""), error: (error ?? "").slice(0, 500) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result = { at: Date.now(), model, ok: false, kind: /timed? ?out|killed|SIGTERM/i.test(message) ? "network" : "other", error: message.slice(0, 500) };
  }
  mkdirSync(dirname(file(home)), { recursive: true, mode: 0o700 });
  writeFileSync(file(home), `${JSON.stringify(result)}\n`, { mode: 0o600 });
  return result;
}
