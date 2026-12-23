// The setup status (plan §6.4): what this install has and lacks, read by the app's first-run setup, Settings'
// checklist and `doctor`. Which first-run steps are due follows from it, never from what a client remembers: leaving
// halfway resumes there, and an install that already works (it answered before) sees none.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readUserContext } from "../assistant.ts";
import { type ClientLanguage, clientError } from "../client-errors.ts";
import { gitAvailable } from "../git-available.ts";
import { type GookoHome, proxyFor, withoutPassword } from "../home.ts";
import { failingSignIns } from "../model-auth/live.ts";
import { localizeModelTest, readModelTest } from "../model-auth/test.ts";
import type { WorkerProvider } from "../model-auth/types.ts";
import { PI_RPC_ENTRY } from "../pi/rpc.ts";
import { loadProjects } from "../projects/config.ts";
import { PROTOCOL_VERSION } from "../protocol.ts";
import { currentRelease } from "../release.ts";
import { settingsFor } from "../settings.ts";
import type { Store } from "../store.ts";
import { proxyHint } from "./proxy-hint.ts";
import type { FirstModelView, NetworkReason, SetupStatus, SetupStep } from "./types.ts";

const SKIPPED_KEY = "setup.skipped";
const SKIPPABLE = new Set<SetupStep>(["git", "model"]);

let piVersion: string | undefined;
function readPiVersion(): string {
  if (piVersion === undefined) {
    try {
      piVersion = (JSON.parse(readFileSync(join(PI_RPC_ENTRY, "..", "..", "..", "package.json"), "utf8")) as { version: string }).version;
    } catch {
      piVersion = "unknown";
    }
  }
  return piVersion;
}

export function skippedSteps(store: Store): SetupStep[] {
  try {
    const raw = JSON.parse(store.kvGet(SKIPPED_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((step): step is SetupStep => SKIPPABLE.has(step as SetupStep)) : [];
  } catch {
    return [];
  }
}

/** Leaves a step for later (it stays in Settings' checklist) or, `false`, puts it back in the first-run setup. */
export function skipStep(store: Store, step: string, skip = true): void {
  if (!SKIPPABLE.has(step as SetupStep)) throw clientError(`This step can’t be skipped: ${step}`, `这一步无法跳过：${step}`);
  const next = new Set(skippedSteps(store));
  if (skip) next.add(step as SetupStep);
  else next.delete(step as SetupStep);
  store.kvSet(SKIPPED_KEY, JSON.stringify([...next]));
}

export interface SetupStatusInput {
  readonly home: GookoHome;
  readonly store: Store;
  /** The model sign-in worker's provider list (src/model-auth/manager.ts `providers`). */
  readonly providers: () => Promise<readonly WorkerProvider[]>;
  readonly firstModel?: (language?: ClientLanguage) => Promise<FirstModelView>;
  readonly language?: ClientLanguage | undefined;
}

export async function setupStatus({ home, store, providers, firstModel, language }: SetupStatusInput): Promise<SetupStatus> {
  const release = currentRelease();
  // Before what it changes is read: a test it has just ended is then in `lastTest`.
  const first = await firstModel?.(language);
  const owner = store.accounts.owner();
  const settings = settingsFor(home, owner.id);
  // Unknown (the worker failed) is not "none": a working install must not be sent to sign in because of it.
  const listed = await providers().then(
    (list) => list,
    () => undefined,
  );
  const configured = (listed ?? []).filter((p) => p.configured).map((p) => p.id);
  const main = settings.mainModel ?? settings.assistantModel ?? settings.model;
  const mainProvider = main.split("/")[0] ?? "";
  const lastTest = readModelTest(home);
  const answeredBefore = store.answeredBefore();
  const network = proxyFor(home);
  const git = gitAvailable();
  const skipped = skippedSteps(store);
  // Working once is proof enough: a machine that already answered sees no step but git (losing every sign-in later
  // shows above the composer instead).
  const testedOk = lastTest?.ok === true && lastTest.model === main;
  // The proxy is asked about only with a reason: most networks connect directly, and Settings has it for the rest.
  const settled = network.source !== "unset" || answeredBefore || testedOk;
  const failedOnNetwork = lastTest?.ok === false && lastTest.kind === "network";
  const networkReason: NetworkReason | undefined = settled ? undefined : failedOnNetwork ? "test" : await proxyHint();
  const due: Record<SetupStep, boolean> = {
    git: !git,
    network: networkReason !== undefined,
    model: listed !== undefined && configured.length === 0 && !answeredBefore,
    test: configured.length > 0 && !answeredBefore && !testedOk,
  };
  const steps = (["git", "network", "model", "test"] as const).filter((step) => due[step] && !skipped.includes(step));
  return {
    server: { release: release.id, version: release.version, mode: release.mode, node: process.version, pi: readPiVersion(), protocol: PROTOCOL_VERSION },
    git,
    network: {
      ...(network.url ? { proxy: withoutPassword(network.url) } : {}),
      source: network.source,
      ...(network.url && settings.httpProxyScope === "all" ? { everything: true as const } : {}),
      ...(networkReason ? { reason: networkReason } : {}),
    },
    models: {
      providers: configured,
      ...(listed ? {} : { unknown: true }),
      failing: failingSignIns(home),
      main,
      mainReachable: configured.includes(mainProvider),
    },
    ...(lastTest ? { lastTest: localizeModelTest(lastTest, language) } : {}),
    ...(first ? { firstModel: first } : {}),
    answeredBefore,
    profileEmpty: !readUserContext(home, owner.id).trim(),
    projects: loadProjects(home).length,
    devices: store.listDevices().length,
    steps,
    skipped: skipped.filter((step) => due[step]),
  };
}
