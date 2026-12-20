// The browser tool as the agent sees it (src/browser-control.ts runs it): its tools, the cua-driver tool under each,
// and what a driver code says about the binding, for the controller's recovery.

export interface BrowserToolDef {
  readonly name: string;
  readonly description: string;
  readonly mutating?: boolean;
  readonly params: Readonly<Record<string, string>>;
}

const TAB = { tab: "string (optional tab id from tabs; default: the active tab)" };

export const POINTER_ACTIONS = ["hover", "right_click", "double_click", "scroll", "drag"] as const;

export const BROWSER_TOOLS: readonly BrowserToolDef[] = [
  { name: "tabs", description: "List the browser's tabs (tab id, title, url, active).", params: {} },
  {
    name: "open",
    description: "Navigate a tab to an http(s) URL; `snapshot: true` reads the page in the same call.",
    mutating: true,
    params: { url: "string (required, http/https)", snapshot: "boolean", ...TAB },
  },
  {
    name: "snapshot",
    description:
      "Read the page as a semantic outline with action refs (`p1:7`) for click/type/pointer/select and content refs; refs die on the next snapshot or navigation. Narrow with `query` or `scope_ref`; follow `continuation` for more. `screenshot: true` adds an image.",
    params: { query: "string", scope_ref: "string", continuation: "string", screenshot: "boolean", ...TAB },
  },
  {
    name: "screenshot",
    description: "A screenshot of the tab, returned as an image (long edge at most 1366 px). `clip` shows only that region of the viewport, at full detail.",
    params: { clip: "{ x, y, width, height } (optional, viewport CSS pixels from the top-left)", ...TAB },
  },
  {
    name: "click",
    description:
      'Click an action ref from the latest snapshot (trusted input by default, in the background). Pass input_route: "dom_event" when a custom dropdown, tab, or portal overlay fails with browser_input_trust_unavailable.',
    mutating: true,
    params: { ref: "string (required)", input_route: '"trusted" | "dom_event"', ...TAB },
  },
  {
    name: "type",
    description: "Type into an editable ref; `replace: true` sets the field instead of appending. A trailing newline presses Enter on a single-line input.",
    mutating: true,
    params: { ref: "string (required)", text: "string (required)", replace: "boolean", mode: '"insert_text" | "keystrokes"', ...TAB },
  },
  {
    name: "pointer",
    description: "hover, right_click, double_click, scroll (delta_x/delta_y) or drag (destination_ref) on a ref. A plain click is the `click` tool.",
    mutating: true,
    params: {
      action: '"hover" | "right_click" | "double_click" | "scroll" | "drag" (required)',
      ref: "string",
      delta_x: "number",
      delta_y: "number",
      destination_ref: "string",
      ...TAB,
    },
  },
  {
    name: "select",
    description: "Choose an option of a <select> ref by value or label.",
    mutating: true,
    params: { ref: "string (required)", value: "string", label: "string", ...TAB },
  },
  {
    name: "dialog",
    description: "inspect a JavaScript dialog, then accept or dismiss it by dialog_id.",
    mutating: true,
    params: { action: '"inspect" | "accept" | "dismiss" (required)', dialog_id: "string", prompt_text: "string", ...TAB },
  },
  {
    name: "upload",
    description: "Set files (absolute paths) on an upload ref.",
    mutating: true,
    params: { ref: "string (required)", files: "string[] (required)", ...TAB },
  },
  {
    name: "download",
    description: "Download what a ref links to into this conversation's folder; returns the saved file's path.",
    mutating: true,
    params: { ref: "string (required)", ...TAB },
  },
  {
    name: "motion",
    description: "Set prefers-reduced-motion media emulation on a tab (`reduce` is applied automatically on attach; pass `default` to test animations).",
    mutating: true,
    params: { mode: '"reduce" | "default" (required)', ...TAB },
  },
  { name: "release_lease", description: "Release this conversation's browser lease early when done.", params: {} },
];

export const TOOLS = new Map(BROWSER_TOOLS.map((t) => [t.name, t]));

/** The agent's tool names over cua-driver's typed browser tools. */
export const DRIVER_TOOL: Readonly<Record<string, string>> = {
  click: "browser_click",
  type: "browser_type",
  pointer: "browser_pointer",
  select: "browser_select",
  dialog: "browser_dialog",
  upload: "browser_set_input_files",
  motion: "browser_motion_policy",
};

/** Reads: made again after a failure that was not a refusal (a dropped CDP socket on a large page). */
export const READS = new Set(["tabs", "snapshot", "screenshot"]);
/** Tools acting on refs or a dialog of the page: meaningless in a browser that has just started again. */
export const PAGE_BOUND = new Set(["click", "type", "pointer", "select", "dialog", "upload", "download"]);
/** Actions that can open a tab or switch to another one. */
export const TAB_OPENERS = new Set(["click", "type", "pointer", "select", "dialog"]);

/** The binding (window, target, tab) no longer matches, while the browser may still run: bind again. */
export const BINDING_CODES = new Set([
  "browser_binding_stale",
  "browser_wrong_target_refused",
  "browser_tab_not_found",
  "browser_tab_required",
  "browser_binding_ambiguous",
  "browser_reconnect_exhausted",
]);
/** The session has no browser any more: prepare it again in the same session. */
export const GONE_CODES = new Set(["browser_requires_setup", "session_ended"]);
/** Right after launch the window is not bindable yet: wait for it. */
export const NOT_READY_CODES = new Set(["browser_wrong_target_refused", "browser_binding_ambiguous"]);
/** A browser this session does not own (left by an earlier driver): it is closed, not bound. */
export const NOT_OURS_CODES = new Set(["browser_consent_required", "browser_endpoint_owner_mismatch"]);
/** `browser_prepare` found the profile held by a browser it does not own. */
export const PROFILE_HELD = (code: string | undefined, text: string) =>
  code === "browser_endpoint_owner_mismatch" || code === "browser_binding_stale" || /arguments are unavailable|not a live binding/.test(text);
