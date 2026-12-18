// What first-run setup and Settings' checklist share: the steps' names and order, and a way back into setup.
import type { SetupStep } from "../../../../../src/setup/types.ts";
import type { PlainMessageKey } from "../../i18n.ts";

export const STEP_TITLES: Record<SetupStep, PlainMessageKey> = {
  git: "setup.gitTitle",
  network: "setup.networkTitle",
  model: "setup.modelTitle",
  test: "setup.testTitle",
};
export const STEP_ORDER: readonly SetupStep[] = ["git", "network", "model", "test"];

const reopeners = new Set<() => void>();

/** Settings' "Continue setup": the gate asks the server again and shows the steps due. */
export function reopenSetup(): void {
  for (const reopen of reopeners) reopen();
}

export function onReopenSetup(reopen: () => void): () => void {
  reopeners.add(reopen);
  return () => void reopeners.delete(reopen);
}
