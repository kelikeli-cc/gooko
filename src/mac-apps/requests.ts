// The owner's switches for the Mac's Reminders and Calendar (Settings), and macOS's question that goes with them.

import { makeParamHelpers, unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext, RequestCall } from "../gooko/requests.ts";
import type { MacAppsStatus } from "../protocol.ts";
import { loadSettings, parseAutomationControl, saveSettings } from "../settings.ts";
import type { MethodsIn } from "../shared/methods.ts";
import { MAC_APPS } from "./helper.ts";

export async function handleMacAppsRequest(ctx: GookoRequestContext, method: MethodsIn<"macApps">, { params }: RequestCall): Promise<MacAppsStatus> {
  switch (method) {
    case "get_mac_apps":
      return ctx.macApps.status();
    case "save_mac_apps": {
      const before = loadSettings(ctx.home).macApps;
      const macApps = {
        reminders: parseAutomationControl(params.reminders, before.reminders),
        calendar: parseAutomationControl(params.calendar, before.calendar),
      };
      const turnedOn = MAC_APPS.filter((app) => macApps[app].enabled && !before[app].enabled);
      // Asked before anything is saved: on a server that has no such apps this throws, and the switch stays off.
      for (const app of turnedOn) ctx.macApps.ask(app);
      saveSettings(ctx.home, { macApps });
      // A conversation has the tools its Pi started with: each starts again, the running ones after their turn.
      for (const conversation of ctx.host.list()) void ctx.host.recycle(conversation.id).catch(() => undefined);
      return ctx.macApps.status();
    }
    case "grant_mac_app": {
      const { need } = makeParamHelpers(params);
      const app = MAC_APPS.find((id) => id === need("app"));
      if (!app) throw new Error("app must be reminders or calendar");
      ctx.macApps.ask(app);
      return ctx.macApps.status();
    }
    default:
      return unknownRequest(method);
  }
}
