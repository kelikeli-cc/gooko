// What a session's page shows by itself: the details panel open only for a worktree, the ports row only for a project
// that serves something, and Esc stopping a run only from the conversation with nothing else open
// (apps/desktop/src/views/conversation/detailsPanel.ts, views/session/sessionPorts.ts, views/conversation/escapeStop.ts).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { detailsOpen, sessionHasWorktree } from "../apps/desktop/src/views/conversation/detailsPanel.ts";
import { type EscContext, type EscFocus, escapeOutcome, escFocusOf } from "../apps/desktop/src/views/conversation/escapeStop.ts";
import { showsPorts } from "../apps/desktop/src/views/session/sessionPorts.ts";
import type { SessionInfoData } from "../apps/desktop/src/views/session/sessionPrompts.ts";

describe("the details panel when a session opens", () => {
  test("a session with a worktree: open, unless the person closed it last", () => {
    assert.equal(sessionHasWorktree({ branch: "gooko/fix-login" }), true);
    assert.equal(detailsOpen(null, true), true);
    assert.equal(detailsOpen("1", true), true);
    assert.equal(detailsOpen("0", true), false);
  });

  test("a session in a plain folder: closed, whatever was chosen elsewhere", () => {
    assert.equal(sessionHasWorktree({}), false);
    assert.equal(sessionHasWorktree(undefined), false);
    assert.equal(detailsOpen(null, false), false);
    assert.equal(detailsOpen("1", false), false);
  });

  test("a worktree in one of several folders counts; a git folder without one does not", () => {
    const ws = (worktree: boolean) => ({ repo: "/Users/me/app", name: "app", path: "/Users/me/app", git: true, worktree });
    assert.equal(sessionHasWorktree({ workspaces: [ws(false), ws(true)] }), true);
    assert.equal(sessionHasWorktree({ workspaces: [ws(false)] }), false);
  });

  test("a toggle on the page wins either way", () => {
    assert.equal(detailsOpen(null, false, true), true);
    assert.equal(detailsOpen("1", true, false), false);
  });
});

describe("the ports row", () => {
  const runner = (over: Partial<NonNullable<SessionInfoData["runner"]>> = {}) => ({
    configured: false,
    status: "idle" as const,
    urls: [],
    log: "",
    ...over,
  });

  test("hidden for a project that serves nothing", () => {
    assert.equal(showsPorts({ port: 41000 }), false);
    assert.equal(showsPorts({ port: 41000, hasStartScript: false, runner: runner() }), false);
    assert.equal(showsPorts(undefined), false);
  });

  test("shown with a start script, or a runner that is up or printed an address", () => {
    assert.equal(showsPorts({ port: 41000, hasStartScript: true }), true);
    assert.equal(showsPorts({ port: 41000, runner: runner({ configured: true }) }), true);
    assert.equal(showsPorts({ port: 41000, runner: runner({ status: "running" }) }), true);
    assert.equal(showsPorts({ port: 41000, runner: runner({ status: "exited", urls: ["http://localhost:41000"] }) }), true);
  });

  test("never without a port", () => {
    assert.equal(showsPorts({ hasStartScript: true }), false);
  });
});

describe("Esc while a turn runs", () => {
  const at = (focus: EscFocus, over: Partial<EscContext> = {}): EscContext => ({ overlayOpen: false, textSelected: false, focus, ...over });

  test("stops the run from the composer, the conversation or the page itself", () => {
    assert.equal(escapeOutcome(at("composer")), "stop");
    assert.equal(escapeOutcome(at("conversation")), "stop");
    assert.equal(escapeOutcome(at("page")), "stop");
  });

  test("anything open takes Esc first", () => {
    for (const focus of ["composer", "conversation", "page"] as const) assert.equal(escapeOutcome(at(focus, { overlayOpen: true })), "pass");
  });

  test("another field, the sidebar or the header leave the run alone", () => {
    assert.equal(escapeOutcome(at("field")), "pass");
    assert.equal(escapeOutcome(at("elsewhere")), "pass");
    assert.equal(escapeOutcome(at("elsewhere", { textSelected: true })), "pass");
  });

  test("selected text in the conversation is cleared first, the run goes on", () => {
    assert.equal(escapeOutcome(at("conversation", { textSelected: true })), "clearSelection");
    assert.equal(escapeOutcome(at("page", { textSelected: true })), "clearSelection");
  });

  test("where focus is", () => {
    class El {
      readonly parent?: El;
      constructor(parent?: El) {
        this.parent = parent;
      }
      contains(other: El | null): boolean {
        for (let el: El | undefined = other ?? undefined; el; el = el.parent) if (el === this) return true;
        return false;
      }
    }
    const body = new El();
    const column = new El(body);
    const composer = new El(column);
    const editor = new El(composer);
    const message = new El(column);
    const search = new El(column);
    const sidebar = new El(body);
    const field = new Set([search]);
    const where = (active: El | null) => escFocusOf(active, { composer, body, isField: (el) => field.has(el), inConversation: (el) => column.contains(el) });
    assert.equal(where(editor), "composer");
    assert.equal(where(message), "conversation");
    assert.equal(where(search), "field");
    assert.equal(where(sidebar), "elsewhere");
    assert.equal(where(body), "page");
    assert.equal(where(null), "page");
  });
});
