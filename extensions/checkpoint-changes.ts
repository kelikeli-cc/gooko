// A checkpoint is brought up to date by its changes, not by writing it anew: a model that copies out a hundred lines
// leaves some of them out without a word, and takes longer over it. What it does not mention stays as it is, and what
// goes is named (docs/memory.md).
const SECTIONS = ["Open", "Unanswered", "Settled", "Standing", "Reference", "Current turn", "To remember"] as const;
type Section = (typeof SECTIONS)[number];

interface Item {
  section: Section;
  text: string;
}

const isSection = (name: string): name is Section => (SECTIONS as readonly string[]).includes(name);
const asLine = (text: string) => `- ${text.trim().replace(/^-\s+/, "")}`;

/** The lines of a checkpoint in order, each with what is indented under it; undefined when it has other headings than ours. */
function itemsOf(checkpoint: string): Item[] | undefined {
  const items: Item[] = [];
  let section: Section | undefined;
  for (const line of checkpoint.split("\n")) {
    const heading = /^#{1,6}\s+(.+?)\s*$/.exec(line)?.[1];
    if (heading !== undefined) {
      if (!isSection(heading)) return undefined;
      section = heading;
    } else if (!line.trim() || /^(- )?\(none\)$/.test(line.trim())) continue;
    else if (!section) return undefined;
    else if (/^\s/.test(line) && items.at(-1)?.section === section) items.at(-1)!.text += `\n${line}`;
    else items.push({ section, text: line });
  }
  return section ? items : undefined;
}

const write = (items: readonly Item[]) =>
  SECTIONS.flatMap((section) => {
    const lines = items.filter((item) => item.section === section).map((item) => item.text);
    if (lines.length === 0 && (section === "Current turn" || section === "To remember")) return [];
    return [`## ${section}\n${lines.join("\n") || "(none)"}`];
  }).join("\n\n");

/** The checkpoint with its lines numbered, for the request; undefined when it cannot be changed line by line. */
export function numbered(checkpoint: string): string | undefined {
  const items = itemsOf(checkpoint);
  return items && write(items.map((item, index) => ({ ...item, text: `[${index + 1}] ${item.text}` })));
}

/** For a checkpoint from before there was the heading Unanswered. */
const NOT_SORTED =
  "The previous checkpoint has nothing under Unanswered because it was written before there was that heading. Its Open may hold many such lines: go through Open line by line, and write a `MOVE` for every one that by the rules above belongs under Unanswered or Settled.";

/** How the changes are to be written. */
const CHANGES_FORMAT = [
  "Do not write the checkpoint out. The lines of the previous checkpoint are numbered: answer with the changes to it only, one to a line, and nothing else:",
  [
    "- `ADD Open <line>` adds a line under that heading (`ADD Settled …`, `ADD To remember …` and so on).",
    "- `SET 12 <line>` puts a line in the place of line 12, when its facts changed. Write the whole line, what is indented under it too, with everything of the old one that still holds; never only to word it better.",
    "- `MOVE 12 Settled` moves line 12 to Open, Unanswered, Settled, Standing or Reference as it is.",
    "- `DEL 12` takes line 12 out.",
    "One `SET`, `MOVE` or `DEL` for a line is enough; only a `SET` and a `MOVE` may go together.",
  ].join("\n"),
  "A line you do not mention stays word for word, so go through all of them: look for the ones the new messages finished or changed, and for lines under Open that by the rules above belong under Unanswered or Settled. Take a line out only when another line says the same, when a message shows that it no longer holds, or when the rules above say that it is not to be written; say nothing of a line you are unsure about. The previous Current turn is taken out by itself: add what still matters of it where it belongs.",
].join("\n\n");

/** For one that has grown long: under Open too, where nothing is cut for size. */
const TOO_LONG =
  "The previous checkpoint has grown long, so make it shorter this time. Where several lines are about one matter, `SET` one of them to say all that still holds and `DEL` the others. `SET` a line that tells the steps taken to how things stand now, with its exact names, dates, links and numbers. Take out the oldest lines of Settled.";

/** The end of a request for the changes to `checkpoint`. */
export function changesFormat(checkpoint: string, isTooLong: boolean): string {
  const isSorted = /^## Unanswered\s*$/m.test(checkpoint);
  return [CHANGES_FORMAT, ...(isSorted ? [] : [NOT_SORTED]), ...(isTooLong ? [TOO_LONG] : [])].join("\n\n");
}

