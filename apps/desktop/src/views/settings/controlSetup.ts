// What is still to be done on the host before the browser and the computer can be used. Framework-free so
// `node --test` reads it directly.
import type { AutomationStatusResponse } from "../../../../../src/protocol.ts";

export type ControlStepId = "driver" | "permissions" | "chrome";
export interface ControlStep {
  readonly id: ControlStepId;
  readonly done: boolean;
}

/** Only what the switched-on parts want; nothing once all of it is there. */
export function controlSteps({
  host,
  browser,
  computer,
}: Pick<AutomationStatusResponse, "browser" | "computer"> & { host: { platform: string } }): readonly ControlStep[] {
  // The driver's installer and the permissions are macOS's.
  if (host.platform !== "darwin" || (!browser.settings.enabled && !computer.settings.enabled)) return [];
  const { accessibility, screenRecording, error } = computer;
  // It would not start: that is what the page says, not that a permission is missing nobody could read.
  const unread = error !== undefined && accessibility !== false && screenRecording !== false;
  // An older server does not say whether Chrome is there; with the driver in place, Chrome is what an unusable browser lacks.
  const chrome = browser.chrome ?? (computer.installed ? browser.available : undefined);
  const steps: ControlStep[] = [
    { id: "driver", done: computer.installed },
    ...(computer.settings.enabled && !unread
      ? [{ id: "permissions" as const, done: computer.installed && accessibility === true && screenRecording === true }]
      : []),
    ...(browser.settings.enabled && chrome !== undefined ? [{ id: "chrome" as const, done: chrome }] : []),
  ];
  return steps.some((step) => !step.done) ? steps : [];
}
