// A conversation as Markdown to read: who said what and when, with each step in between as one line. What tools answered
// and what the model thought is left to the JSON beside it (src/export/archive.ts).
import type { AnswerItem, AssistantPart, FileObject, ProjectedEntry, ProjectedNotice } from "../protocol.ts";
import { humanizeGookoUris } from "../shared/gooko-uri.ts";

type Files = Readonly<Record<string, FileObject>>;

export interface TranscriptOptions {
  readonly names: { readonly person: string; readonly assistant: string; readonly notice: string; readonly stopped: string };
  /** `2026-12-24 09:30`, on the person's clock. */
  readonly time: (at: number) => string;
  /** Where a kept file is, seen from the Markdown file; undefined when the archive does not hold it. */
  readonly linkTo: (file: FileObject) => string | undefined;
}

/** Turns entries into Markdown, fed one after another. */
export class Transcript {
  readonly #options: TranscriptOptions;
  #speaker = "";
  /** The last line written is a step: the next one joins its list. */
  #inSteps = false;

  constructor(options: TranscriptOptions) {
    this.#options = options;
  }

  add(entry: ProjectedEntry): string {
    const { names } = this.#options;
    switch (entry.kind) {
      case "user":
        return this.#say(entry.peer?.name ?? names.person, entry.timestamp, [
          entry.text.trim(),
          ...(entry.answers ?? []).map(answered),
          ...(entry.files ?? []).map((file) => this.#fileLine(file)),
        ]);
      case "assistant": {
        const parts = entry.parts.map((part) => this.#part(part, entry.timestamp, entry.files));
        const stopped = entry.stop && `_${names.stopped}${entry.stop.kind === "error" ? `: ${oneLine(entry.stop.message)}` : ""}_`;
        return parts.join("") + this.#say(names.assistant, entry.timestamp, [entry.todo && `**${entry.todo}**`, stopped]);
      }
      case "tool_result":
        return this.#say(names.person, entry.timestamp, (entry.answers ?? []).map(answered));
      case "trigger":
        return this.#say(entry.name, entry.timestamp, [entry.body]);
      case "notice":
        return this.#notice(entry.notice, entry.timestamp);
      case "compaction":
      case "hidden":
        return "";
    }
  }

  #part(part: AssistantPart, at: number | undefined, files: Files | undefined): string {
    const { assistant } = this.#options.names;
    if (part.type === "thinking") return "";
    if (part.type === "text") return this.#say(assistant, at, [this.#readable(part.text, files)]);
    if (part.questions)
      return this.#say(
        assistant,
        at,
        part.questions.map((q) => [q.question, ...q.options.map((o) => `- ${o.title}`)].join("\n\n")),
      );
    const { subject, target } = part.step;
    const about = oneLine([subject, target].filter(Boolean).join(" · ")).replace(/[`*_[\]<>\\]/g, "\\$&");
    const heading = this.#inSteps ? "" : this.#heading(assistant, at);
    this.#inSteps = true;
    return `${heading}> - ${part.name}${about ? `: ${about}` : ""}\n`;
  }

  #notice(notice: ProjectedNotice, at: number | undefined): string {
    if (notice.kind === "routine_result") return this.#say(notice.name ?? this.#options.names.notice, at, [notice.body]);
    if (notice.kind !== "notes") return this.#say(this.#options.names.notice, at, [notice.body]);
    const cards = (notice.cards ?? []).map((card) => `**${card.title}**\n\n${this.#readable(card.reply, card.files)}`);
    return this.#say(this.#options.names.notice, at, [...cards, notice.body, notice.rest?.body]);
  }

  #say(who: string, at: number | undefined, blocks: readonly (string | undefined)[]): string {
    const body = blocks.filter(Boolean).join("\n\n");
    return body ? `${this.#heading(who, at)}${body}\n\n` : "";
  }

  /** What comes before `who` speaks: the end of a list of steps, and a heading when someone else spoke last. */
  #heading(who: string, at: number | undefined): string {
    const closing = this.#inSteps ? "\n" : "";
    this.#inSteps = false;
    if (who === this.#speaker) return closing;
    this.#speaker = who;
    return `${closing}## ${oneLine(who)}${at === undefined ? "" : ` · ${this.#options.time(at)}`}\n\n`;
  }

  #fileLine(file: FileObject): string {
    const link = this.#options.linkTo(file);
    if (!link) return `\`${file.name}\``;
    return `${file.mediaType.startsWith("image/") ? "!" : ""}[${file.name.replace(/[[\]\\]/g, "\\$&")}](<${link}>)`;
  }

  /** Text whose `gooko://` links lead into the archive, or name the file on the computer that has it. */
  #readable(text: string, files: Files = {}): string {
    const placed = Object.entries(files).map(([id, file]) => [id, { ...file, sourcePath: this.#options.linkTo(file) ?? file.sourcePath }]);
    return humanizeGookoUris(text, Object.fromEntries(placed)).trim();
  }
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const answered = (item: AnswerItem): string => `> ${oneLine(item.question)}\n\n${item.answer}`;
