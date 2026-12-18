// The desktop's remark setup for `~` (apps/desktop/src/markdownCjk.ts): a single tilde stays text, `~~` strikes.
import assert from "node:assert/strict";
import test from "node:test";
import { cjkPlugin, remarkDefaults } from "../apps/desktop/src/markdownCjk.ts";

const optionsOf = (plugins: readonly unknown[]) => plugins.flatMap((plugin) => (Array.isArray(plugin) ? [plugin[1]] : []));

test("both strikethroughs that parse ~ (remark-gfm's and the CJK plugin's) run without single tildes", () => {
  // Found by name and by key: an upstream rename would leave `25~30，31~35` struck again, so it fails here first.
  assert.deepEqual(optionsOf(cjkPlugin.remarkPluginsAfter), [{ singleTilde: false }]);
  assert.equal(cjkPlugin.remarkPluginsAfter.length, 2);
  assert.ok(optionsOf(remarkDefaults).some((options) => (options as { singleTilde?: boolean }).singleTilde === false));
});

test("a stand-in space goes beside an emphasis mark CommonMark would not take in Chinese, and only there", async () => {
  const { cjkEmphasisSpacing, remarkStripCjkSpacing } = await import("../apps/desktop/src/markdownCjk.ts");
  const s = "\u2006";
  assert.equal(cjkEmphasisSpacing("读**《算法之美》**里"), `读${s}**《算法之美》**${s}里`);
  assert.equal(cjkEmphasisSpacing("**注意：**这个"), `**注意：**${s}这个`);
  assert.equal(cjkEmphasisSpacing("看*《斜体》*里，把~~「旧」~~改"), `看${s}*《斜体》*${s}里，把${s}~~「旧」~~${s}改`);
  // Still streaming: the opening mark is spaced, so the completion closes it.
  assert.equal(cjkEmphasisSpacing("读**《算法"), `读${s}**《算法`);
  // Already fine, no CJK beside it, a single ~, code: as written.
  for (const kept of [
    "a **b** c 中文",
    "中文**English**中文",
    "English *(note)* 中文",
    "25~30，31~35",
    "`读**《不动》**里`",
    "```\n读**《不动》**里\n```",
    "x ** 2 和",
  ]) {
    assert.equal(cjkEmphasisSpacing(kept), kept);
  }
  const tree = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          { type: "text", value: `读${s}` },
          { type: "strong", children: [{ type: "text", value: "《书》" }] },
          { type: "text", value: `${s}里` },
        ],
      },
    ],
  };
  remarkStripCjkSpacing()(tree);
  assert.deepEqual(JSON.stringify(tree).includes(s), false);
});
