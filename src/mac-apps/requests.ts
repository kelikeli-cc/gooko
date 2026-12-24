// The owner's switches for the Mac's Reminders, Calendar and Shortcuts (Settings), macOS's question that goes with them,
// and the shortcuts that run without asking.

import { isAutomationAllowed, makeParamHelpers, unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext, RequestCall } from "../gooko/requests.ts";
import type { MacAppsStatus } from "../protocol.ts";
import { loadSettings, parseMacApps, saveSettings } from "../settings.ts";
import type { MethodsIn } from "../shared/methods.ts";
import type { ConversationRow } from "../store.ts";
import { MAC_APPS } from "./helper.ts";

export async function handleMacAppsRequest(ctx: GookoRequestContext, method: MethodsIn<"macApps">, { params, client }: RequestCall): Promise<MacAppsStatus> {
  switch (method) {
    case "get_mac_apps":
      return ctx.macApps.status();
    case "save_mac_apps": {
      const before = loadSettings(ctx.home).macApps;
      const macApps = parseMacApps(params, before);
      const turnedOn = MAC_APPS.filter((app) => macApps[app].enabled && !before[app].enabled);
      // Asked before anything is saved: on a server that has no such apps this throws, and the switch stays off.
      for (const app of turnedOn) ctx.macApps.ask(app);
      saveSettings(ctx.home, { macApps });
      // A conversation has the tools its Pi started with: those that gain or lose some start again, after their turn.
      const changed = (row: ConversationRow) =>
        MAC_APPS.some((app) => isAutomationAllowed(before[app], row.kind) !== isAutomationAllowed(macApps[app], row.kind));
      for (const row of ctx.store.listConversations()) {
        if (row.userId === client.userId && changed(row)) void ctx.host.recycle(row.id).catch(() => undefined);
      }
      return ctx.macApps.status();
    }
    case "grant_mac_app": {
      const { need } = makeParamHelpers(params);
      const app = MAC_APPS.find((id) => id === need("app"));
      if (!app) throw new Error(`app must be one of ${MAC_APPS.join(", ")}`);
      ctx.macApps.ask(app);
      return ctx.macApps.status();
    }
    case "distrust_shortcut": {
      const { need } = makeParamHelpers(params);
      const id = need("id");
      saveSettings(ctx.home, { trustedShortcuts: loadSettings(ctx.home).trustedShortcuts.filter((shortcut) => shortcut.id !== id) });
      return ctx.macApps.status();
    }
    default:
      return unknownRequest(method);
  }
}
