// The app icon's number, told to each connected app: in its `welcome`, then with `badge` whenever it changes. An app shows
// what it is told. The count is the pushes' (`PushService.badgeOf`), less the conversation the app has on screen: a
// reply its person is reading would otherwise flash on the icon until the app says it was read.

import type { ClientPresenceState } from "./protocol.ts";

interface BadgeClient {
  readonly userId: string;
  readonly state: ClientPresenceState;
  readonly activeConversationId: string | null;
}

export interface AppBadges<Socket> {
  /** What this app's icon counts now, for its `welcome`: `changed` tells it again only once that is another number. */
  first(socket: Socket, client: BadgeClient): number;
  /** Something the count depends on may have changed (a burst is one look). */
  changed(): void;
  stop(): void;
}

export function appBadges<Socket extends object>(deps: {
  readonly live: ReadonlyMap<Socket, BadgeClient>;
  readonly count: (userId: string, onScreen?: string) => number;
  readonly send: (socket: Socket, badge: number) => void;
  readonly delayMs?: number;
}): AppBadges<Socket> {
  const told = new WeakMap<Socket, number>();
  const onScreen = (client: BadgeClient) => (client.state === "focused" ? (client.activeConversationId ?? undefined) : undefined);
  let timer: NodeJS.Timeout | undefined;
  const look = () => {
    timer = undefined;
    const counts = new Map<string, number>();
    for (const [socket, client] of deps.live) {
      const conversation = onScreen(client);
      const key = JSON.stringify([client.userId, conversation]);
      const badge = counts.get(key) ?? deps.count(client.userId, conversation);
      counts.set(key, badge);
      if (told.get(socket) === badge) continue;
      told.set(socket, badge);
      deps.send(socket, badge);
    }
  };
  return {
    first(socket, client) {
      const badge = deps.count(client.userId, onScreen(client));
      told.set(socket, badge);
      return badge;
    },
    changed() {
      timer ??= setTimeout(look, deps.delayMs ?? 100).unref();
    },
    stop() {
      clearTimeout(timer);
    },
  };
}
