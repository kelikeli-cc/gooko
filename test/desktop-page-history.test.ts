// Going back and forward through the desktop app's pages (⌘[ and ⌘]), and leaving Settings.
import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "../apps/desktop/src/navigation.ts";
import { PageHistory } from "../apps/desktop/src/pageHistory.ts";

const HOME = { kind: "conversation", id: "main" } as const;
const TASK = { kind: "conversation", id: "s1" } as const;
const GENERAL: Page = { kind: "settings", section: "general" };
const MODELS: Page = { kind: "settings", section: "models" };

test("after Settings is closed, back and forward go on from the page shown, not from Settings", () => {
  const pages = new PageHistory(HOME);
  pages.visit(TASK);
  pages.visit(GENERAL);
  pages.visit(MODELS);
  assert.deepEqual(pages.leaveSettings(), TASK);
  // One press moves somewhere else, and forward returns to where the person was.
  assert.deepEqual(pages.step(-1), MODELS);
  assert.deepEqual(pages.step(1), TASK);
  assert.equal(pages.step(1), undefined);
});

test("neither Settings nor back and forward go to a conversation that was deleted", () => {
  const pages = new PageHistory(HOME);
  pages.visit(TASK);
  pages.visit(GENERAL);
  pages.forget("s1", "main");
  assert.deepEqual(pages.leaveSettings(), HOME);
  assert.deepEqual([pages.step(-1), pages.step(-1), pages.step(-1)], [GENERAL, HOME, undefined]);
});
