// What is still to be done on the host before the browser and the computer can be used. Framework-free so
// `node --test` reads it directly.
import type { AutomationStatusResponse } from "../../../../../src/protocol.ts";

export type ControlStepId = "driver" | "permissions" | "browser";
export interface ControlStep {
  readonly id: ControlStepId;
  readonly done: boolean;
}

/** Not a Mac and without the driver: it is installed on the machine itself, not from Settings. */
export const driverElsewhere = ({ host, computer }: Pick<AutomationStatusResponse, "computer"> & { host: { platform: string } }): boolean =>
  host.platform !== "darwin" && !computer.installed;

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
  // An older server does not say whether a browser is there; with the driver in place, that is what an unusable one lacks.
  const found = browser.chrome ?? (computer.installed ? browser.available : undefined);
  const steps: ControlStep[] = [
    { id: "driver", done: computer.installed },
    // Nearly everyone has one: the step is there only for who has not.
    ...(browser.settings.enabled && found === false ? [{ id: "browser" as const, done: false }] : []),
    ...(computer.settings.enabled && !unread
      ? [{ id: "permissions" as const, done: computer.installed && accessibility === true && screenRecording === true }]
      : []),
  ];
  return steps.some((step) => !step.done) ? steps : [];
}
