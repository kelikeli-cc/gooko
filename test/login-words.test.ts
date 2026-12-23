// Every sign-in the installed Pi offers, asked for real (no network): what it says has words in the reader's language.
// Pi writes in English only, so a new provider or question would otherwise show up in English in a Chinese app.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { doneOnHost, noticeWords, providerName, questionWords, signInName, wayWords } from "../apps/desktop/src/views/settings/loginWords.ts";
import { scratch } from "./helpers.ts";

const ENGLISH = /\b(sign|log ?in|with|or|plan|subscription)\b/i;

test("every question and way in of Pi's sign-ins has words of our own", async (t) => {
  const before = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = scratch("login-words");
  t.after(() => {
    if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = before;
  });
  const runtime = await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false });
  const unknown: string[] = [];
  let asked = 0;

  for (const provider of runtime.getProviders()) {
    const { oauth, apiKey } = provider.auth;
    if (oauth) {
      const account = { name: oauth.name, label: oauth.loginLabel, subscription: oauth.isSubscription === true };
      const name = signInName({ name: provider.name, oauth: account });
      if (ENGLISH.test(name) || !providerName(provider)) unknown.push(`${provider.id}: ${name}`);
    }
    const login = apiKey?.login;
    if (!login) continue;
    // Down every branch of its choices: a run stops at a choice not made yet, and its options are the next runs.
    const paths: string[][] = [[]];
    for (let path = paths.shift(); path; path = paths.shift()) {
      const chosen = [...path];
      const stop = new Error("a choice to make");
      const run = login({
        signal: new AbortController().signal,
        notify: (event) => {
          if (event.type === "info" && !noticeWords(event.message)) unknown.push(`${provider.id}: ${event.message}`);
        },
        prompt: async (question) => {
          asked += 1;
          if (!questionWords(question.message)) unknown.push(`${provider.id}: ${question.message}`);
          if (question.type !== "select") return "x";
          const choice = chosen.shift();
          if (choice !== undefined) return choice;
          for (const option of question.options) {
            if (!wayWords(option.id)) unknown.push(`${provider.id}: ${option.label}`);
            paths.push([...path, option.id]);
          }
          throw stop;
        },
      });
      await run.catch((error: unknown) => {
        if (error !== stop) throw error;
      });
    }
  }
  assert.ok(asked > 30, `asked ${asked} questions`);
  assert.deepEqual(unknown, []);
});

test("a sign-in button names the account, not Pi's English sentence", () => {
  const named = (name: string, oauth: string, label?: string) => signInName({ name, oauth: { name: oauth, label, subscription: true } });
  assert.equal(named("Kimi For Coding", "Kimi Code (subscription)", "Sign in with Kimi Code"), "Kimi Code");
  assert.equal(named("xAI", "xAI (Grok/X subscription)", "Sign in with SuperGrok or X Premium"), "SuperGrok / X Premium");
  assert.equal(named("Google AI Ultra plan", "Google AI Ultra plan", "Sign in with Google (AI Ultra)"), "Google AI Ultra");
  assert.equal(named("Anthropic", "Anthropic (Claude Pro/Max)"), "Claude Pro/Max");
  assert.equal(named("GitHub Copilot", "GitHub Copilot"), "GitHub Copilot");
});

test("from another computer, what has to be run or kept on Gooko's computer is told from what is typed here", () => {
  for (const there of ["Enter service account credentials file path", "Run `gcloud auth application-default login` first", "Enter AWS profile name"])
    assert.equal(doneOnHost(there), true, there);
  for (const here of ["Enter Cloudflare account ID", "Enter Google Cloud project ID", undefined]) assert.equal(doneOnHost(here), false, here);
});
