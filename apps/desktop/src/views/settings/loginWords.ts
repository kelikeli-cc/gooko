// The reader's words for what Pi says while signing in. Pi writes for a terminal, in English only; test/login-words.test.ts
// asks every question of the installed Pi, so an update that brings a new one shows up there and not in someone's app.
// A text not known here is shown as Pi wrote it. Framework-free so `node --test` reads it directly.

import type { ModelProvider } from "../../../../../src/model-auth/types.ts";
import type { PlainMessageKey } from "../../i18n.ts";

/** The plan a subscription sign-in uses, from Pi's name for it: "Anthropic (Claude Pro/Max)" → "Claude Pro/Max". */
export function planName(provider: Pick<ModelProvider, "oauth">): string | undefined {
  if (!provider.oauth?.subscription) return undefined;
  const plan = provider.oauth.name
    .match(/\(([^)]+)\)/)?.[1]
    ?.replace(/\s*subscription$/i, "")
    .trim();
  return plan || undefined;
}

/** Pi's name for a provider, without the English word in "Google AI Ultra plan". */
export const providerName = (provider: Pick<ModelProvider, "name">) => provider.name.replace(/\s+plan$/i, "");

/** What an account sign-in is with, for "Sign in with …": a brand, the same in every language. */
export function signInName(provider: Pick<ModelProvider, "name" | "oauth">): string {
  const brand = provider.oauth?.label
    ?.match(/^Sign in with (.+)$/i)?.[1]
    ?.replace(/\s+or\s+/g, " / ")
    .replace(/\(([^)]+)\)/, "$1");
  return brand ?? planName(provider) ?? providerName(provider);
}

type Words = readonly (readonly [RegExp, PlainMessageKey])[];

const QUESTIONS: Words = [
  [/^GitHub Enterprise/i, "modelAuth.copilotDomain"],
  [/api key$/i, "modelAuth.withKey"],
  [/token$/i, "modelAuth.token"],
  [/^Select .+ (authentication|login) method:$/i, "modelAuth.askWay"],
  [/^Enter AWS profile name$/, "modelAuth.askAwsProfile"],
  [/^Configure AWS credentials/, "modelAuth.askAwsReady"],
  [/^Enter Google Cloud project ID$/, "modelAuth.askGoogleProject"],
  [/^Enter Google Cloud location$/, "modelAuth.askGoogleLocation"],
  [/^Enter service account credentials file path$/, "modelAuth.askGoogleFile"],
  [/^Enter Cloudflare account ID$/, "modelAuth.askCloudflareAccount"],
  [/^Enter Cloudflare AI Gateway ID$/, "modelAuth.askCloudflareGateway"],
];

const WAYS: Readonly<Record<string, PlainMessageKey>> = {
  "api-key": "modelAuth.withKey",
  "bearer-token": "modelAuth.token",
  "aws-profile": "modelAuth.wayAwsProfile",
  "credential-chain": "modelAuth.wayAwsChain",
  adc: "modelAuth.wayGoogleAdc",
  "service-account": "modelAuth.wayGoogleFile",
};

const NOTICES: Words = [
  [/^Amazon Bedrock supports/, "modelAuth.noticeAws"],
  [/^Run `gcloud auth application-default login`/, "modelAuth.noticeGoogleAdc"],
  [/^Provide a service account credentials file/, "modelAuth.noticeGoogleFile"],
  [/Unpaid Services terms/, "modelAuth.noticeGoogleTerms"],
];

/** The two ways a sign-in page ends without one that are the person's own doing; the rest is technical. */
const ERRORS: Words = [
  [/(login|authorization) was denied/i, "modelAuth.errorDenied"],
  [/device (code|authorization) expired/i, "modelAuth.errorExpired"],
];

const find = (words: Words, text: string) => words.find(([known]) => known.test(text))?.[1];

export const questionWords = (message: string) => find(QUESTIONS, message);
/** What a question or a notice asks for has to be on the host: a command run there, a file, a profile. */
const ON_HOST = new Set<PlainMessageKey | undefined>([
  "modelAuth.askAwsProfile",
  "modelAuth.askAwsReady",
  "modelAuth.askGoogleFile",
  "modelAuth.noticeGoogleAdc",
  "modelAuth.noticeGoogleFile",
]);
export const doneOnHost = (message: string | undefined) => message !== undefined && ON_HOST.has(find(QUESTIONS, message) ?? find(NOTICES, message));

export const wayWords = (id: string): PlainMessageKey | undefined => (Object.hasOwn(WAYS, id) ? WAYS[id] : undefined);
export const noticeWords = (message: string) => find(NOTICES, message);
export const errorWords = (message: string) => find(ERRORS, message);
