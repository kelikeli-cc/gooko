// The icons of the Mac apps in Settings, read from the apps on this Mac: always the ones its macOS shows, and none of
// Apple's artwork is shipped with Gooko.
import type { App } from "electron";
import type { MacAppId } from "../../../src/protocol.ts";

/** As data URLs; without the apps that have none here (the window then draws its own). */
export type MacAppIcons = Partial<Record<MacAppId, string>>;

/** Part of macOS, on its sealed volume: always here. */
const PATHS: Readonly<Record<MacAppId, string>> = {
  reminders: "/System/Applications/Reminders.app",
  calendar: "/System/Applications/Calendar.app",
  shortcuts: "/System/Applications/Shortcuts.app",
};

/** 32 pt, the one size macOS gives through Electron, with the pixels of a Retina screen. */
export async function macAppIcons(app: Pick<App, "getFileIcon">): Promise<MacAppIcons> {
  const icons = await Promise.all(
    Object.entries(PATHS).map(async ([id, file]) => {
      const icon = await app.getFileIcon(file, { size: "normal" }).catch(() => undefined);
      return icon && !icon.isEmpty() ? [[id, icon.toDataURL({ scaleFactor: 2 })]] : [];
    }),
  );
  return Object.fromEntries(icons.flat());
}
