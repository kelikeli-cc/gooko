// Shared types for Settings sections.
import type { PersonPushSettings } from "../../../../../src/protocol.ts";
import type { DevicePlatform } from "../../client.ts";

export interface Settings {
  branchPrefix: string;
  worktreeRoot: string;
  browseRoots: string[];
  model: string;
  mainModel?: string;
  thinkingLevel?: string;
  assistantModel?: string;
  assistantThinkingLevel?: string;
  models: string[];
  publicUrls: string[];
  /** Whether the server's own requests take the HTTP proxy as conversations do: `all`, or `conversations` (also when absent). */
  httpProxyScope?: "all" | "conversations";
  /** Other devices may reach the server (it listens on the network), not only this Mac. */
  listenOnNetwork?: boolean;
  /** Memory work in the background, each on unless `enabled: false` (absent from a server that does not report it). */
  memoryCapture?: { enabled: boolean };
  memoryRecall?: { enabled: boolean };
  memoryDream?: { enabled: boolean };
  /** A second read of a task's run before it finishes, off unless `enabled` (absent from a server that does not report it). */
  settleCheck?: { enabled: boolean };
}

export interface UsageDay {
  day: string;
  tokens: number;
  cost: number;
}

export interface DeviceInfo {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  online?: boolean;
  isLocal?: boolean;
  platform?: DevicePlatform;
}

export interface QuietHours {
  enabled: boolean;
  start: string;
  end: string;
}

export interface SettingsSnapshot {
  settings: Settings;
  /** What this server saves of what an older one shows but cannot save (`SETTINGS_SAVES`); absent: an older server. */
  saves?: readonly string[];
  usage: { tokens: number; cost: number };
  usageHistory?: UsageDay[];
  userContext?: string;
  quietHours?: QuietHours;
  /** An assistant may mark a notification time-sensitive on its own judgment (default on). */
  aiTimeSensitive?: boolean;
  /** This person's pull requests are followed without asking (default off); absent: an older server. */
  autoFollowPrs?: boolean;
  /** Pushes to this person's phone: on at all, also while they are at a Mac, and when a task asks them something. */
  push?: PersonPushSettings;
  /** The language this person named for replies; absent: the one they write in. */
  replyLanguage?: string;
  /** This person put all their scheduled tasks on hold. */
  routinesPaused?: boolean;
  devices?: DeviceInfo[];
  /** The proxy's address (no password). */
  httpProxy?: string;
  /** Where the proxy comes from: the host's GOOKO_HTTP_PROXY, the owner's setting, a chosen direct connection, or not asked yet. */
  httpProxySource?: "env" | "settings" | "direct" | "unset";
  /** What decides `listenOnNetwork`: GOOKO_BIND on the host (Settings cannot change it), or the owner's setting. */
  listenOnNetworkSource?: "env" | "settings";
  /** A member's own model defaults (the rest follows the owner's). */
  ownDefaults?: Record<string, string>;
  /** The owner's view: everyone's usage today. */
  people?: PersonUsage[];
}

export interface PersonUsage {
  id: string;
  name: string;
  role: "owner" | "member";
  tokens: number;
  cost: number;
}

export interface RawPiModel {
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
  contextWindow?: number;
  thinkingLevels?: string[];
  thinkingLevelMap?: Record<string, string | null>;
}

/** One target of a proxy connection test (`check_proxy`). */
export interface ProxyCheckResult {
  name: string;
  url: string;
  ok: boolean;
  status?: number;
  error?: string;
  ms: number;
  /** Reached without the proxy although one is set: the proxy is for conversations only. */
  direct?: true;
}
