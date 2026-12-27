// The owner's switches for the Mac's Reminders, Calendar and Shortcuts (Settings), macOS's question that goes with them,
// and the shortcuts that run without asking.

import { invalidParams } from "../client-errors.ts";
import type { Answers, RequestCall } from "../gooko/answers.ts";
import { isAutomationAllowed } from "../gooko/helpers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import { loadSettings, parseMacApps, saveSettings } from "../settings.ts";
import type { ConversationRow } from "../store.ts";
import { MAC_APPS } from "./helper.ts";

export function macAppsAnswers(ctx: GookoRequestContext, { client }: RequestCall): Answers<"macApps"> {
  return {
    "macApps.get": () => ctx.macApps.status(),
    "macApps.update": ({ params }) => {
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
    },
    "macApps.grant": ({ need }) => {
      const app = MAC_APPS.find((id) => id === need("app"));
      if (!app) throw invalidParams(`app must be one of ${MAC_APPS.join(", ")}`);
      ctx.macApps.ask(app);
      return ctx.macApps.status();
    },
    "macApps.shortcuts.distrust": ({ need }) => {
      const id = need("id");
      saveSettings(ctx.home, { trustedShortcuts: loadSettings(ctx.home).trustedShortcuts.filter((shortcut) => shortcut.id !== id) });
      return ctx.macApps.status();
    },
  };
}
