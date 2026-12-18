// Desktop notifications, Dock badge counting (assistants' unread messages plus tasks stuck on the person), and avatar
// PNG resolution/caching (Electron main). Which notification to show, with what words, is the server's decision (src/push/routing.ts): it sends `notify` and this draws it.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { App, Notification as ElectronNotification, NativeImage } from "electron";
import { handleIpc, type IpcRegistrar, onIpc, type Trusted } from "./ipc-main.ts";
import type { WindowState } from "./window-state.ts";

const PRESETS: ReadonlySet<string> = new Set(["gooko", "starlight"]);
const MAX_AVATAR_BYTES = 128 * 1024;
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";

/** A conversation as the server lists it, read field by field (what arrives is not assumed well-formed). */
interface ConversationLike {
  readonly id?: unknown;
  readonly kind?: unknown;
  readonly title?: unknown;
  readonly avatar?: unknown;
  readonly unread?: unknown;
  readonly setup?: unknown;
}

/** An assistant as the server lists it, read the same way. */
interface AssistantLike {
  readonly id?: unknown;
  readonly conversationId?: unknown;
  readonly name?: unknown;
  readonly avatar?: unknown;
}

/** Where a notification's avatar comes from: a built-in preset, or a PNG the renderer drew under this key. */
export interface AvatarDescriptor {
  preset?: string;
  cacheKey?: string;
}

/** An image an avatar store hands back (Electron's `NativeImage`; a test's stand-in). */
interface AvatarImage {
  isEmpty?(): boolean;
}

/** A notification as the server sends it (`notify`). */
export interface DesktopNotification {
  conversationId: string;
  title: string;
  body: string;
  quiet?: boolean;
  timeSensitive?: boolean;
}

