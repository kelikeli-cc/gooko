// Everything of one person's that is worth keeping, as the files of one archive (src/export/zip.ts writes it): their
// conversations as Markdown to read and as JSON to process, the files in them, and what their assistants and projects
// are and remember. What gives access to something (saved secrets, sign-ins, device tokens, integrations, a project's
// environment) is never read here: only what is named below goes in.
import { constants } from "node:fs";
import { type FileHandle, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { assistantDir, listAssistants, readAssistant, sharedDir, userFile } from "../assistant.ts";
import { projectEntries } from "../entry-projection.ts";
import { blobPath } from "../files/blobs.ts";
import { type ExportedFile, queryPersonFiles } from "../files/store.ts";
import { safeFileName } from "../files/types.ts";
import { readIdentity } from "../gooko/identity.ts";
import type { GookoHome } from "../home.ts";
import type { Localizer } from "../local-text.ts";
import { personGookoDir } from "../people.ts";
import { loadProjects, projectNotesPath } from "../projects.ts";
import type { ProjectedEntry } from "../protocol.ts";
import { parseAssistantConversationId } from "../shared/conversation-ids.ts";
import { fileNameFor, filePreviewKind } from "../shared/file-preview.ts";
import { safeSlice } from "../shared/message-format.ts";
import type { ConversationRow, Store } from "../store.ts";
import { calendarDay, personTimeZone } from "../time-zone.ts";
import { Transcript, type TranscriptOptions } from "./markdown.ts";
import type { ZipFile } from "./zip.ts";

export interface ExportOptions {
  readonly home: GookoHome;
  readonly store: Store;
  readonly userId: string;
  /** Whether the pictures and files in the conversations go in as well. */
  readonly withFiles: boolean;
  readonly say: Localizer;
  /** Asked again and again while the archive is written: throws once the device may no longer have it. */
  readonly check: () => void;
}

/** Read and projected at once; the server answers others between two of them. */
const ENTRIES_AT_ONCE = 50;
const MAX_NAME_CHARS = 80;
/** Kinds of files that get smaller; pictures, videos, PDF and office files are compressed already. */
const COMPRESSIBLE = new Set(["text", "markdown", "table", "svg", "web"]);

export async function* exportedFiles(options: ExportOptions): AsyncGenerator<ZipFile, void, undefined> {
  const { home, store, userId, say, withFiles } = options;
  const name = namer();
  yield { name: "README.md", content: readme(say, withFiles) };

  const files = new Map<string, ExportedFile & { readonly path: string }>();
  if (withFiles) {
    for (const file of queryPersonFiles(store.files.db, userId)) {
      files.set(file.id, { ...file, path: `files/${file.id.slice(0, 12)}-${safeName(fileNameFor(file.name, file.mediaType))}` });
    }
  }

  const projects = loadProjects(home).filter((p) => p.userId === userId);
  const projectTitle = new Map(projects.map((p) => [p.id, p.title]));
  const zone = personTimeZone(store, userId);
  const clock = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: zone });
  const transcripts: Omit<TranscriptOptions, "names"> = {
    time: (at) => clock.format(at),
    // Every transcript is two folders deep.
    linkTo: (file) => (files.has(file.id) ? `../../${files.get(file.id)!.path}` : undefined),
  };
  const person = store.accounts.user(userId)?.name ?? "";
  const speaker = speakers(home, userId);

  const index: unknown[] = [];
  for (const row of store.listConversations()) {
    if (row.userId !== userId || store.lastSeq(row.id) === 0) continue;
    const assistant = speaker(row);
    const project = row.project ? (projectTitle.get(row.project) ?? row.project) : undefined;
    const names = { person, assistant, notice: say("Notice", "通知"), stopped: say("Stopped", "已停止") };
    const day = calendarDay(row.createdAt, zone);
    const written: string[] = [];
    // A long-lived chat goes on for years: a file a month. A task or a scheduled run is one piece of work, one file.
    const longLived = row.kind === "main" || row.kind === "assistant";
    let month = day.slice(0, 7);
    const monthOf = (entry: ProjectedEntry) => {
      if (entry.timestamp !== undefined) month = calendarDay(entry.timestamp, zone).slice(0, 7);
      return month;
    };
    for await (const part of inGroups(entriesOf(options, row.id), longLived ? monthOf : () => "")) {
      const title = longLived ? `${assistant} · ${part.key}` : row.title;
      const path = longLived
        ? name(`chats/${safeName(assistant)}`, part.key, ".md")
        : row.kind === "run"
          ? name(`scheduled/${safeName(row.title)}`, clock.format(row.createdAt).replace(":", "."), ".md")
          : name(`tasks/${safeName(project ?? say("No project", "不在项目里"))}`, `${day} ${row.title}`, ".md");
      written.push(path);
      yield { name: path, modifiedAt: row.lastActivityAt ?? row.createdAt, content: markdown(title, part.items, { ...transcripts, names }) };
    }
    const messages = `data/conversations/${row.id}.jsonl`;
    yield { name: messages, modifiedAt: row.lastActivityAt ?? row.createdAt, content: jsonLines(entriesOf(options, row.id)) };
    const task = row.kind === "session" ? store.tasks.get(row.id) : undefined;
    index.push({
      id: row.id,
      kind: row.kind,
      title: row.title,
      assistant,
      project,
      branch: row.branch ?? undefined,
      createdAt: iso(row.createdAt),
      lastActivityAt: iso(row.lastActivityAt),
      archived: row.status === "archived",
      ...(task && {
        summary: task.summary || undefined,
        doneAt: iso(task.doneAt),
        doneNote: task.doneNote ?? undefined,
        laterUntil: iso(task.parkUntil),
        laterNote: task.parkNote ?? undefined,
      }),
      transcripts: written,
      messages,
    });
  }
  yield json("data/conversations.json", index);
  yield json(
    "data/scheduled-tasks.json",
    store
      .listSchedules()
      .filter((s) => s.userId === userId)
      .map(({ userId: _, missingSecrets: _missing, upcoming: _upcoming, ...schedule }) => schedule),
  );
  yield json(
    "data/suggestions.json",
    store.suggestions.waiting(userId).map((s) => ({
      title: s.title,
      why: s.why,
      noticed: s.noticed,
      plan: s.plan,
      link: s.sourceLink ?? undefined,
      createdAt: iso(s.createdAt),
    })),
  );

  yield* fileAt(userFile(home, userId), "about-you.md");
  yield* assistantHome(personGookoDir(home, userId), name("assistants", readIdentity(home, userId).name));
  for (const a of listAssistants(home).filter((assistant) => assistant.userId === userId)) {
    const folder = name("assistants", a.name);
    yield json(`${folder}/assistant.json`, { name: a.name, description: a.description, model: a.model, thinking: a.thinking, createdAt: iso(a.createdAt) });
    yield* assistantHome(assistantDir(home, userId, a.id), folder);
  }
  yield* folderAt(join(sharedDir(home), "skills"), "shared-skills");
  for (const p of projects) {
    const folder = name("projects", p.title);
    // Its environment (`env`) may hold keys: left out, like the scripts it goes to.
    yield json(`${folder}/project.json`, {
      title: p.title,
      folders: p.folders.map((f) => ({ path: f.path, base: f.base, worktree: f.defaultWorktree })),
      instructions: p.instructions,
    });
    yield* fileAt(projectNotesPath(home, p.id), `${folder}/notes.md`);
  }

  const kept: unknown[] = [];
  for (const file of files.values()) {
    options.check();
    const stored = fileAt(blobPath(home, file.id), file.path, {
      modifiedAt: file.createdAt,
      compress: COMPRESSIBLE.has(filePreviewKind(file.path, file.mediaType)),
    });
    for await (const entry of stored) {
      yield entry;
      kept.push({ id: file.id, name: file.name, mediaType: file.mediaType, size: file.size, path: file.path });
    }
  }
  if (withFiles) yield json("data/files.json", kept);
}

