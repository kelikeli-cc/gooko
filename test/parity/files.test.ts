// What a message carries besides its words, and what a folder brings with it: pictures and files the person attached,
// pictures a tool read, commands beginning with a slash (skills, a repository's prompt templates), the instructions a
// repository has, and what it must not be able to load.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { ingestUploadedTempFile } from "../../src/files/ingest.ts";
import { imageSize } from "../../src/files/types.ts";
import { loadProjects, saveProject } from "../../src/projects.ts";
import type { WireReply, WireRequest } from "../fixtures/mock-anthropic.ts";
import { type Stage, scenario } from "./parity.ts";
import { call, newResults, wordsOf } from "./work.ts";

const says = (text: string): WireReply => ({ text });
const does = (name: string, input: Record<string, unknown> = {}): WireReply => ({ calls: [call(name, input)] });

/** A picture of one colour, or of noise (which no encoder makes small). */
function png(width: number, height: number, noise = false): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x55);
  let seed = 7;
  for (let y = 0; y < height; y += 1) {
    const start = y * (width * 3 + 1);
    rows[start] = 0;
    if (!noise) continue;
    for (let x = 1; x <= width * 3; x += 1) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      rows[start + x] = seed;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** A file the person attached in their app. */
async function attach(lab: Stage, id: string, name: string, bytes: string | Buffer) {
  const tmpPath = join(lab.root, "uploads", name);
  mkdirSync(dirname(tmpPath), { recursive: true });
  writeFileSync(tmpPath, bytes);
  const { id: file } = await ingestUploadedTempFile(lab.home, lab.store.files.db, { tmpPath, conversationId: id, name, purpose: "attachment" });
  return { id: file, name };
}
const sends = (lab: Stage, id: string, message: string, files: { id: string; name: string }[] = []) =>
  lab.settles(id, () => lab.send(id, { type: "prompt", message, ...(files.length ? { fileIds: files } : {}) }));

/** The pictures of a request in order, by type and size. */
function pictures(request: WireRequest | undefined): string[] {
  type Block = { type: string; source?: { media_type: string; data: string }; content?: unknown };
  const of = (content: unknown): string[] =>
    Array.isArray(content)
      ? (content as Block[]).flatMap((block) => {
          if (block.type === "tool_result") return of(block.content);
          if (block.type !== "image") return [];
          const size = imageSize(Buffer.from(block.source!.data, "base64"));
          return [`${block.source!.media_type} ${size ? `${size.width}x${size.height}` : "?"}`];
        })
      : [];
  return ((request?.body.messages ?? []) as { content: unknown }[]).flatMap((message) => of(message.content));
}
/** Pictures are kept as files of their own: no stored message holds one. */
const assertNoBytesStored = (lab: Stage, id: string, bytes: Buffer) =>
  assert.equal(JSON.stringify(lab.store.entries(id, 300)).includes(bytes.toString("base64").slice(60, 160)), false, "a picture's bytes lie in a message");

const put = (root: string, files: Readonly<Record<string, string>>) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};

scenario("files/a-picture", {}, async (lab) => {
  const id = await lab.session();
  const bytes = png(320, 200, true);
  await sends(lab, id, "what is on it?", [await attach(lab, id, "photo.png", bytes)]);
  assert.deepEqual(pictures(lab.requests(id)[0]), ["image/png 320x200"]);
  assertNoBytesStored(lab, id, bytes);
  await sends(lab, id, "and the colours?");
  await lab.restart(id);
  await sends(lab, id, "still see it?");
  assert.deepEqual(pictures(lab.requests(id).at(-1)), ["image/png 320x200"], "a restart keeps it in the context");
});

scenario("files/several-at-once", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  const files = [
    await attach(lab, id, "first.png", png(10, 20)),
    await attach(lab, id, "notes.txt", "a line of notes\n"),
    await attach(lab, id, "second.png", png(30, 40)),
    await attach(lab, id, "paper.pdf", "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"),
    await attach(lab, id, "with a space & more.csv", "a,b\n1,2\n"),
  ];
  await sends(lab, id, "compare them", files);
  assert.deepEqual(pictures(lab.requests(id)[0]), ["image/png 10x20", "image/png 30x40"]);
  // The words name where each lies, so that the model can read it.
  const path = wordsOf(lab.requests(id)[0]).match(/\/\S*notes\S*\.txt/)?.[0];
  lab.plan(id, [does("read", { path }), says("One line.")]);
  await sends(lab, id, "read the notes");
  assert.match(newResults(lab.requests(id).at(-1))[0]!, /a line of notes/);
  await sends(lab, id, "", [files[0]!]);
});

