// The icons of the Mac apps in Settings, read from the apps on this Mac: always the ones its macOS shows, and none of
// Apple's artwork is shipped with Gooko.
import type { nativeImage } from "electron";
import type { MacAppId } from "../../../src/protocol.ts";

/** As data URLs; without the apps that have none here (the window then draws its own). */
export type MacAppIcons = Partial<Record<MacAppId, string>>;

/** Part of macOS, on its sealed volume: always here. */
const PATHS: Readonly<Record<MacAppId, string>> = {
  reminders: "/System/Applications/Reminders.app",
  calendar: "/System/Applications/Calendar.app",
  shortcuts: "/System/Applications/Shortcuts.app",
};

/** In points, as the window draws them. */
const SIZE = { width: 34, height: 34 };

/**
 * Through Quick Look, not `app.getFileIcon`: on macOS 27 that one answers with the same blank placeholder for every
 * app, which is an image like any other and so never falls back to the window's own.
 */
export async function macAppIcons(images: Pick<typeof nativeImage, "createThumbnailFromPath">): Promise<MacAppIcons> {
  const icons = await Promise.all(
    Object.entries(PATHS).map(async ([id, file]) => {
      const icon = await images.createThumbnailFromPath(file, SIZE).catch(() => undefined);
      // With the pixels of a Retina screen.
      return icon && !icon.isEmpty() ? [[id, icon.toDataURL({ scaleFactor: 2 })]] : [];
    }),
  );
  return Object.fromEntries(icons.flat());
}