/** Who answers in a conversation: the assistant it is with, or the one whose list the work is on. */
function speakers(home: GookoHome, userId: string): (row: ConversationRow) => string {
  const own = readIdentity(home, userId).name;
  return (row) => {
    const slug = parseAssistantConversationId(row.kind === "assistant" ? row.id : row.ownerConversation)?.slug;
    if (!slug) return own;
    return readAssistant(home, userId, slug)?.name ?? (row.kind === "assistant" ? row.title : own);
  };
}

/** What a conversation holds as the apps show it, oldest first, up to where it was when this began. */
async function* entriesOf({ home, store, check }: ExportOptions, conversationId: string): AsyncGenerator<ProjectedEntry, void, undefined> {
  const last = store.lastSeq(conversationId);
  let after = 0;
  while (after < last) {
    check();
    // A page of steps writes little, and what is written at once is all that would let others in between.
    await setImmediate();
    const rows = store.entriesAfter(conversationId, after, ENTRIES_AT_ONCE);
    if (rows.length === 0) return;
    after = rows.at(-1)!.seq;
    for (const entry of projectEntries(home, store, conversationId, rows)) if (entry.kind !== "hidden") yield entry;
  }
}

async function* markdown(title: string, entries: AsyncIterable<ProjectedEntry>, options: TranscriptOptions): AsyncGenerator<string, void, undefined> {
  const transcript = new Transcript(options);
  yield `# ${title.replace(/\s+/g, " ").trim()}\n\n`;
  for await (const entry of entries) yield transcript.add(entry);
}