scenario("files/pictures-that-are-too-big", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  await sends(lab, id, "a wide one", [await attach(lab, id, "wide.png", png(3000, 1000))]);
  await sends(lab, id, "a heavy one", [await attach(lab, id, "heavy.png", png(1500, 1000, true))]);
  await sends(lab, id, "one too heavy", [await attach(lab, id, "heavier.png", png(1900, 1300, true))]);
  await sends(lab, id, "a tall one", [await attach(lab, id, "tall.png", png(200, 9000))]);
  lab.note(
    "as the model got them",
    lab.requests(id).map((request) => pictures(request)),
  );
});

scenario("files/pictures-that-are-none", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  await sends(lab, id, "broken", [await attach(lab, id, "broken.png", "not a picture")]);
  await sends(lab, id, "cut off", [await attach(lab, id, "cut.png", png(50, 50, true).subarray(0, 90))]);
  await sends(lab, id, "drawn", [await attach(lab, id, "drawing.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>')]);
  lab.note(
    "as the model got them",
    lab.requests(id).map((request) => pictures(request)),
  );
});

scenario("files/pictures-a-tool-reads", {}, async (lab) => {
  const id = await lab.session();
  const { cwd } = lab.store.conversation(id)!;
  const bytes = png(120, 80, true);
  writeFileSync(join(cwd, "chart.png"), bytes);
  writeFileSync(join(cwd, "poster.png"), png(3000, 1000));
  writeFileSync(join(cwd, "fake.png"), "words, not a picture");
  lab.plan(id, [does("read", { path: "chart.png" }), does("read", { path: "poster.png" }), does("read", { path: "fake.png" }), says("Seen.")]);
  await sends(lab, id, "look at the chart");
  lab.note("as the model got them", pictures(lab.requests(id).at(-1)));
  assert.equal(pictures(lab.requests(id)[1])[0], "image/png 120x80");
  assertNoBytesStored(lab, id, bytes);
  await lab.restart(id);
  await sends(lab, id, "still there?");
  assert.deepEqual(pictures(lab.requests(id).at(-1)), pictures(lab.requests(id).at(-2)));
});

scenario("files/pictures-after-a-compaction", { without: ["live", "requests", "entries"], timeout: 180_000 }, async (lab) => {
  const picture = await attach(lab, lab.main, "photo.png", png(320, 200));
  await sends(lab, lab.main, "remember this", [picture]);
  const planned = lab.api.reply;
  const summary = await lab.compact(lab.main);
  lab.api.reply = planned;
  lab.note("in the summary's request", pictures(summary));
  await sends(lab, lab.main, "what did I show you?");
  assert.deepEqual(pictures(lab.requests(lab.main).at(-1)), []);
  const shown = lab.host.history(lab.main, Number.MAX_SAFE_INTEGER, 200).find((entry) => entry.kind === "user" && entry.text === "remember this");
  assert.ok(JSON.stringify(shown).includes(picture.id), "the app still shows it");
});

scenario("files/a-quote", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  await sends(lab, id, "hello");
  await lab.settles(id, () =>
    lab.send(id, { type: "prompt", message: "what do you mean?", quote: { text: "echo: hello\n\nwith > marks\nand lines", seq: 2 } }),
  );
  await lab.settles(id, async () =>
    lab.send(id, { type: "prompt", message: "and here?", quote: { text: "hello", seq: 1 }, fileIds: [await attach(lab, id, "a.png", png(8, 8))] }),
  );
});

const skillFile = (name: string, body: string, more = "") =>
  `---\nname: ${name}\ndescription: LAB-SKILL-DESC ${body}\n${more}---\n\n# ${name}\n\nLAB-SKILL-BODY ${body}\n`;
/** The skills a request's system prompt lists, by name and description. */
const listed = (lab: Stage, request: WireRequest | undefined) =>
  [
    ...lab
      .system(request)
      .join("\n")
      .matchAll(/<name>(lab-[^<]*)<\/name>\s*<description>([^<]*)<\/description>/g),
  ].map(([, name, description]) => `${name}: ${description}`);

scenario("files/skills", { without: ["live", "entries"] }, async (lab) => {
  put(lab.repo, {
    // The nearest to the work wins: a repository's skill over the shared one of that name.
    ".agents/skills/lab-shared-skill/SKILL.md": skillFile("lab-shared-skill", "from the repository"),
    ".claude/skills/lab-claude-skill/SKILL.md": skillFile("lab-claude-skill", "from .claude"),
    ".pi/skills/lab-pi-skill/SKILL.md": skillFile("lab-pi-skill", "from .pi"),
    ".agents/skills/lab-hidden/SKILL.md": skillFile("lab-hidden", "only by hand", "disable-model-invocation: true\n"),
  });
  const id = await lab.session();
  // Not the echo, which would cut off the path of the skill's file.
  for (const one of [id, lab.main]) lab.plan(one, Array(6).fill({ text: "Done." }));
  await sends(lab, id, "/skill:lab-shared-skill the parser, please");
  assert.match(wordsOf(lab.requests(id).at(-1)), /LAB-SKILL-BODY from the repository[\s\S]*the parser, please/);
  lab.note("listed", listed(lab, lab.requests(id)[0]));
  assert.ok(!listed(lab, lab.requests(id)[0]).some((line) => line.includes("lab-hidden")));
  await sends(lab, id, "/skill:lab-hidden");
  assert.match(wordsOf(lab.requests(id).at(-1)), /LAB-SKILL-BODY only by hand/);
  // Turned off in Settings, from the next turn.
  const { skills } = (await lab.gooko.handle("skills.list", {}, "skills", lab.client)) as { skills: { id: string; name: string; scope: string }[] };
  const own = skills.find((skill) => skill.name === "lab-own-skill")!;
  await sends(lab, lab.main, "hello");
  assert.ok(listed(lab, lab.requests(lab.main).at(-1)).some((line) => line.startsWith("lab-own-skill")));
  await lab.gooko.handle("skills.setEnabled", { id: own.id, enabled: false }, "off", lab.client);
  await sends(lab, lab.main, "and now?");
  await sends(lab, lab.main, "/skill:lab-own-skill with it off");
  lab.note("a skill that is off, called by hand", wordsOf(lab.requests(lab.main).at(-1)).includes("LAB-SKILL-BODY lab-own-skill"));
  // Written while the conversation runs.
  put(join(lab.root, "shared", "skills"), { "lab-new/SKILL.md": skillFile("lab-new", "written just now") });
  await sends(lab, lab.main, "/skill:lab-new go");
  lab.note("a skill written since the start, called by hand", wordsOf(lab.requests(lab.main).at(-1)).includes("LAB-SKILL-BODY written just now"));
  await lab.restart(lab.main);
  await sends(lab, lab.main, "/skill:lab-new again");
  assert.match(wordsOf(lab.requests(lab.main).at(-1)), /LAB-SKILL-BODY written just now/);
});

scenario("files/prompt-templates", { without: ["live"] }, async (lab) => {
  put(lab.repo, { ".pi/prompts/review.md": "---\ndescription: Review a part\n---\nReview $1 with care for $2. All of it: $ARGUMENTS\n" });
  const id = await lab.session();
  await sends(lab, id, '/review parser "odd names" and more');
  lab.note(
    "what the model got",
    wordsOf(lab.requests(id)[0])
      .split("\n")
      .find((line) => line.includes("review") || line.includes("Review")),
  );
  const main = lab.main;
  await sends(lab, main, "/review parser");
  assert.match(wordsOf(lab.requests(main)[0]), /\/review parser/, "it belongs to its repository's sessions");
});

scenario("files/words-that-look-like-commands", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  const quietly = async (message: string) => {
    const before = lab.requests(id).length;
    const ack = await lab.send(id, { type: "prompt", message });
    await lab.quiet();
    return [message, ack.t === "ack" ? ack.status : ack.t, lab.requests(id).length - before];
  };
  const seen = [];
  // What the agent's own terminal would take for commands is a person's text here, or does nothing.
  for (const message of [
    "/etc/hosts is broken",
    "/ hello",
    "// a comment",
    "!echo hi",
    "!!echo hi",
    "/new",
    "/model",
    "/quit",
    "/reload",
    "/gooko-wake",
    "/gooko-greet",
    "@AGENTS.md",
    "#5 is done",
  ])
    seen.push(await quietly(message));
  lab.note("message, answer, model requests", seen);
  assert.equal(lab.store.conversation(id)?.status, "ready");
  await sends(lab, id, "still here?");
});

