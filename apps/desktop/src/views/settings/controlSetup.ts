// What is still to be done on the host before the browser and the computer can be used. Framework-free so
// `node --test` reads it directly.
import type { AutomationStatusResponse } from "../../../../../src/protocol.ts";

export type ControlStepId = "driver" | "permissions" | "chrome";
export interface ControlStep {
  readonly id: ControlStepId;
  readonly done: boolean;
}

/** Only what the switched-on parts want; nothing once all of it is there. */
export function controlSteps({ browser, computer }: Pick<AutomationStatusResponse, "browser" | "computer">): readonly ControlStep[] {
  if (!browser.settings.enabled && !computer.settings.enabled) return [];
  const steps: ControlStep[] = [
    { id: "driver", done: computer.installed },
    ...(computer.settings.enabled
      ? [{ id: "permissions" as const, done: computer.installed && computer.accessibility === true && computer.screenRecording === true }]
      : []),
    // An older server does not say whether Chrome is there.
    ...(browser.settings.enabled && browser.chrome !== undefined ? [{ id: "chrome" as const, done: browser.chrome }] : []),
  ];
  return steps.some((step) => !step.done) ? steps : [];
}
