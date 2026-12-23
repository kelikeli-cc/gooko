// The client API: one WebSocket endpoint over TLS (self-signed, pinned by fingerprint), JSON messages
// (src/protocol.ts). A connection either pairs (one-time code → device token) or says hello with a device token; every
// connection authenticates, loopback included. Revoked devices are refused at their next message and dropped within a
// few seconds. A bad message or socket error only ever closes that one connection.

import type { IncomingMessage, ServerResponse } from "node:http";
import { type WebSocket, WebSocketServer } from "ws";
import { authorize, ownsConversation, scopeResult } from "./access.ts";
import { readUserContext } from "./assistant.ts";
import { type ClientLanguage, clientError, clientLanguage, errorText, pick } from "./client-errors.ts";
import { REFUSALS } from "./command-refusals.ts";
import type { ConversationHost } from "./conversations.ts";
import { handleFilesHttpRequest } from "./files/http.ts";
import { MAX_MESSAGE_FILES, MAX_UPLOAD_BYTES } from "./files/types.ts";
import { renewOtherGookos } from "./gooko/dialog-access.ts";
import { gookoIdentityRequest } from "./gooko/identity.ts";
import type { Gooko } from "./gooko.ts";
import { hostDisplayName } from "./hostname.ts";
import { handleMembers, INVITE_TTL_MS, type PairingInvite } from "./members.ts";
import { buildPairingLink, checkLocalPair, isLocalConnection, isLoopbackBind, pairingUrls, reachableLanAddresses } from "./pairing.ts";
import { mainOf } from "./people.ts";
import type {
  ClientContext,
  ClientMessage,
  ClientPresenceState,
  DesktopNotification,
  DevicePlatform,
  DraftRecord,
  HistoryAroundResponse,
  HostInfo,
  OnlineDeviceInfo,
  ServerMessage,
  SubscribeSpec,
  UserRole,
} from "./protocol.ts";
import { clientReadsConversations, PROTOCOL_VERSION } from "./protocol.ts";
import type { ClientPresenceSnapshot } from "./push/service.ts";
import { applyClientStateParams, resolveInitialPresence, snapshotPresenceForUser } from "./push/triggers.ts";
import { noteClientLanguage } from "./reply-language.ts";
import { type AppBadges, appBadges } from "./server-badges.ts";
import { type Listeners, startListeners } from "./server-listen.ts";
import { isString, parseFileInputs, parseMessage } from "./server-parse.ts";
import { type ListenAddress, onlyOnItsMachine } from "./settings.ts";
import { parseQuote } from "./shared/message-quote.ts";
import type { MethodsIn, RequestMethod } from "./shared/methods.ts";
import type { Store } from "./store.ts";
import { taskBoardOf, tasksPayload } from "./tasks/requests.ts";
import { notePersonTimeZone } from "./time-zone.ts";
import type { TlsIdentity } from "./tls.ts";
import type { UpdateService } from "./update/service.ts";

export { parseMessage };

export interface ServerOptions {
  readonly host: ConversationHost;
  /** Sessions in projects (absent in protocol tests: only the host's conversations). */
  readonly gooko?: Gooko;
  readonly store: Store;
  /** Gooko's home folder: conversation folders inside it belong to their conversation's person. */
  readonly homeRoot?: string;
  /** A member's own Gooko, made the first time they connect (src/gooko/person.ts). */
  readonly ensurePerson?: (userId: string) => void;
  readonly tls: TlsIdentity;
  readonly port: number;
  /** The address it listens on first. */
  readonly bind: string;
  /**
   * Where it is to listen now, for `applyListen` and before a pairing link (absent: it stays on `bind`). `wanted`:
   * `GOOKO_BIND`, else the owner's settings; `openForPairing` lets a server they keep on loopback onto the network
   * where it may open by itself; `setOnNetwork` saves `listenOnNetwork`.
   */
  readonly listen?: {
    readonly wanted: () => ListenAddress;
    readonly openForPairing: () => ListenAddress & { readonly turnedOn: boolean };
    readonly setOnNetwork: (on: boolean) => void;
  };
  /**
   * Current run's random secret written to 0600 local.json, for loopback `pair_local` and for the `hello` of the host's
   * own app (getter allows clearing on drain).
   */
  readonly localSecret?: string | (() => string | undefined);
  /** Extra remote `wss://` addresses from settings, merged into generated pairing links. */
  readonly publicUrls?: () => readonly string[];
  /**
   * The proxy this host's traffic takes, for the desktop app on this same Mac: its update downloads from the public
   * release feed take it too. None (direct, or one that needs a password): the app takes the system's.
   */
  readonly hostProxy?: () => string | undefined;
  /** Self-update as the owner's devices see it: state, check, and the confirmation that starts a run. */
  readonly updates?: UpdateService;
  /** The updater's loopback control endpoint (src/update/control.ts): answers `POST /local/update` operations. */
  readonly updateControl?: (op: string, body: Record<string, unknown>) => unknown;
}