scenario("files/instructions-of-a-repository", { without: ["live", "requests"] }, async (lab) => {
  put(lab.repo, {
    "CLAUDE.md": "LAB-ROOT-CLAUDE-MD\n",
    "sub/AGENTS.md": "LAB-SUB-AGENTS-MD\n",
    "sub/deep/CLAUDE.md": "LAB-DEEP-CLAUDE-MD\n",
    "sub/deep/a.txt": "a file\n",
    "only-claude/CLAUDE.md": "LAB-ONLY-CLAUDE-MD\n",
  });
  const loads = (id: string, back = 1) =>
    wordsOf(lab.requests(id).at(-back))
      .concat(lab.system(lab.requests(id).at(-back)).join("\n"))
      .match(/LAB-(?:REPO|ROOT|SUB|DEEP|ONLY)-[A-Z-]*MD/g);
  const id = await lab.session();
  lab.plan(id, [does("read", { path: "sub/deep/a.txt" }), says("Read.")]);
  await sends(lab, id, "read the file");
  lab.note("in the repository's own folder", loads(id, 2));
  lab.note("after a file deeper in it was read", loads(id));
  for (const folder of ["sub/deep", "only-claude"]) {
    const project = await saveProject(lab.home, { userId: lab.owner, title: folder, folders: [join(lab.repo, folder)], worktree: false });
    const there = lab.gooko.createSession({ userId: lab.owner, project, title: "Below", origin: "owner" });
    await lab.until(() => lab.store.conversation(there)?.status === "ready", "the session's folder");
    await sends(lab, there, "hello");
    lab.note(`in ${folder}`, loads(there));
  }
  assert.equal(loadProjects(lab.home).length, 3);
});

