// Conversations from before pi-durable: `old/*.jsonl` are session files a Pi child wrote (the lab's own paths as
// placeholders). Gooko goes on with them as if nothing had changed: every message with its id, place and time, and to
// the model a request that continues the last one.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { conversationSessionDir } from "../../src/home.ts";
import { idle, shown } from "./control.ts";
import { REPO, type Stage, scenario } from "./parity.ts";
import { killAgent } from "./work.ts";

/** A session whose Pi process wrote `old/<name>.jsonl`; what the file holds. */
async function old(lab: Stage, name: string): Promise<{ id: string; file: string; text: string }> {
  const id = await lab.session();
  const { cwd } = lab.store.conversation(id)!;
  const places = { "<cwd>": cwd, "<repo>": REPO, "<root>": lab.root, "<owner>": lab.owner, "<session>": id };
  const template = readFileSync(fileURLToPath(new URL(`old/${name}.jsonl`, import.meta.url)), "utf8");
  const text = Object.entries(places).reduce((out, [mark, value]) => out.replaceAll(mark, value), template);
  const file = join(conversationSessionDir(lab.home, id), "2026-01-01T00-00-00-000Z_old.jsonl");
  writeFileSync(file, text);
  lab.store.setSessionFile(id, file);
  return { id, file, text };
}

const next = async (lab: Stage, id: string, message: string) => {
  await lab.settles(id, () => lab.send(id, { type: "prompt", message }));
  await idle(lab, id);
};

/** The stored messages by place and id: an app's cache is keyed by them. */
const places = (lab: Stage, id: string) => lab.host.history(id, Number.MAX_SAFE_INTEGER, 200).map((entry) => `${entry.seq} ${entry.id}`);

for (const name of ["worked", "compacted"]) {
  scenario(`old-session/${name}`, { without: ["live"] }, async (lab) => {
    const { id, file, text } = await old(lab, name);
    await next(lab, id, "still there?");
    const ids = new Set(
      text
        .trim()
        .split("\n")
        .map((line) => (JSON.parse(line) as { id: string }).id),
    );
    const before = places(lab, id);
    assert.ok(before.filter((place) => ids.has(place.split(" ")[1]!)).length > 10, "messages keep their ids");
    assert.ok(existsSync(file) && readFileSync(file, "utf8").startsWith(text), "nothing in the old file is lost");
    // And once more from what is stored now.
    await killAgent(lab, id);
    await next(lab, id, "and now?");
    assert.deepEqual(places(lab, id).slice(0, before.length), before);
    lab.note("what the person sees", shown(lab, id));
  });
}

// Its reminder, its context and its summary are those of the conversation it was.
scenario("old-session/goes-on-to-compact", { timeout: 240_000, without: ["live"] }, async (lab) => {
  const { id } = await old(lab, "compacted");
  const LONG = "lorem ipsum dolor sit amet ".repeat(1500);
  for (const tag of ["DELTA", "ECHO", "FOXTROT"]) await next(lab, id, `${tag} ${LONG}`);
  lab.plan(id, [undefined, { text: ["## Goal", "\nLAB-SUMMARY both parts"], gapMs: 400 }]);
  lab.api.inflateNext = 400_000;
  await next(lab, id, "and one more");
  await lab.quiet();
  await next(lab, id, "what is open?");
  const sent = JSON.stringify(lab.requests(id).at(-1)?.body.messages);
  assert.ok(sent.includes("LAB-SUMMARY both parts") && !sent.includes("DELTA"));
});