export interface RunningServer {
  close(): Promise<void>;
  /** The address it listens on now. */
  listenAddress(): string;
  /**
   * Moves the listener to `listen.wanted()` when that changed, without dropping a connection: the new address is
   * listened on before the old one stops accepting (or right after, where the OS allows only one socket on the port).
   * If the new address fails, the old one is kept and the error rejects. Calls run one after another.
   */
  applyListen(): Promise<string>;
  onlineDevices(): OnlineDeviceInfo[];
  devicesForUser(userId: string): ClientPresenceSnapshot[];
  /** Shows a notification on a connected desktop app (src/push/routing.ts decides which). */
  notifyDesktop(deviceId: string, notification: DesktopNotification): void;
  disconnectDevice(deviceId: string): void;
  renameDevice(deviceId: string, name: string): void;
}

const REVOCATION_POLL_MS = 15_000;
/** Every connection is pinged this often; one that missed the last pong is dropped (a half-open socket after sleep). */
const HEARTBEAT_MS = 25_000;
/** Pairing attempts per remote address per window, whatever the codes. */
const PAIR_ATTEMPTS = 10;
const PAIR_WINDOW_MS = 10 * 60_000;
/** A client this far behind is dropped; it reconnects and takes a fresh snapshot. */
const MAX_BUFFERED_BYTES = 32 * 2 ** 20;

/** Whether a message can go to `socket` now; one too far behind is closed instead of silently missing it. */
function writable(socket: WebSocket): boolean {
  if (socket.readyState !== socket.OPEN) return false;
  if (socket.bufferedAmount <= MAX_BUFFERED_BYTES) return true;
  socket.close(1013, "client too slow");
  return false;
}

/** The items of one person. */
const ofUser = <T extends { readonly userId: string }>(items: readonly T[], userId: string): T[] => items.filter((item) => item.userId === userId);

interface MutableClientContext {
  readonly deviceId: string;
  language?: ClientLanguage;
  /** The protocol the app said in its `hello` (none: an app from before the handshake, or an iOS app before 0.2.1). */
  readonly protocol?: number;
  readonly userId: string;
  readonly role: UserRole;
  deviceName: string;
  readonly isLocal: boolean;
  readonly platform: DevicePlatform;
  readonly remoteAddress: string;
  readonly connectedAt: number;
  lastActiveAt: number;
  /** OS-level presence state (`focused` | `present` | `away`), updated via `hello` & `set_client_state`. */
  state: ClientPresenceState;
  /** Conversation currently open on screen when `state === "focused"`; `null` otherwise. */
  activeConversationId: string | null;
  /** Whether this client can display local OS notification popups. */
  canNotify: boolean;
}