async function* jsonLines(items: AsyncIterable<unknown>): AsyncGenerator<string, void, undefined> {
  for await (const item of items) yield `${JSON.stringify(item)}\n`;
}

/** Neighbours with the same key as one group. A group is read to its end before the next one is asked for. */
async function* inGroups<T>(items: AsyncIterable<T>, keyOf: (item: T) => string): AsyncGenerator<{ key: string; items: AsyncIterable<T> }, void, undefined> {
  const source = items[Symbol.asyncIterator]();
  try {
    let next = await source.next();
    while (!next.done) {
      const key = keyOf(next.value);
      const group = async function* () {
        while (!next.done && keyOf(next.value) === key) {
          yield next.value;
          next = await source.next();
        }
      };
      yield { key, items: group() };
    }
  } finally {
    await source.return?.();
  }
}

async function* assistantHome(dir: string, folder: string): AsyncGenerator<ZipFile, void, undefined> {
  for (const file of ["SOUL.md", "AGENTS.md"]) yield* fileAt(join(dir, file), `${folder}/${file}`);
  for (const sub of ["memory", "skills"]) yield* folderAt(join(dir, sub), `${folder}/${sub}`);
}

/** The files in a folder, but nothing hidden (`.git`, `.env`) and nothing a link leads to. */
async function* folderAt(dir: string, folder: string): AsyncGenerator<ZipFile, void, undefined> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) yield* folderAt(join(dir, entry.name), `${folder}/${entry.name}`);
    else if (entry.isFile()) yield* fileAt(join(dir, entry.name), `${folder}/${entry.name}`);
  }
}