interface Change {
  readonly verb: "ADD" | "SET" | "MOVE" | "DEL";
  /** The line it changes; none for `ADD`. */
  readonly number?: number;
  /** Where `ADD` and `MOVE` put it. */
  readonly to?: Section;
  text: string;
}

const COMMAND = /^\s*(ADD|SET|MOVE|DEL) (Current turn|To remember|\S+)(?: (.+))?$/;

/** One line of a reply. */
function changeIn(line: string): Change | undefined {
  const [, verb, target = "", rest = ""] = COMMAND.exec(line.trimEnd()) ?? [];
  const number = Number(/^\[?(\d+)\]?$/.exec(target)?.[1]);
  const text = rest.trim();
  if (verb === "ADD" && isSection(target) && text) return { verb, to: target, text: asLine(text) };
  // The number is not part of the line, should it be written out as in the request.
  if (verb === "SET" && number && text) return { verb, number, text: asLine(text.startsWith(`[${number}] `) ? text.slice(`[${number}] `.length) : text) };
  if (verb === "MOVE" && number && isSection(text)) return { verb, number, to: text, text: "" };
  if (verb === "DEL" && number && !text) return { verb, number, text: "" };
  return undefined;
}

/** The changes a reply lists; undefined when it says anything else. */
function changesIn(reply: string): Change[] | undefined {
  const changes: Change[] = [];
  /** What an indented line right under it goes on with. */
  let last: Change | undefined;
  for (const line of reply.split("\n")) {
    if (!line.trim() || /^\s*```/.test(line)) {
      last = undefined;
    } else if (last?.text && /^\s/.test(line) && !COMMAND.test(line)) {
      last.text += `\n${line}`;
    } else {
      last = changeIn(line);
      if (!last) return undefined;
      changes.push(last);
    }
  }
  return changes.filter(({ verb, text }) => verb !== "ADD" || text !== "- (none)");
}

/** A line that comes under Unanswered: its days there begin now, unless it names a date ahead, which is not lost. */
function offeredToday(text: string, today: string): string {
  const date = /^[-*]\s+(\d{4}-\d{2}-\d{2})\b/.exec(text)?.[1];
  return date && date > today ? text : `- ${today} ${text.replace(/^[-*]\s+(\d{4}-\d{2}-\d{2}\s+)?/, "")}`;
}

/**
 * The checkpoint with the changes of a reply made to it; undefined when the reply is not clear about them: it says
 * something else as well, changes a line twice, or would have one vanish (what is under Current turn goes, and what is
 * under To remember is filed elsewhere).
 */
export function withChanges(checkpoint: string, reply: string, today: string): string | undefined {
  const before = itemsOf(checkpoint);
  const changes = changesIn(reply);
  if (!before || !changes?.length) return undefined;
  const sets = new Map<number, string>();
  const moves = new Map<number, Section>();
  const gone = new Set<number>();
  for (const { verb, number, to, text } of changes) {
    if (number === undefined) continue;
    const item = before[number - 1];
    if (!item || gone.has(number)) return undefined;
    if (verb === "SET") {
      if (sets.has(number) || item.section === "Current turn") return undefined;
      sets.set(number, text);
    } else if (verb === "MOVE" && to) {
      if (moves.has(number) || to === "Current turn" || to === "To remember") return undefined;
      moves.set(number, to);
    } else if (sets.has(number) || moves.has(number)) return undefined;
    else gone.add(number);
  }
  const added = changes.flatMap(({ verb, to, text }) => (verb === "ADD" && to ? [{ section: to, text }] : []));
  const settled = added.filter((item) => item.section === "Settled");
  const kept: Item[] = [];
  for (const [index, item] of before.entries()) {
    const section = moves.get(index + 1) ?? item.section;
    if (gone.has(index + 1) || section === "Current turn") continue;
    const text = sets.get(index + 1) ?? item.text;
    const isNew = section !== item.section;
    // Newest first under Settled, as it is shortened from its end.
    if (isNew && section === "Settled") settled.push({ section, text });
    else kept.push({ section, text: isNew && section === "Unanswered" ? offeredToday(text, today) : text });
  }
  return write([...settled, ...kept, ...added.filter((item) => item.section !== "Settled")]);
}
