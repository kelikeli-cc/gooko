// Handoff: the conversation on screen is offered to the person's iPhone, and one open there opens here. macOS and iOS
// match the two apps by their team and the activity's type (identity.json, the Info.plist of both); only the
// conversation's id goes over, never its title or what is in it.
import type { App } from "electron";
import { isConversationId } from "../../../src/shared/conversation-ids.ts";
import identity from "./identity.json" with { type: "json" };

export interface HandoffDeps {
  /** macOS only: elsewhere Electron's `app` has no user activities. */
  app: Partial<Pick<App, "setUserActivity" | "invalidateCurrentActivity">> & { on(event: "continue-activity", listener: ContinueListener): unknown };
  paired: () => boolean;
  /** The conversation on screen. */
  viewing: () => string | undefined;
  open: (conversationId: string) => void;
}

type ContinueListener = (event: { preventDefault(): void }, type: string, userInfo: unknown) => void;

function conversationOf(userInfo: unknown): string | undefined {
  const id = typeof userInfo === "object" && userInfo !== null && "conversationId" in userInfo ? userInfo.conversationId : undefined;
  return typeof id === "string" && isConversationId(id) ? id : undefined;
}

/** Made before the app is ready: the activity that starts it comes right after. */
export function createHandoff({ app, paired, viewing, open }: HandoffDeps) {
  let offered: string | undefined;
  let asked: string | undefined;
  /** Opens what was asked for, once there is a server: connecting to one starts over what the window is to show. */
  const openAsked = (): void => {
    if (!asked || !paired()) return;
    const id = asked;
    asked = undefined;
    open(id);
  };
  app.on("continue-activity", (event, type, userInfo) => {
    const id = type === identity.handoffActivity ? conversationOf(userInfo) : undefined;
    if (!id) return;
    event.preventDefault();
    asked = id;
    openAsked();
  });
  return {
    openAsked,
    /** Offers what is on screen now. */
    sync(): void {
      const id = viewing();
      if (id === offered) return;
      offered = id;
      if (id) app.setUserActivity?.(identity.handoffActivity, { conversationId: id });
      else app.invalidateCurrentActivity?.();
    },
  };
}
