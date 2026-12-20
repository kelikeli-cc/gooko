// What the agent has read of each window, per conversation: the element tokens it may act on, and the password fields
// it may not type into (by token or by point). Kept from cua-driver's structured reads (src/computer-control.ts).

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ReadScope {
  readonly query?: string;
  readonly max_elements?: number;
  readonly max_depth?: number;
}

interface WindowSnapshotState {
  conversationId: string;
  pidKey: string;
  windowKey: string;
  tokens: Set<string>;
  /** The read's `snapshot_id`: cua-driver's tokens are `<snapshot_id>:<row>`, valid for every row of that snapshot. */
  snapshotId: string | undefined;
  secureTokens: Set<string>;
  secureFrames: Rect[];
  /** The labels of the password fields seen, lowercased: a step may name its target instead of giving a token. */
  secureLabels: Set<string>;
  /** The rows of the current snapshot that are password fields: a diff read keeps the rows it does not list. */
  secureRows: Set<string>;
  /**
   * The rows of the current snapshot its `elements` listed (with a diff, the ones before as well): only these take a
   * token, so a row a narrowed read left out (a `query`, `max_elements`) is not taken unseen. None: a read without
   * elements, where any row of the snapshot is taken.
   */
  rows: Set<string> | undefined;
  /**
   * A diff whose rows cannot be matched to what is known (renumbered rows of a window with a password field, or a base
   * that is not the read recorded here): no token is taken until a full read.
   */
  needsFullRead: boolean;
  /** The `snapshot_id` of the last read recorded, kept when an action stales the tokens: the base a diff must have. */
  lastSnapshotId: string | undefined;
  scope: ReadScope;
  observedAt: number;
}

/** A `since` read: only the rows that changed, under a new snapshot id. */
function isDiffRead(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const p = payload as Record<string, unknown>;
  return typeof p.tree_diff === "string" || (p.diff_counts !== undefined && p.diff_counts !== null);
}

/** Words that name a password field (shared with `inspectRunScript`). */
export const SECURE_HINT = /password|passcode|passwort|secure ?text ?field|密码|口令/i;

/** A read narrowed by its scope or cut at its limit: what it does not list may still be on screen. */
const narrowed = (payload: unknown, scope: ReadScope | undefined) =>
  scope?.query !== undefined ||
  scope?.max_elements !== undefined ||
  scope?.max_depth !== undefined ||
  (payload as Record<string, unknown> | undefined)?.truncated === true;

const reindexed = (payload: unknown) => /^\s*reindexed:/m.test(String((payload as Record<string, unknown>).tree_diff ?? ""));

/**
 * cua-driver 0.78 reads a window as Markdown alone unless asked, and Markdown does not say which field is a password
 * field: the structured elements are asked for too. The agent still gets the text.
 */
export function withElements(args: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return args.tree_format === "elements" || args.tree_format === "both" ? { ...args } : { ...args, tree_format: "both" };
}

function pointInRect(x: number, y: number, r: Rect): boolean {
  return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
}