/** Deterministic 32-bit FNV-1a hex digest shared with renderer (`notificationAvatars.ts`) for avatar cache keys. */
export function fnv1aHex(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h = Math.imul(h ^ input.charCodeAt(i), 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Returns true for long-term assistant conversations (main Gooko and specialist assistants), excluding sessions/runs. */
export function isLongTermAssistant(conversation: ConversationLike | null | undefined): conversation is ConversationLike {
  return Boolean(conversation && (conversation.kind === "main" || conversation.kind === "assistant"));
}

/**
 * How a notification finds an avatar (AvatarSpec): a preset main has a PNG of, or the key of the PNG the renderer
 * drew (`notificationAvatars.ts`) for a drawn or chosen one; `fallback` when it has neither.
 */
function avatarDescriptor(input: unknown, fallback: AvatarDescriptor): AvatarDescriptor {
  const spec: { kind?: unknown; id?: unknown; art?: unknown; fileId?: unknown } | null | undefined = input && typeof input === "object" ? input : undefined;
  if (spec?.kind === "preset" && typeof spec.id === "string" && PRESETS.has(spec.id)) return { preset: spec.id };
  if (spec?.kind === "art" && spec.art && typeof spec.art === "object") return { ...fallback, cacheKey: `art:${fnv1aHex(JSON.stringify(spec.art))}` };
  if (spec?.kind === "image" && typeof spec.fileId === "string") return { ...fallback, cacheKey: `img:${fnv1aHex(spec.fileId)}` };
  return fallback;
}

/** Resolves the display title and avatar lookup descriptor for a long-term assistant conversation. */
export function describeAssistant(
  conversation: ConversationLike,
  assistants: readonly (AssistantLike | null | undefined)[],
): { title: string; avatar: AvatarDescriptor } {
  const list = Array.isArray(assistants) ? assistants : [];
  if (conversation.kind === "assistant") {
    const match = list.find((a) => a && a.conversationId === conversation.id);
    const title = (typeof match?.name === "string" && match.name.trim()) || (typeof conversation.title === "string" && conversation.title.trim()) || "Gooko";
    const seed = typeof match?.id === "string" && match.id ? match.id : conversation.id;
    return { title, avatar: avatarDescriptor(match?.avatar, { cacheKey: `mono:${fnv1aHex(`${seed}\n${title}`)}` }) };
  }
  const title = (typeof conversation.title === "string" && conversation.title.trim()) || "Gooko";
  return { title, avatar: avatarDescriptor(conversation.avatar, { preset: "gooko" }) };
}

/**
 * Counts what the macOS Dock badge shows, as the iPhone's app badge counts it (src/push/service.ts): the assistants'
 * unread conversations (the person's Gooko and their assistants, not archived ones) plus the tasks stuck on the person
 * (`attention: "blocked"`, worked out by the server). A session's unread reply is its task's news and is not counted,
 * nor are runs. The conversation on screen is not counted while the window is focused, so the badge does not flicker
 * before mark_read.
 */
export function countDockBadge(
  conversations: readonly (ConversationLike | null | undefined)[],
  tasks: readonly ({ readonly attention?: unknown } | null | undefined)[],
  opts: { focused?: boolean; subscribedIds?: ReadonlySet<string> } = {},
): number {
  let count = 0;
  if (Array.isArray(conversations)) {
    for (const c of conversations) {
      if (!c?.unread || c.setup === "archived" || !isLongTermAssistant(c)) continue;
      if (opts.focused && typeof c.id === "string" && opts.subscribedIds?.has(c.id)) continue;
      count += 1;
    }
  }
  if (Array.isArray(tasks)) count += tasks.filter((task) => task?.attention === "blocked").length;
  return count;
}

/**
 * Loads built-in preset PNG avatars and caches renderer-rasterized custom `AvatarArt` / monogram PNGs on disk
 * so macOS notifications can display the exact assistant avatar even when the window is closed.
 */
export function createAvatarStore<Image extends AvatarImage>({
  presetDir,
  cacheDir,
  nativeImage,
}: {
  presetDir: string;
  cacheDir: string;
  nativeImage: { createFromBuffer(buffer: Buffer): Image };
}) {
  const memory = new Map<string, Image>();

  const cacheFileFor = (key: string) => path.join(cacheDir, `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.png`);

  const loadPng = (filePath: string): Image | undefined => {
    try {
      const buf = fs.readFileSync(filePath);
      if (buf.length === 0 || buf.length > MAX_AVATAR_BYTES) return undefined;
      const image = nativeImage.createFromBuffer(buf);
      if (!image || (typeof image.isEmpty === "function" && image.isEmpty())) return undefined;
      return image;
    } catch {
      return undefined;
    }
  };

  /** Validates and persists a PNG data URL rasterized by the renderer for a dynamic avatar key. */
  const saveDataUrl = (key: unknown, dataUrl: unknown): boolean => {
    if (typeof key !== "string" || !/^(?:art|img|mono):[0-9a-f]{8}$/.test(key)) return false;
    if (typeof dataUrl !== "string" || !dataUrl.startsWith(PNG_DATA_URL_PREFIX)) return false;
    const b64 = dataUrl.slice(PNG_DATA_URL_PREFIX.length);
    if (b64.length === 0 || b64.length > Math.ceil((MAX_AVATAR_BYTES * 4) / 3) + 8) return false;
    const buf = Buffer.from(b64, "base64");
    // Verify PNG magic header (89 50 4E 47 0D 0A 1A 0A).
    if (buf.length < 24 || buf.length > MAX_AVATAR_BYTES || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      return false;
    }
    const image = nativeImage.createFromBuffer(buf);
    if (!image || (typeof image.isEmpty === "function" && image.isEmpty())) return false;
    memory.set(key, image);
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const target = cacheFileFor(key);
      const tmp = `${target}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, target);
    } catch {
      // Memory cache still serves this session even if disk write fails.
    }
    return true;
  };

  /** Resolves a NativeImage for the given descriptor, trying cached custom PNG first and preset PNG second. */
  const resolve = (descriptor: AvatarDescriptor | undefined): Image | undefined => {
    if (!descriptor) return undefined;
    if (descriptor.cacheKey) {
      const hit = memory.get(descriptor.cacheKey);
      if (hit) return hit;
      const disk = loadPng(cacheFileFor(descriptor.cacheKey));
      if (disk) {
        memory.set(descriptor.cacheKey, disk);
        return disk;
      }
    }
    if (descriptor.preset && PRESETS.has(descriptor.preset)) {
      const presetKey = `preset:${descriptor.preset}`;
      const hit = memory.get(presetKey);
      if (hit) return hit;
      const loaded = loadPng(path.join(presetDir, `${descriptor.preset}.png`));
      if (loaded) {
        memory.set(presetKey, loaded);
        return loaded;
      }
    }
    return undefined;
  };

  return { saveDataUrl, resolve };
}

/** Owns desktop notification display, avatar caching, and macOS Dock badge updates for Electron main. */
export function createNotificationController(deps: {
  app: Pick<App, "getPath" | "dock">;
  Notification: typeof ElectronNotification;
  nativeImage: { createFromBuffer(buffer: Buffer): NativeImage };
  presetDir: string;
  isFocused: () => boolean;
  viewing?: () => string | undefined;
  onOpenConversation: (conversationId: string) => void;
}) {
  const shown = new Set<ElectronNotification>();
  /** This Mac's choice: notifications on or off (reported to the server as `canNotify`). */
  let enabled = true;
  let avatarStore: ReturnType<typeof createAvatarStore<NativeImage>> | undefined;
  const getAvatarStore = () => {
    if (!avatarStore) {
      avatarStore = createAvatarStore({
        presetDir: deps.presetDir,
        cacheDir: path.join(deps.app.getPath("userData"), "notification-avatars"),
        nativeImage: deps.nativeImage,
      });
    }
    return avatarStore;
  };

  return {
    restore(saved: Pick<WindowState, "notifications">): void {
      if (typeof saved.notifications === "boolean") enabled = saved.notifications;
    },
    enabled: (): boolean => enabled,
    setEnabled(on: boolean): void {
      enabled = on;
    },
    cacheAvatar(key: unknown, dataUrl: unknown): boolean {
      return getAvatarStore().saveDataUrl(key, dataUrl);
    },
    syncDockBadge(conversations: readonly ConversationLike[], tasks: readonly { readonly attention?: unknown }[], subscribedIds: ReadonlySet<string>): void {
      if (typeof deps.app.dock?.setBadge !== "function") return;
      const count = countDockBadge(conversations, tasks, { focused: deps.isFocused(), subscribedIds });
      deps.app.dock.setBadge(count > 0 ? String(count) : "");
    },
    /**
     * Shows a notification the server sent. The window in front shows nothing (it may have come forward since the
     * server decided), except an emergency for a conversation other than the one on screen; the avatar is the
     * conversation's, as the lists this app holds have it.
     */
    show(notification: DesktopNotification, lists: { conversations?: readonly ConversationLike[]; assistants?: readonly AssistantLike[] } = {}): void {
      if (!enabled || !deps.Notification.isSupported()) return;
      if (!notification || typeof notification.conversationId !== "string" || typeof notification.title !== "string") return;
      const urgent = notification.timeSensitive === true;
      if (deps.isFocused() && (!urgent || deps.viewing?.() === notification.conversationId)) return;
      const conversation = (lists.conversations ?? []).find((c) => c?.id === notification.conversationId);
      const avatar = isLongTermAssistant(conversation) ? describeAssistant(conversation, lists.assistants ?? []).avatar : { preset: "gooko" };
      const icon = getAvatarStore().resolve(avatar);
      const note = new deps.Notification({
        title: notification.title,
        body: typeof notification.body === "string" ? notification.body : "",
        groupId: notification.conversationId,
        // The person's quiet hours: no sound (the phone gets the same event silently); an emergency always sounds.
        silent: notification.quiet === true && !urgent,
        ...(icon ? { icon } : {}),
      });
      shown.add(note);
      note.on("close", () => shown.delete(note));
      note.on("click", () => {
        shown.delete(note);
        deps.onOpenConversation(notification.conversationId);
      });
      note.show();
    },
    registerIpc({
      ipcMain,
      trusted,
      rememberWindowState,
      onNotificationsChanged,
    }: {
      ipcMain: IpcRegistrar;
      trusted: Trusted;
      rememberWindowState: (patch: Partial<WindowState>) => void;
      onNotificationsChanged?: (on: boolean) => void;
    }) {
      return [
        ...handleIpc(ipcMain, { "gooko:notifications": (event) => (trusted(event) ? this.enabled() : undefined) }),
        ...onIpc(ipcMain, {
          "gooko:setNotifications": (event, value) => {
            if (!trusted(event) || typeof value !== "boolean") return;
            this.setEnabled(value);
            rememberWindowState({ notifications: value });
            onNotificationsChanged?.(value);
          },
          "gooko:cacheAvatar": (event, payload) => {
            if (!trusted(event) || !payload || typeof payload !== "object") return;
            const { key, dataUrl }: { key?: unknown; dataUrl?: unknown } = payload;
            this.cacheAvatar(key, dataUrl);
          },
        }),
      ];
    },
  };
}