export function startServer(options: ServerOptions): Promise<RunningServer> {
  // No server of its own: each listener (src/settings.ts `listenAddress`, switched live by `applyListen`) hands its
  // upgrades over, so the sockets of a listener that stopped accepting stay with this one.
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 2 ** 20,
    // Household server (2-6 devices, <200 KiB total): leave serverNoContextTakeover unset (undefined) so ws enables
    // context takeover whenever the client allows it AND honors `server_no_context_takeover` instead of returning 400.
    // Media frames bypass zlib via `{ compress: false }` so high-entropy bytes never pollute the sliding dictionary.
    perMessageDeflate: {
      clientNoContextTakeover: true,
      concurrencyLimit: 10,
      zlibDeflateOptions: { level: 3 },
    },
  });
  const live = new Map<WebSocket, MutableClientContext>();
  let listeners: Listeners | undefined;
  /** The address listened on now (src/server-listen.ts). */
  const listeningAddress = () => listeners?.address() ?? options.bind;
  const pairAttempts = new Map<string, { count: number; since: number }>();

  /** Sends each socket the message built for its person (docs/multi-user.md §4.3: lists never cross people). */
  const broadcastPerUser = (build: (userId: string) => ServerMessage) => {
    const payloads = new Map<string, string>();
    for (const [socket, ctx] of live.entries()) {
      if (!writable(socket)) continue;
      let payload = payloads.get(ctx.userId);
      if (payload === undefined) {
        payload = JSON.stringify(build(ctx.userId));
        payloads.set(ctx.userId, payload);
      }
      socket.send(payload);
    }
  };
  const gooko = options.gooko;
  const badges: AppBadges<WebSocket> | undefined =
    gooko &&
    appBadges({
      live,
      count: (userId, onScreen) => gooko.push.badgeOf(userId, onScreen, gooko.tasks.blockedSeen(userId)),
      send: (socket, badge) => writable(socket) && socket.send(JSON.stringify({ t: "badge", badge } satisfies ServerMessage)),
    });
  const offHubList = options.host.watchList((conversations) => {
    broadcastPerUser((userId) => ({ t: "conversations", conversations: ofUser(conversations, userId) }));
    badges?.changed();
  });
  const offHubProjects = options.gooko?.watchProjects((projects) => broadcastPerUser((userId) => ({ t: "projects", projects: ofUser(projects, userId) })));
  const offHubAssistants = options.gooko?.watchAssistants((assistants) =>
    broadcastPerUser((userId) => ({ t: "assistants", assistants: ofUser(assistants, userId) })),
  );
  const offHubTasks = options.gooko?.tasks.watch((userId, tasks, suggestions) => {
    const payload = tasksPayload(tasks, suggestions);
    for (const [socket, ctx] of live.entries()) if (ctx.userId === userId && writable(socket)) socket.send(payload);
    badges?.changed();
  });
  const conversationHubs = new Map<string, { sockets: Set<WebSocket>; off: () => void }>();
  const attachConversation = (conversation: string, socket: WebSocket) => {
    let hub = conversationHubs.get(conversation);
    if (!hub) {
      const sockets = new Set<WebSocket>();
      const off = options.host.watchConversation(conversation, (msg) => {
        if (sockets.size === 0) return;
        const payload = JSON.stringify(msg);
        for (const s of sockets) {
          if (writable(s)) s.send(payload);
        }
      });
      hub = { sockets, off };
      conversationHubs.set(conversation, hub);
    }
    hub.sockets.add(socket);
    return () => {
      const current = conversationHubs.get(conversation);
      if (!current) return;
      current.sockets.delete(socket);
      if (current.sockets.size === 0) {
        conversationHubs.delete(conversation);
        current.off();
      }
    };
  };
  const cleanupHubs = () => {
    offHubList();
    offHubProjects?.();
    offHubAssistants?.();
    offHubTasks?.();
    badges?.stop();
    for (const hub of conversationHubs.values()) hub.off();
    conversationHubs.clear();
  };

  /** Devices online now: everyone's (Gooko's own view), or one person's (what that person's devices are shown). */
  const snapshotOnlineDevices = (userId?: string): OnlineDeviceInfo[] => {
    const byId = new Map<string, OnlineDeviceInfo>();
    for (const ctx of live.values()) {
      if (userId && ctx.userId !== userId) continue;
      const existing = byId.get(ctx.deviceId);
      // Prefer fresher activity across overlapping sockets so a dying LAN socket never masks a fresh remote state.
      if (!existing || ctx.lastActiveAt > existing.lastActiveAt || (ctx.lastActiveAt === existing.lastActiveAt && ctx.isLocal && !existing.isLocal)) {
        byId.set(ctx.deviceId, {
          deviceId: ctx.deviceId,
          deviceName: ctx.deviceName,
          isLocal: ctx.isLocal,
          platform: ctx.platform,
          state: ctx.state,
          connectedAt: ctx.connectedAt,
          lastActiveAt: ctx.lastActiveAt,
        });
      }
    }
    return [...byId.values()].sort((a, b) => Number(b.isLocal) - Number(a.isLocal) || b.lastActiveAt - a.lastActiveAt);
  };

  const broadcastPresence = (exclude?: WebSocket) => {
    const payloads = new Map<string, string>();
    for (const [socket, ctx] of live.entries()) {
      if (socket === exclude || !writable(socket)) continue;
      let payload = payloads.get(ctx.userId);
      if (payload === undefined) {
        payload = JSON.stringify({ t: "presence", onlineDevices: snapshotOnlineDevices(ctx.userId) } satisfies ServerMessage);
        payloads.set(ctx.userId, payload);
      }
      socket.send(payload);
    }
  };

  const broadcastDraft = (conversation: string, { text, updatedAt, files, quote }: DraftRecord, exclude?: WebSocket, sourceDeviceId?: string) => {
    const payload = JSON.stringify({
      t: "draft",
      conversation,
      text,
      updatedAt,
      ...(files?.length ? { files } : {}),
      ...(quote ? { quote } : {}),
      ...(sourceDeviceId ? { sourceDeviceId } : {}),
    } satisfies ServerMessage);
    const owner = options.store.conversation(conversation)?.userId;
    for (const [socket, ctx] of live.entries()) {
      if (ctx.userId !== owner) continue;
      if (socket !== exclude && writable(socket)) socket.send(payload);
    }
  };
  const offDraftCleared = options.store.onDraftCleared((conversation, updatedAt) => broadcastDraft(conversation, { text: "", updatedAt }));

  /** Who is where changed for these people: push routing looks again (a held phone push may go now). */
  const presenceChanged = (userIds: Iterable<string>) => {
    for (const userId of new Set(userIds)) {
      // Reads kept for a device nobody was at go first: a read cancels the phone push the routing would release.
      options.gooko?.reads.presenceChanged(userId);
      options.gooko?.push.onPresenceChanged(userId);
    }
  };

  const disconnectDevice = (targetDeviceId: string) => {
    const users: string[] = [];
    for (const [socket, ctx] of [...live.entries()]) {
      if (ctx.deviceId !== targetDeviceId) continue;
      live.delete(socket);
      users.push(ctx.userId);
      socket.close(4403, "device revoked");
    }
    if (users.length === 0) return;
    broadcastPresence();
    presenceChanged(users);
  };

  /**
   * Before a link for a device that is not this Mac (the host's own app pairs with `pair_local`): an owner's request
   * lets a server kept on loopback by the setting listen on the network, and a server that still only this Mac can
   * reach, with no remote access URL either, refuses with why.
   */
  const readyForPairing = async (role: UserRole) => {
    // Without a say in where it listens (a test's server), the link carries what it listens on, nothing more.
    if (!options.listen) return;
    const opened = role === "owner" ? options.listen.openForPairing() : undefined;
    if (opened) {
      try {
        await applyListen();
      } catch (error) {
        if (opened.turnedOn) options.listen.setOnNetwork(false);
        const why = error instanceof Error ? error.message : String(error);
        throw clientError(`Couldn’t start listening on the network, so the new device couldn’t connect: ${why}`, `无法开始在网络上监听，新设备连不上：${why}`);
      }
    }
    if (
      !isLoopbackBind(listeningAddress()) ||
      pairingUrls(options.port, options.publicUrls?.() ?? [], process.env, undefined, undefined, listeningAddress()).length > 0
    )
      return;
    if (options.listen.wanted().source === "env")
      throw clientError(
        `The server only listens on its own computer: GOOKO_BIND=${listeningAddress()} is set in its environment (usually ~/.gooko/server/gooko.env), so no other device can reach it. Remove GOOKO_BIND and restart the server, or add a remote access URL that reaches it.`,
        `服务端只在运行 Gooko 的电脑上监听：它的环境变量里设置了 GOOKO_BIND=${listeningAddress()}（通常在 ~/.gooko/server/gooko.env），其他设备连不上。删掉 GOOKO_BIND 后重启服务端，或添加一个能连到它的远程访问地址。`,
      );
    if (role === "owner") throw onlyOnItsMachine();
    throw clientError(
      "Only the computer running Gooko can connect right now. Ask the admin to let other devices connect (Settings → Computer & devices).",
      "现在只有运行 Gooko 的电脑能连接。请让管理员允许其他设备连接（「设置 → 电脑与设备」）。",
    );
  };
  /** A one-time pairing link for a device of `userId` (the owner's own, or an invited member's): the addresses listened on. */
  const pairingInvite = (userId: string): PairingInvite => {
    const code = options.store.createPairingCode(userId, INVITE_TTL_MS);
    const urls = pairingUrls(options.port, options.publicUrls?.() ?? [], process.env, undefined, undefined, listeningAddress());
    const link = buildPairingLink({ v: 1, urls, fp: options.tls.fingerprint, code });
    return { link, code, urls, fingerprint: options.tls.fingerprint, expiresAt: Date.now() + INVITE_TTL_MS };
  };
  /** Drops every live socket of a person who was just disabled. */
  const disconnectUser = (userId: string) => {
    for (const [socket, ctx] of [...live.entries()]) if (ctx.userId === userId) socket.close(4403, "disabled");
    options.gooko?.stopPerson(userId);
    options.gooko?.push.cleanupUser(userId);
  };
  const renameDevice = (targetDeviceId: string, name: string) => {
    let changed = false;
    for (const ctx of live.values()) {
      if (ctx.deviceId !== targetDeviceId || ctx.deviceName === name) continue;
      ctx.deviceName = name;
      changed = true;
    }
    if (changed) broadcastPresence();
  };

  const buildHostInfo = (): HostInfo => ({
    name: hostDisplayName(),
    platform: process.platform,
    lanAddresses: reachableLanAddresses(listeningAddress()),
    port: options.port,
    publicUrls: [...(options.publicUrls?.() ?? [])],
    historyGeneration: options.store.kvGet("history_generation") ?? "",
    protocol: PROTOCOL_VERSION,
    uploads: { maxFileBytes: MAX_UPLOAD_BYTES, maxFiles: MAX_MESSAGE_FILES },
    ...(options.gooko ? { push: options.gooko.push.hostPushInfo() } : {}),
  });

  const alive = new WeakSet<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!alive.has(socket)) {
        socket.terminate();
        continue;
      }
      alive.delete(socket);
      socket.ping();
    }
  }, HEARTBEAT_MS);
  const revocations = setInterval(() => {
    if (live.size === 0) return;
    const revoked = new Set(options.store.revokedAmong([...new Set([...live.values()].map((c) => c.deviceId))]));
    if (revoked.size === 0) return;
    const users: string[] = [];
    for (const [socket, ctx] of [...live.entries()]) {
      if (!revoked.has(ctx.deviceId)) continue;
      live.delete(socket);
      users.push(ctx.userId);
      socket.close(4403, "device revoked");
    }
    if (users.length > 0) {
      options.gooko?.push.sweepOrphans();
      broadcastPresence();
      presenceChanged(users);
    }
  }, REVOCATION_POLL_MS);

  const allowPairing = (address: string) => {
    const now = Date.now();
    if (pairAttempts.size > 128) {
      for (const [key, item] of pairAttempts) {
        if (now - item.since > PAIR_WINDOW_MS) pairAttempts.delete(key);
      }
    }
    const entry = pairAttempts.get(address);
    if (!entry || now - entry.since > PAIR_WINDOW_MS) {
      pairAttempts.set(address, { count: 1, since: now });
      return true;
    }
    entry.count += 1;
    return entry.count <= PAIR_ATTEMPTS;
  };

  // Native binary HTTPS routes (`/v1/files`, `/v1/files/:id`, `/v1/conversations/:id/files`, `/v1/fs`) plus loopback `/local/update`.
  const onRequest = (request: IncomingMessage, response: ServerResponse) =>
    handleFilesHttpRequest(
      { store: options.store, db: options.store.files.db, homeRoot: options.homeRoot, localSecret: options.localSecret, updateControl: options.updateControl },
      request,
      response,
    );

  wss.on("connection", (socket: WebSocket, request) => {
    const address = request.socket.remoteAddress ?? "unknown";
    const forwarded = Boolean(request.headers["x-forwarded-for"] || request.headers.forwarded);
    const currentLocalSecret = () => (typeof options.localSecret === "function" ? options.localSecret() : options.localSecret);
    let clientCtx: MutableClientContext | undefined;
    const subscriptions = new Map<string, () => void>();
    // An app below MIN_CLIENT_PROTOCOL cannot read what a conversation sends now, and nothing translates it (an older
    // desktop app broke on its first snapshot, before it could say that it needs updating). It gets no snapshot and no
    // updates: its welcome says which side is behind, and the requests it updates with still answer. An app in the
    // window, one that names no protocol, or a newer one, reads what it is sent as it can.
    const subscribeTo = (conversation: string, since?: SubscribeSpec["since"]) => {
      if (!clientReadsConversations(clientCtx?.protocol)) return;
      subscriptions.get(conversation)?.();
      send(options.host.snapshot(conversation, since));
      subscriptions.set(conversation, attachConversation(conversation, socket));
    };
    const send = (message: ServerMessage, opts?: { readonly compress?: boolean }) => {
      if (!writable(socket)) return;
      if (opts?.compress === false) socket.send(JSON.stringify(message), { compress: false });
      else socket.send(JSON.stringify(message));
    };
    const frozenContext = (): ClientContext | undefined => (clientCtx ? { ...clientCtx } : undefined);
    // A client that neither pairs nor authenticates quickly is dropped.
    const authTimer = setTimeout(() => !clientCtx && socket.close(4408, "auth timeout"), 10_000);
    socket.on("error", () => socket.terminate());
    alive.add(socket);
    socket.on("pong", () => alive.add(socket));

    const handle = async (message: ClientMessage) => {
      if (!clientCtx) {
        if (message.t === "pair") {
          if (!allowPairing(address)) {
            send({ t: "pair_failed", reason: "rate_limited" });
            return socket.close(4429, "too many pairing attempts");
          }
          const result = options.store.redeemPairingCode(message.code, message.name);
          if (!result.ok) {
            send({ t: "pair_failed", reason: result.reason });
            return socket.close(4401, "pairing failed");
          }
          return send({ t: "paired", deviceId: result.device.id, token: result.token });
        }
        if (message.t === "pair_local") {
          // Only a wrong secret counts as an attempt: the right one is no guess, and someone going back and forth in setup
          // pairs this computer again each time.
          if (forwarded || !checkLocalPair(address, message.secret, currentLocalSecret())) {
            if (!allowPairing(address)) {
              send({ t: "pair_failed", reason: "rate_limited" });
              return socket.close(4429, "too many pairing attempts");
            }
            send({ t: "pair_failed", reason: "unauthorized" });
            return socket.close(4401, "local pairing refused");
          }
          const { device, token } = options.store.registerDevice(message.name);
          return send({ t: "paired", deviceId: device.id, token });
        }
        const device = message.t === "hello" ? options.store.deviceByToken(message.token) : undefined;
        const user = device && options.store.accounts.user(device.userId);
        if (!device || !user) return socket.close(4401, "unauthorized");
        // Everyone's own Gooko is there before their first message (src/gooko/person.ts).
        options.ensurePerson?.(user.id);
        const now = Date.now();
        const hello = message.t === "hello" ? message : undefined;
        const { state: initialState, activeConversationId: initialConvId } = resolveInitialPresence(message.t === "hello" ? message : undefined);
        clientCtx = {
          deviceId: device.id,
          userId: user.id,
          role: user.role,
          deviceName: device.name,
          isLocal: !forwarded && isLocalConnection(address, hello?.localSecret, currentLocalSecret()),
          platform: message.t === "hello" ? (message.platform ?? "unknown") : "unknown",
          ...(message.t === "hello" && message.language !== undefined ? { language: clientLanguage(message.language) } : {}),
          ...(message.t === "hello" && message.protocol !== undefined ? { protocol: message.protocol } : {}),
          remoteAddress: address,
          connectedAt: now,
          lastActiveAt: now,
          state: initialState,
          activeConversationId: initialConvId,
          canNotify: !(message.t === "hello" && message.canNotify === false),
        };
        live.set(socket, clientCtx);
        noteClientLanguage(options.store, user.id, clientCtx.language);
        // Kept for the pushes that go out while no device is connected (src/time-zone.ts).
        notePersonTimeZone(options.store, user.id, hello?.timeZone);
        if (clientCtx.platform !== "unknown") options.store.accounts.noteConnection(device.id, clientCtx.platform, clientCtx.isLocal);
        clearTimeout(authTimer);
        const onlineDevices = snapshotOnlineDevices(user.id);
        send({
          t: "welcome",
          conversations: ofUser(options.host.list(), user.id),
          projects: ofUser(options.gooko?.projects() ?? [], user.id),
          assistants: ofUser(options.gooko?.assistants() ?? [], user.id),
          ...taskBoardOf(gooko?.tasks.tasks.list(user.id) ?? [], gooko ? options.store.suggestions.waiting(user.id) : []),
          ...(badges ? { badge: badges.first(socket, clientCtx) } : {}),
          drafts: options.store.listDrafts(Date.now(), (id) => ownsConversation(options.store, { userId: user.id, role: user.role }, id)),
          host: buildHostInfo(),
          self: {
            deviceId: clientCtx.deviceId,
            user: { id: user.id, name: user.name, role: user.role },
            deviceName: clientCtx.deviceName,
            isLocal: clientCtx.isLocal,
            platform: clientCtx.platform,
            ...(options.gooko ? { push: options.gooko.push.clientPushStatus(clientCtx.deviceId) } : {}),
          },
          onlineDevices,
        });
        if (message.t === "hello" && message.subscribe) {
          const { conversation, since } = message.subscribe;
          if (options.host.exists(conversation) && ownsConversation(options.store, clientCtx, conversation)) subscribeTo(conversation, since);
        }
        // Notify other connected sockets that this device came online.
        broadcastPresence(socket);
        return;
      }
      // Revocation is checked before any authenticated message is handled, not only by the poll.
      if (!options.store.isDeviceActive(clientCtx.deviceId)) return socket.close(4403, "device revoked");
      // A message without one (an older app, the desktop's own background requests) keeps the language the socket has.
      if ((message.t === "command" || message.t === "request") && message.language !== undefined) {
        clientCtx.language = clientLanguage(message.language);
        noteClientLanguage(options.store, clientCtx.userId, clientCtx.language);
      }
      switch (message.t) {
        case "subscribe":
          if (!options.host.exists(message.conversation) || !ownsConversation(options.store, clientCtx, message.conversation)) {
            return send({ t: "error", message: `No conversation ${message.conversation}` });
          }
          subscribeTo(message.conversation, message.since);
          return;
        case "unsubscribe":
          subscriptions.get(message.conversation)?.();
          subscriptions.delete(message.conversation);
          return;
        case "history":
          // An app below the window reads no entries of today's (see subscribeTo); nor does one that is not the owner.
          if (!clientReadsConversations(clientCtx.protocol) || !ownsConversation(options.store, clientCtx, message.conversation)) {
            return send({ t: "history", conversation: message.conversation, entries: [] });
          }
          return send({
            t: "history",
            conversation: message.conversation,
            entries: options.host.history(message.conversation, message.beforeSeq, message.limit),
          });
        case "command":
          clientCtx.lastActiveAt = Date.now();
          try {
            if (!ownsConversation(options.store, clientCtx, message.conversation)) {
              return send({ t: "ack", key: message.key, status: "failed", error: pick(REFUSALS.noConversation(message.conversation), clientCtx.language) });
            }
            const ack = await options.host.command(message.key, message.conversation, message.command, frozenContext(), undefined, true);
            return send(ack.t === "ack" && ack.restarting ? { t: "ack", key: ack.key, status: "restarting", error: ack.error } : ack);
          } catch (error) {
            return send({
              t: "ack",
              key: message.key,
              status: "failed",
              error: errorText(error, clientCtx.language, clientCtx.role === "owner"),
            });
          }
        case "request":
          clientCtx.lastActiveAt = Date.now();
          try {
            const reply = (result: unknown, opts?: { compress?: boolean }) => send({ t: "response", key: message.key, result }, opts);
            authorize(options.store, options.homeRoot ?? "", clientCtx, message.method, message.params);
            options.store.methodUse.count("rpc", message.method, clientCtx.userId);
            // The requests that need this socket. A missing entry is a compile error; `undefined` passes the request on.
            const params = message.params;
            const client = clientCtx;
            const homeRoot = options.homeRoot;
            const connection = {
              update_proxy: () => ({ proxy: client.isLocal ? (options.hostProxy?.() ?? null) : null }),
              set_client_state: () => {
                const { stateChanged, state } = applyClientStateParams(client, params);
                if (stateChanged) broadcastPresence();
                presenceChanged([client.userId]);
                badges?.changed(); // what it has on screen is not counted
                return { ok: true, state };
              },
              server_update: async () => {
                const updates = options.updates;
                if (!updates) throw clientError("This server can’t update itself", "当前服务不支持自动更新");
                const { op, request, to, force, by } = params;
                if (op === "start") {
                  const text = (value: unknown, max: number) => (isString(value, max) ? value : undefined);
                  const started = updates.start({ request: text(request, 100), to: text(to, 100), by: text(by, 5), force: force === true });
                  return { ...updates.state(client.language), started: started.run };
                }
                if (op === "pending") return { pending: (isString(request, 100) && updates.pending(request)) || null };
                return op === "check" ? await updates.check(client.language) : updates.state(client.language);
              },
              create_pairing: async () => {
                await readyForPairing(client.role);
                return pairingInvite(client.userId);
              },
              // Without a home this server keeps no identity of its own: the request goes on to `options.gooko`.
              gooko_identity: homeRoot
                ? () => {
                    const userId = client.userId;
                    return gookoIdentityRequest({ root: homeRoot }, options.store, userId, params, (saved) => {
                      options.store.setTitle(mainOf(userId), saved.name);
                      options.host.listChanged();
                      if (saved.relaunch) void options.host.recycle(mainOf(userId)).catch(() => undefined);
                      if (saved.renamed) renewOtherGookos(options.store, userId, (id) => options.host.recycle(id));
                    });
                  }
                : undefined,
              members: async () => {
                if (client.role === "owner" && (params.op === "create" || params.op === "invite")) await readyForPairing(client.role);
                return handleMembers(options.store, client.role, params, pairingInvite, disconnectUser);
              },
              save_draft: () => {
                const { conversation: conv, text, updatedAt: rawTs } = params;
                if (!isString(conv, 200) || !conv.trim()) throw new Error("conversation is required");
                if (!isString(text, 64 * 1024)) throw new Error("text must be a string (<= 64 KB)");
                const fileIds = parseFileInputs(params.fileIds);
                if (params.fileIds !== undefined && !fileIds) throw new Error("fileIds are invalid");
                const quote = parseQuote(params.quote);
                const convId = conv.trim();
                const nowTs = Date.now();
                const draftOf = options.store.conversation(convId);
                if (draftOf?.status === "archived" && draftOf.kind !== "session") return { applied: false, text: "", updatedAt: nowTs };
                const updatedAt = typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > 0 ? Math.min(Math.round(rawTs), nowTs + 60_000) : nowTs;
                const userId = client.userId;
                const resolveFiles = fileIds !== undefined ? () => options.store.files.resolveOwned(userId, fileIds) : undefined;
                const saved = options.store.setDraft(convId, text, updatedAt, resolveFiles, quote);
                if (saved.applied) broadcastDraft(convId, saved, socket, client.deviceId);
                return saved;
              },
            } satisfies Record<MethodsIn<"connection">, (() => unknown) | undefined>;
            const onConnection: Partial<Record<RequestMethod, (() => unknown) | undefined>> = connection;
            const own = onConnection[message.method];
            if (own) {
              // A synchronous handler answers in the same tick.
              const result = own();
              return reply(result instanceof Promise ? await result : result);
            }
            if (!options.gooko) throw new Error("not available here");
            const result = scopeResult(
              options.store,
              clientCtx,
              message.method,
              await options.gooko.handle(message.method, message.params, message.key, { ...clientCtx }),
              (userId) => (options.homeRoot ? readUserContext({ root: options.homeRoot }, userId) : ""),
            );
            // A page around an entry is a page of history: an app below the window is sent none of it.
            if (message.method === "history_around" && !clientReadsConversations(clientCtx.protocol)) {
              return reply({ ...(result as HistoryAroundResponse), entries: [] });
            }
            if (message.method !== "get_settings" && message.method !== "save_settings") return reply(result);
            // The owner's `listenOnNetwork` takes effect before the answer; one that cannot be listened on is undone.
            if (message.method === "save_settings" && typeof params.listenOnNetwork === "boolean" && options.listen) {
              try {
                await applyListen();
              } catch (error) {
                options.listen.setOnNetwork(!isLoopbackBind(listeningAddress()));
                const why = error instanceof Error ? error.message : String(error);
                throw clientError(`Couldn’t listen on the new address, so nothing changed: ${why}`, `无法在新地址上监听，设置未更改：${why}`);
              }
            }
            // The address the server listens on now (the setting says what it is to be).
            return reply({ ...(result as Record<string, unknown>), listenAddress: listeningAddress() });
          } catch (error) {
            return send({ t: "response", key: message.key, error: errorText(error, clientCtx.language, clientCtx.role === "owner") });
          }
        default:
          return send({ t: "error", message: "unexpected message" });
      }
    };

    socket.on("message", (data) => {
      const message = parseMessage(data);
      if (!message) {
        // A command or request we could not accept still gets its keyed answer, so the sender is not left waiting.
        try {
          const raw = JSON.parse(String(data)) as { t?: unknown; key?: unknown };
          if (clientCtx && isString(raw.key, 100)) {
            if (raw.t === "command") return send({ t: "ack", key: raw.key, status: "failed", error: "message too long or malformed" });
            if (raw.t === "request") return send({ t: "response", key: raw.key, error: "malformed or unsupported request" });
          }
        } catch {}
        if (!clientCtx) return socket.close(4400, "bad message");
        return send({ t: "error", message: "bad message" });
      }
      handle(message).catch((error) => {
        console.error("request failed:", error);
        send({ t: "error", message: "internal error" });
      });
    });
    socket.on("close", () => {
      clearTimeout(authTimer);
      const hadAuth = live.delete(socket);
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      if (hadAuth && clientCtx) {
        options.store.accounts.markSeen(clientCtx.deviceId);
        presenceChanged([clientCtx.userId]);
      }
      if (hadAuth) broadcastPresence();
    });
  });

  const teardown = () => {
    offDraftCleared();
    cleanupHubs();
    clearInterval(revocations);
    clearInterval(heartbeat);
  };
  let switching: Promise<unknown> = Promise.resolve();
  const applyListen = (): Promise<string> => {
    const run = switching.then(async () => {
      if (listeners) await listeners.switchTo(options.listen?.wanted().address ?? listeners.address());
      return listeningAddress();
    });
    switching = run.catch(() => undefined);
    return run;
  };

  return startListeners({
    tls: options.tls,
    port: options.port,
    first: options.bind,
    onRequest,
    onUpgrade: (request, socket, head) => wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request)),
  }).then(
    (started): RunningServer => {
      listeners = started;
      return {
        listenAddress: () => started.address(),
        applyListen,
        onlineDevices: snapshotOnlineDevices,
        devicesForUser: (userId) => snapshotPresenceForUser(live.values(), userId, options.gooko?.hostActivity.agentAlone()),
        notifyDesktop: (deviceId, notification) => {
          const payload = JSON.stringify({ t: "notify", notification } satisfies ServerMessage);
          for (const [socket, ctx] of live.entries()) if (ctx.deviceId === deviceId && writable(socket)) socket.send(payload);
        },
        disconnectDevice,
        renameDevice,
        close: () => {
          teardown();
          for (const socket of wss.clients) socket.close(1001, "server stopping");
          wss.close();
          return started.close();
        },
      };
    },
    (error: unknown) => {
      teardown();
      wss.close();
      throw error;
    },
  );
}
