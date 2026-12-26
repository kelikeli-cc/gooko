// From macOS 27.3 on a person may allow the driver for chosen apps only (src/cua-setup.ts). macOS then says it is
// allowed, and refuses every other app with an accessibility error. Agents that were only told so kept looking for
// another way in for minutes, so until a window can be read again nothing but looking goes through.
import type { McpCallResponse } from "./mcp-stdio.ts";

/** What tells an agent where it stands, or opens another app. */
const STILL_ALLOWED: ReadonlySet<string> = new Set([
  "get_window_state",
  "list_windows",
  "list_apps",
  "launch_app",
  "check_permissions",
  "health_report",
  "get_guide",
  "end_session",
  "stop_recording",
]);

const REFUSAL = {
  ok: false,
  code: "APP_NOT_ALLOWED",
  error:
    "macOS lets CuaDriver use only the apps your person chose, and this app is not one of them, or macOS is asking about it on the Mac's screen right now. No click, key, script or picture gets through, and no command in a shell either: do not try. End your turn and tell them to answer macOS's question on the screen, or to allow this app (or all apps) for CuaDriver in System Settings → Privacy & Security → System & App Protection Override. Once they say it is done, start with get_window_state.",
} as const;

export class AppAccess {
  /** The conversations whose last look at a window was refused. */
  readonly #refused = new Set<string>();

  /** The refusal for a call that cannot get through. */
  before(conversationId: string, tool: string): typeof REFUSAL | undefined {
    return this.#refused.has(conversationId) && !STILL_ALLOWED.has(tool) ? REFUSAL : undefined;
  }

  /** The same for a window macOS would not show; any other window that is read ends it. */
  after(conversationId: string, tool: string, response: McpCallResponse): typeof REFUSAL | undefined {
    if (tool !== "get_window_state") return undefined;
    if (JSON.stringify(response.structuredContent ?? response.content ?? "").includes("kAXErrorAPIDisabled")) {
      this.#refused.add(conversationId);
      return REFUSAL;
    }
    if (!response.isError) this.#refused.delete(conversationId);
    return undefined;
  }
}