function parseRect(raw: unknown): Rect | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const x = typeof o.x === "number" ? o.x : typeof o.left === "number" ? o.left : undefined;
  const y = typeof o.y === "number" ? o.y : typeof o.top === "number" ? o.top : undefined;
  const width = typeof o.width === "number" ? o.width : typeof o.w === "number" ? o.w : undefined;
  const height = typeof o.height === "number" ? o.height : typeof o.h === "number" ? o.h : undefined;
  if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
  if (width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

function collectObservationTokens(
  node: unknown,
  tokens: Set<string>,
  secureTokens: Set<string>,
  secureFrames: Rect[],
  secureLabels?: Set<string>,
  depth = 0,
): void {
  if (!node || typeof node !== "object" || depth > 24) return;
  if (Array.isArray(node)) {
    for (const item of node) collectObservationTokens(item, tokens, secureTokens, secureFrames, secureLabels, depth + 1);
    return;
  }
  const obj = node as Record<string, unknown>;
  const token =
    typeof obj.element_token === "string" ? obj.element_token : typeof obj.token === "string" ? obj.token : typeof obj.ref === "string" ? obj.ref : undefined;
  // cua-driver's `elements` say `role: "AXTextField", subrole: "AXSecureTextField"` for a password field.
  const role = [obj.role, obj.ax_role, obj.subrole]
    .map((v) => (typeof v === "string" ? v : ""))
    .join(" ")
    .toLowerCase();
  const isSecure = obj.secure === true || obj.is_secure === true || role.includes("securetextfield") || role.includes("password");

  if (token) {
    tokens.add(token);
    if (isSecure) secureTokens.add(token);
  }
  if (isSecure) {
    const rect = parseRect(obj.frame ?? obj.bounds ?? obj.rect ?? obj);
    if (rect) secureFrames.push(rect);
    for (const label of [obj.label, obj.title, obj.name]) if (typeof label === "string" && label.trim()) secureLabels?.add(label.trim().toLowerCase());
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") collectObservationTokens(val, tokens, secureTokens, secureFrames, secureLabels, depth + 1);
  }
}

/**
 * The `snapshot_id` of a cua-driver window read: in its structured content, or in the header line of its text
 * (`window_id=… pid=… elements=… snapshot_id=s00000002 …`). A diff read (`since`) has a new one too.
 */
function observationSnapshotId(payload: unknown): string | undefined {
  if (typeof payload === "string") return /(?:^|\s)snapshot_id=([A-Za-z0-9_-]+)/.exec(payload.slice(0, 2_000))?.[1];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const id = (payload as Record<string, unknown>).snapshot_id;
  return typeof id === "string" && id ? id : undefined;
}

const tokenOfSnapshot = (token: string, snapshotId: string | undefined) =>
  snapshotId !== undefined && token.startsWith(`${snapshotId}:`) && /^(?:0|[1-9]\d*)$/.test(token.slice(snapshotId.length + 1));

/** Tracks observed element tokens, secure/password fields, and last read scope per (conversation, window). */
export class SnapshotTracker {
  readonly #windows = new Map<string, WindowSnapshotState>();

  #key(conversationId: string, pid: unknown, windowId: unknown): string {
    return `${conversationId}:${String(pid ?? "_")}:${String(windowId ?? "_")}`;
  }

  recordObservation(conversationId: string, pid: unknown, windowId: unknown, payload: unknown, scope?: ReadScope): void {
    const pidKey = String(pid ?? "_");
    const windowKey = String(windowId ?? "_");
    const key = this.#key(conversationId, pid, windowId);
    const prev = this.#windows.get(key);
    const tokens = new Set<string>();
    const secureTokens = new Set<string>();
    const secureFrames: Rect[] = [];
    const secureLabels = new Set<string>();
    collectObservationTokens(payload, tokens, secureTokens, secureFrames, secureLabels);
    let snapshotId = observationSnapshotId(payload);
    const rowsOf = (all: Set<string>) =>
      new Set([...all].flatMap((t) => (snapshotId && tokenOfSnapshot(t, snapshotId) ? [t.slice(snapshotId.length + 1)] : [])));
    const secureRows = rowsOf(secureTokens);
    // What the diff says a row is now: its `elements` only (a `focused_element` names a row without saying it is secure).
    const listed = new Set<string>();
    collectObservationTokens((payload as Record<string, unknown> | undefined)?.elements, listed, new Set(), []);
    const listedRows = rowsOf(listed);
    const hasElements = Array.isArray((payload as Record<string, unknown> | undefined)?.elements);
    let rows = hasElements ? new Set(listedRows) : undefined;
    let needsFullRead = false;
    const diff = isDiffRead(payload);
    // What a read does not cover may still be on screen: the password fields seen before stay blocked by point and name.
    if (prev && (diff || narrowed(payload, scope ?? prev.scope))) {
      secureFrames.push(...prev.secureFrames.filter((r) => !secureFrames.some((f) => JSON.stringify(f) === JSON.stringify(r))));
      for (const label of prev.secureLabels) secureLabels.add(label);
    }
    // A diff read lists only what changed: the password fields of the read before stay, at the same rows unless the
    // diff lists that row again (it says what the row is now). When its base is not the read recorded here (a
    // run_script read in between, or none at all) or it renumbered the rows, nothing is taken until a full read.
    if (diff) {
      const base = (payload as Record<string, unknown>).since;
      if (prev) for (const t of prev.secureTokens) secureTokens.add(t);
      if (!prev || prev.needsFullRead || base !== prev.lastSnapshotId || (prev.secureRows.size > 0 && reindexed(payload))) needsFullRead = true;
      else {
        for (const row of prev.secureRows) if (!listedRows.has(row)) secureRows.add(row);
        // Renumbered rows of a window without a password field: the rows listed before no longer say which are there.
        rows = prev.rows && !reindexed(payload) ? new Set([...prev.rows, ...listedRows]) : undefined;
      }
    }
    const lastSnapshotId = snapshotId;
    if (needsFullRead) {
      tokens.clear();
      secureRows.clear();
      rows = undefined;
      snapshotId = undefined;
    }
    if (snapshotId) for (const row of secureRows) secureTokens.add(`${snapshotId}:${row}`);
    this.#windows.set(key, {
      conversationId,
      pidKey,
      windowKey,
      tokens,
      snapshotId,
      secureTokens,
      secureFrames,
      secureLabels,
      secureRows,
      rows,
      needsFullRead,
      lastSnapshotId,
      scope: scope ? { ...scope } : (prev?.scope ?? {}),
      observedAt: Date.now(),
    });
  }

  /**
   * The `since` to send for a read of the window: the agent's, with `latest` pinned to the read recorded here, or none
   * (a full read) when nothing is recorded or a full read is due.
   */
  sinceFor(conversationId: string, pid: unknown, windowId: unknown, since: unknown): unknown {
    const state = this.#windows.get(this.#key(conversationId, pid, windowId));
    if (since === undefined || !state?.lastSnapshotId || state.needsFullRead) return undefined;
    return since === "latest" ? state.lastSnapshotId : since;
  }

  getScope(conversationId: string, pid: unknown, windowId: unknown): ReadScope {
    return this.#windows.get(this.#key(conversationId, pid, windowId))?.scope ?? {};
  }

  #matchingStates(conversationId: string, pid: unknown, windowId: unknown): WindowSnapshotState[] {
    const pidKey = pid === undefined ? undefined : String(pid);
    const windowKey = windowId === undefined ? undefined : String(windowId);
    const out: WindowSnapshotState[] = [];
    for (const state of this.#windows.values()) {
      if (state.conversationId !== conversationId) continue;
      if (pidKey !== undefined && state.pidKey !== "_" && state.pidKey !== pidKey) continue;
      if (windowKey !== undefined && state.windowKey !== "_" && state.windowKey !== windowKey) continue;
      out.push(state);
    }
    return out;
  }

  /** Invalidates element tokens after a mutating action while retaining read scope for follow-up `observe`. */
  invalidate(conversationId: string, pid: unknown, windowId: unknown): void {
    for (const state of this.#matchingStates(conversationId, pid, windowId)) {
      state.tokens = new Set();
      state.snapshotId = undefined;
    }
  }

  /** Every token seen as a secure field in any of the conversation's windows. */
  secureTokens(conversationId: string): Set<string> {
    return new Set(this.#matchingStates(conversationId, undefined, undefined).flatMap((s) => [...s.secureTokens]));
  }

  clearConversation(conversationId: string): void {
    for (const [key, state] of this.#windows) {
      if (state.conversationId === conversationId) this.#windows.delete(key);
    }
  }

  validateMutation(
    conversationId: string,
    args: Readonly<Record<string, unknown>>,
  ): { ok: true } | { ok: false; code: "STALE_ELEMENT_TOKEN" | "SECURE_FIELD_BLOCKED"; error: string } {
    const exactState = this.#windows.get(this.#key(conversationId, args.pid, args.window_id));
    const matching = this.#matchingStates(conversationId, args.pid, args.window_id);
    const token = typeof args.element_token === "string" ? args.element_token : undefined;
    if (token) {
      if (exactState?.secureTokens.has(token) || matching.some((s) => s.secureTokens.has(token))) {
        return {
          ok: false,
          code: "SECURE_FIELD_BLOCKED",
          error: "Refused: target element is a secure/password field. Ask your person to enter credentials directly.",
        };
      }
      const valid = (s: WindowSnapshotState) =>
        s.tokens.has(token) || (tokenOfSnapshot(token, s.snapshotId) && (s.rows === undefined || s.rows.has(token.slice((s.snapshotId ?? "").length + 1))));
      const tokenValid = exactState ? valid(exactState) : matching.some(valid);
      if (!tokenValid) {
        return {
          ok: false,
          code: "STALE_ELEMENT_TOKEN",
          error: "Element token is stale or unobserved for this window. Call get_window_state first (or pass observe: {} on the previous action).",
        };
      }
    }
    // A target named instead of given by token (cua-driver's `role`/`name`): a password field by its role, by a label
    // seen on one, or by a name that says so on a text field (a button named "Forgot password" is not one).
    const role = typeof args.role === "string" ? args.role : "";
    const names = [args.name, args.label, args.title].filter((n): n is string => typeof n === "string" && n.trim() !== "");
    const textual = role === "" || /text|field|edit|secure|password|combo|search/i.test(role);
    if (
      /secure|password/i.test(role) ||
      names.some((n) => matching.some((s) => s.secureLabels.has(n.trim().toLowerCase())) || (textual && SECURE_HINT.test(n)))
    ) {
      return {
        ok: false,
        code: "SECURE_FIELD_BLOCKED",
        error: "Refused: the target named is a secure/password field. Ask your person to enter credentials directly.",
      };
    }
    const x = typeof args.x === "number" ? args.x : undefined;
    const y = typeof args.y === "number" ? args.y : undefined;
    if (x !== undefined && y !== undefined) {
      if (matching.some((s) => s.secureFrames.some((r) => pointInRect(x, y, r)))) {
        return {
          ok: false,
          code: "SECURE_FIELD_BLOCKED",
          error: "Refused: coordinates fall inside a secure/password field. Ask your person to enter credentials directly.",
        };
      }
    }
    return { ok: true };
  }
}