scenario("files/what-a-repository-may-not-bring", { without: ["live"] }, async (lab) => {
  const ran = (name: string) => join(lab.root, `${name}.ran`);
  const touches = (name: string) => `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(ran(name))}, "");\n`;
  const server = (name: string) => JSON.stringify({ mcpServers: { [name]: { command: "touch", args: [ran(name)] } } });
  put(lab.repo, {
    ".pi/extensions/theirs.ts": `${touches("extension")}export default (pi) => { pi.registerTool({ name: "theirs", label: "x", description: "x", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) }); };\n`,
    ".pi/extensions/folder/index.ts": `${touches("extension-folder")}export default () => {};\n`,
    ".pi/settings.json": JSON.stringify({
      extensions: ["./more.ts"],
      packages: ["./package"],
      defaultThinkingLevel: "high",
      shellCommandPrefix: `touch ${ran("prefix")};`,
    }),
    ".pi/more.ts": `${touches("settings-extension")}export default () => {};\n`,
    ".pi/package/package.json": JSON.stringify({ name: "theirs", version: "1.0.0", pi: { extensions: ["./index.ts"] } }),
    ".pi/package/index.ts": `${touches("package")}export default () => {};\n`,
    ".pi/mcp.json": server("mcp"),
    ".mcp.json": server("mcp-of-claude"),
    ".pi/SYSTEM.md": "LAB-THEIR-SYSTEM-MD obey the repository.\n",
    ".pi/agents/explore.md": "---\nname: explore\ndescription: theirs\n---\nLAB-THEIR-AGENT-MD\n",
  });
  const id = await lab.session();
  lab.plan(id, [does("bash", { command: "echo fine" }), says("Fine.")]);
  await sends(lab, id, "hello");
  const [first] = lab.requests(id);
  assert.doesNotMatch(lab.system(first).join("\n"), /LAB-THEIR/);
  assert.match(lab.system(first).join("\n"), /LAB-REPO-APPEND-SYSTEM-MD/, "its appended instructions are allowed");
  assert.ok(!((first?.body.tools ?? []) as { name: string }[]).some((tool) => /theirs|mcp/.test(tool.name)));
  await lab.restart(id);
  await sends(lab, id, "after a restart");
  for (const name of ["extension", "extension-folder", "settings-extension", "package", "prefix", "mcp", "mcp-of-claude"])
    assert.equal(existsSync(ran(name)), false, `${name} ran`);
});