/** One file, or nothing when it is not there. */
async function* fileAt(path: string, name: string, extra: Pick<ZipFile, "modifiedAt" | "compress"> = {}): AsyncGenerator<ZipFile, void, undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (stat.isFile()) yield { name, modifiedAt: stat.mtimeMs, ...extra, content: handle.createReadStream({ autoClose: false }) };
  } catch (error) {
    // Gone, or a link: left out. Any other failure ends the export, so a broken archive is never taken for a whole one.
    if (!["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  } finally {
    await handle?.close();
  }
}

const json = (name: string, value: unknown): ZipFile => ({ name, content: `${JSON.stringify(value, null, 2)}\n` });

const iso = (at: number | null | undefined): string | undefined => (at ? new Date(at).toISOString() : undefined);

/** One part of a path that every system takes. */
function safeName(text: string): string {
  const plain = text
    .replace(/[<>:"/\\|?*\s\p{Cc}]+/gu, " ")
    .trim()
    .replace(/^\.+/, "");
  if (plain.length <= MAX_NAME_CHARS) return safeFileName(plain || "untitled").replace(/[. ]+$/, "");
  const extension = /\.[a-z0-9]{1,8}$/i.exec(plain)?.[0] ?? "";
  return safeFileName(`${safeSlice(plain, 0, MAX_NAME_CHARS).trim()}${extension}`).replace(/[. ]+$/, "");
}

/** Gives out paths, none twice: `Fix login.md`, `Fix login (2).md`. A Mac takes `a` and `A` for one name. */
function namer(): (folder: string, title: string, extension?: string) => string {
  const taken = new Set<string>();
  return (folder, title, extension = "") => {
    const stem = `${folder}/${safeName(title)}`;
    for (let n = 1; ; n += 1) {
      const path = `${stem}${n === 1 ? "" : ` (${n})`}${extension}`;
      if (taken.has(path.toLowerCase())) continue;
      taken.add(path.toLowerCase());
      return path;
    }
  };
}

function readme(say: Localizer, withFiles: boolean): string {
  const lines = [
    say("# Your Gooko data", "# 你的 Gooko 数据"),
    "",
    say(
      "This holds private conversations and files. Keep it somewhere safe, and look through it before you share it.",
      "这里有私人的对话和文件，请放在安全的地方，分享前先看一遍",
    ),
    "",
    say("To read, in any Markdown app:", "给人看的（任何 Markdown 应用都能打开）："),
    "",
    say("- `chats/`: the chats with your assistants, a file a month", "- `chats/`：和助手的对话，每月一个文件"),
    say("- `tasks/`: your tasks, by project", "- `tasks/`：任务，按项目分"),
    say("- `scheduled/`: what your scheduled tasks did", "- `scheduled/`：定时任务的运行记录"),
    ...(withFiles ? [say("- `files/`: the pictures and files in the conversations", "- `files/`：对话里的图片和文件")] : []),
    say("- `about-you.md`: what your assistants know about you", "- `about-you.md`：助手对你的了解"),
    say("- `assistants/`: their personalities, memory and skills", "- `assistants/`：助手的性格、记忆和技能"),
    say("- `shared-skills/`: the skills everyone here shares", "- `shared-skills/`：大家共用的技能"),
    say("- `projects/`: your projects and their notes", "- `projects/`：项目和项目笔记"),
    "",
    say("To process with a program, in `data/`:", "给程序处理的，在 `data/` 里："),
    "",
    say("- `conversations.json`: every conversation and where its files are", "- `conversations.json`：所有对话，以及对应的文件位置"),
    say(
      "- `conversations/<id>.jsonl`: everything in one conversation, an entry a line, tool results included. Very long tool inputs are shortened",
      "- `conversations/<id>.jsonl`：一个对话的全部内容，每行一条，包括工具的结果。特别长的工具输入会截短",
    ),
    ...(withFiles ? [say("- `files.json`: the files, by the id the conversations use", "- `files.json`：文件列表，用对话里的 id 对应")] : []),
    say("- `scheduled-tasks.json` and `suggestions.json`", "- `scheduled-tasks.json` 和 `suggestions.json`：定时任务和待定的建议"),
    "",
    say(
      "Not included: saved secrets, sign-ins, paired devices, integrations, project environment variables and scripts, the code in your projects, and other files your assistants keep in their folders.",
      "不包括：保存的密钥、登录信息、已配对的设备、应用集成、项目的环境变量和脚本、项目里的代码，以及助手文件夹里的其他文件",
    ),
    "",
  ];
  return lines.join("\n");
}
