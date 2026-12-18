// Gooko's own preamble in place of Pi's, with Pi's tool list and rules kept (extensions/preamble.ts).
import assert from "node:assert/strict";
import test from "node:test";
import type { BuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { PREAMBLES, withGookoPreamble } from "../extensions/preamble.ts";

const options = (): BuildSystemPromptOptions => ({
  cwd: "/x",
  selectedTools: ["read", "bash", "edit", "grep", "secret_tool"],
  hiddenTools: ["secret_tool"],
  toolSnippets: { read: "Read file contents", bash: "Execute bash commands", grep: "Search file contents", secret_tool: "hidden" },
  toolGuidelines: { read: ["Use read to examine files instead of cat or sed."], edit: ["Use edit for targeted changes."] },
  promptGuidelines: ["Use read to examine files instead of cat or sed."],
  sections: { "gooko-person": "x" },
});

test("each kind of conversation gets Gooko's preamble, with Pi's tool list and rules", () => {
  const o = options();
  withGookoPreamble(o, "session");
  assert.equal(o.customPrompt, PREAMBLES.session);
  assert.doesNotMatch(o.customPrompt ?? "", /inside pi/);
  assert.equal(
    o.sections?.tools,
    "- read: Read file contents\n- bash: Execute bash commands\n- grep: Search file contents\n\nAdditional tools may be available.",
  );
  assert.match(
    o.sections?.rules ?? "",
    /^- Use read to examine files instead of cat or sed\.\n- Use edit for targeted changes\.\n- Be direct and concise without dropping key reasoning or evidence; follow USER\.md on reply length\n- Show file paths clearly when working with files\n- Only batch tool calls that are independent of each other[^\n]*\n- To hand your person a file or folder, link its absolute path[^\n]*up to 200 MB[^\n]*prefer showing it over describing it/,
  );
  assert.equal(o.sections?.["gooko-person"], "x");
  for (const kind of ["main", "assistant", "run"]) {
    const k = options();
    withGookoPreamble(k, kind);
    assert.equal(k.customPrompt, PREAMBLES[kind]);
  }
});

test("src/prompt.ts does not duplicate the preamble media rule and states rule precedence", async () => {
  const promptMod = await import("../src/prompt.ts");
  assert.equal("SHOW_MEDIA_RULE" in promptMod, false);
  assert.match(promptMod.BASE_RULES, /Precedence:[^\n]*USER\.md[^\n]*memory\/[^\n]*Standing[^\n]*narrower exception/);
});

test("a prompt set elsewhere is left alone; bash alone gets the file-operations rule", () => {
  const custom = { ...options(), customPrompt: "Mine" };
  withGookoPreamble(custom, "main");
  assert.equal(custom.customPrompt, "Mine");
  assert.equal(custom.sections?.tools, undefined);
  const bashOnly: BuildSystemPromptOptions = { cwd: "/x", selectedTools: ["read", "bash"] };
  // The tools in use win over the base selection.
  withGookoPreamble(bashOnly, undefined, ["bash"]);
  assert.equal(bashOnly.customPrompt, PREAMBLES.main);
  assert.match(bashOnly.sections?.rules ?? "", /^- Use bash for file operations like ls, rg, find/);
});
