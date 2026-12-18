// A shell command as one quiet step: what it reads, searches, lists or writes when that is plain, otherwise the
// command without its plumbing. Part of src/shared/tool-step.ts; test/fixtures/tool-steps.json holds its cases.

import { safeSlice } from "./message-format.ts";

export type ShellVerb = "read" | "search" | "list" | "edit" | "write" | "run" | "script";
export type ShellGroup = "read" | "search" | "list";

export interface ShellStep {
  readonly verb: ShellVerb;
  readonly target?: string;
  readonly group?: ShellGroup;
}

interface Word {
  readonly text: string;
  readonly quoted: boolean;
}

interface Segment {
  readonly step: ShellStep;
  /** The command as shown when it is not one of the plain kinds. */
  readonly text: string;
  readonly minor: boolean;
  readonly risky: boolean;
  /** What it risks, when that is worth saying beside a description. */
  readonly risk?: ShellRisk;
}

/** What a command does that the owner should see even when the model described it in its own words. */
export type ShellRisk = "delete" | "kill" | "push" | "discard" | "github" | "publish" | "admin" | "system";

const HEREDOC = "<<\u0001";
const READ = new Set(["cat", "head", "tail", "less", "bat", "nl"]);
const SEARCH = new Set(["rg", "grep", "egrep", "fgrep", "ag", "ack"]);
const LIST = new Set(["ls", "tree"]);
const WRITERS = new Set(["cat", "echo", "printf", "tee"]);
const MINOR = new Set(["cd", "pushd", "popd", "echo", "printf", "sleep", "pwd", "true", ":", "export", "set", "unset", "wait", "source", "."]);
const SHELLS = new Set(["sh", "bash", "zsh"]);
const INTERPRETERS = /^(python[\d.]*|node|ruby|perl|php|deno|bun|osascript|swift)$/;
const SECRET_FLAGS = new Set(["-H", "--header", "-u", "--user", "--password", "--token"]);
const SSH_VALUE_FLAGS = new Set(["-p", "-i", "-o", "-l", "-F", "-J"]);
const RISKY_HEADS = new Set(["sudo", "kill", "pkill", "killall", "dd", "mkfs", "shutdown", "reboot", "launchctl"]);

/** At most `max` characters, never half of an emoji: a label goes on the wire, and a lone half is not valid JSON text for the apps. */
export function cut(text: string, max: number): string {
  return text.length > max ? `${safeSlice(text, 0, max - 1)}…` : text;
}

export function shortPath(raw: string): string {
  const cleaned = raw.trim().replace(/\/+$/, "");
  if (!cleaned) return "";
  const parts = cleaned.split("/").filter(Boolean);
  return parts.length <= 2 ? cleaned : `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
}

/** Here-document bodies removed, leaving a marker on the command that reads them. */
function withoutHeredocs(raw: string): string {
  // The body may be empty (the delimiter on the very next line); an unterminated one runs to the end, as in Bash.
  return raw.replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1([^\n]*)\n(?:(?:[\s\S]*?\n)??[ \t]*\2[ \t]*(?=\n|$)|[\s\S]*$)/g, ` ${HEREDOC} $3`);
}

/** Commands of a chain, each as the stages of its pipeline. Quotes, `$(…)` and backticks are not split. */
function splitChain(source: string): string[][] {
  const chain: string[][] = [];
  let stages: string[] = [];
  let current = "";
  let quote = "";
  let depth = 0;
  const endStage = () => {
    if (current.trim()) stages.push(current.trim());
    current = "";
  };
  const endCommand = () => {
    endStage();
    if (stages.length > 0) chain.push(stages);
    stages = [];
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    const next = source[i + 1];
    if (char === "\\" && quote !== "'" && next !== undefined) {
      current += char + next;
      i++;
    } else if (quote) {
      if (char === quote) quote = "";
      current += char;
    } else if (char === "'" || char === '"' || char === "`") {
      quote = char;
      current += char;
    } else if (char === "$" && next === "(") {
      depth++;
      current += "$(";
      i++;
    } else if (depth > 0) {
      if (char === "(") depth++;
      if (char === ")") depth--;
      current += char;
    } else if (char === "(" && !current.trim()) {
      // A subshell: its commands count as commands of the chain.
    } else if (char === ")") {
      endCommand();
    } else if (char === "\n" || char === ";") {
      endCommand();
    } else if (char === "&" && next === "&") {
      endCommand();
      i++;
    } else if (char === "|" && next === "|") {
      endCommand();
      i++;
    } else if (char === "|") {
      endStage();
      if (next === "&") i++;
    } else if (char === "&" && next !== ">" && !current.endsWith(">")) {
      endCommand();
    } else {
      current += char;
    }
  }
  endCommand();
  return chain;
}

function splitWords(command: string): Word[] {
  const words: Word[] = [];
  let text = "";
  let started = false;
  let bare = false;
  let quote = "";
  let depth = 0;
  const end = () => {
    if (started) words.push({ text, quoted: !bare });
    text = "";
    started = false;
    bare = false;
  };
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    const next = command[i + 1];
    if (quote) {
      if (char === quote) quote = "";
      else if (char === "\\" && quote === '"' && next !== undefined) {
        text += next;
        i++;
      } else text += char;
    } else if (depth > 0) {
      if (char === "(") depth++;
      if (char === ")") depth--;
      text += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (char === "$" && next === "(") {
      depth = 1;
      text += "$(";
      started = true;
      bare = true;
      i++;
    } else if (/\s/.test(char)) {
      end();
    } else {
      text += char === "\\" && next !== undefined ? command[++i] : char;
      started = true;
      bare = true;
    }
  }
  end();
  return words;
}

/** Words of one command without redirections and leading assignments, plus the file it writes to and whether it reads a here-document. */
function plainWords(stage: string): { words: Word[]; into?: string; heredoc: boolean } {
  const words: Word[] = [];
  let into: string | undefined;
  let heredoc = false;
  const all = splitWords(stage);
  for (let i = 0; i < all.length; i++) {
    const word = all[i]!;
    if (!word.quoted && word.text === HEREDOC) {
      heredoc = true;
      continue;
    }
    const redirect = word.quoted ? null : word.text.match(/^(\d*|&)(>>?|<)(.*)$/);
    if (redirect) {
      const target = redirect[3] || all[++i]?.text || "";
      if (redirect[2] !== "<" && (redirect[1] === "" || redirect[1] === "1") && !target.startsWith("&") && target !== "/dev/null") into = target;
      continue;
    }
    if (words.length === 0 && !word.quoted && (word.text === "env" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word.text))) continue;
    words.push(word);
  }
  return { words, ...(into ? { into } : {}), heredoc };
}

function shownWord(word: Word, previous: Word | undefined, head: string): string {
  if (previous && SECRET_FLAGS.has(previous.text)) return '"…"';
  if (!word.quoted) return cut(word.text.length > 24 ? word.text.replace(/\$\(.*\)/, "$(…)") : word.text, 48);
  if (!word.text) return "''";
  if (head === "git" && (previous?.text === "-m" || previous?.text === "--message")) return `"${cut(word.text.split("\n")[0]!, 40)}"`;
  return /\s/.test(word.text) || word.text.length > 32 ? '"…"' : word.text;
}

/** Git options before the subcommand that take a value (`git -C repo push`). */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

/** Commands that run the command after their own options (`xargs rm`, `nohup kill …`). */
const RUNNERS = new Set(["xargs", "nohup", "time", "nice", "timeout"]);

const HEAD_RISKS: Readonly<Record<string, ShellRisk>> = {
  dd: "system",
  mkfs: "system",
  sudo: "admin",
  kill: "kill",
  pkill: "kill",
  killall: "kill",
  shutdown: "system",
  reboot: "system",
  launchctl: "system",
};

/** Plain file removal (`rm`, `xargs rm`): shown in a row worded after its commands, but no risk worth a word of its own. */
function removes(head: string, rest: readonly string[]): boolean {
  if (head === "rm" || head === "rmdir") return true;
  if (!RUNNERS.has(head)) return false;
  const at = rest.findIndex((word) => !word.startsWith("-") && !/^\d/.test(word));
  return at >= 0 && removes(rest[at]!.replace(/^.*\//, "").toLowerCase(), rest.slice(at + 1));
}

function riskOf(head: string, rest: readonly string[]): ShellRisk | undefined {
  if (RISKY_HEADS.has(head)) return HEAD_RISKS[head] ?? "system";
  if (RUNNERS.has(head)) {
    const at = rest.findIndex((word) => !word.startsWith("-") && !/^\d/.test(word));
    return at >= 0 ? riskOf(rest[at]!.replace(/^.*\//, "").toLowerCase(), rest.slice(at + 1)) : undefined;
  }
  const sub = rest.find((word, i) => !word.startsWith("-") && !(head === "git" && GIT_VALUE_OPTIONS.has(rest[i - 1] ?? "")));
  if (head === "git") {
    if (sub === "push") return "push";
    if (sub === "clean" || (sub === "branch" && rest.includes("-D"))) return "delete";
    return sub === "reset" && rest.includes("--hard") ? "discard" : undefined;
  }
  if (head === "gh") return rest.includes("merge") || rest.includes("delete") || rest.includes("close") ? "github" : undefined;
  return (head === "npm" || head === "pnpm" || head === "yarn") && sub === "publish" ? "publish" : undefined;
}

function describeCommand(stage: string, depth: number): Segment[] {
  const { words, into, heredoc } = plainWords(stage);
  const head = (words[0]?.text ?? "").replace(/^.*\//, "").toLowerCase();
  if (!head) return [{ step: { verb: "run" }, text: "", minor: true, risky: false }];
  const rest = words.slice(1).map((word) => word.text);
  const flag = (name: string) => rest.includes(name);
  const operands = words.slice(1).filter((word) => word.quoted || !word.text.startsWith("-"));
  const names = operands.map((word) => word.text);
  const text = cut(words.map((word, i) => shownWord(word, words[i - 1], head)).join(" "), 72);
  const risk = riskOf(head, rest);
  const risky = risk !== undefined || removes(head, rest);
  const plain = (step: ShellStep): Segment[] => [{ step, text, minor: false, risky, ...(risk ? { risk } : {}) }];

  const inline = rest.find((word, i) => /^-[a-z]*c$/.test(word) && i + 1 < rest.length);
  if (SHELLS.has(head) && inline) return describeChain(rest[rest.indexOf(inline) + 1]!, depth + 1);
  if (head === "ssh") {
    const at = rest.findIndex((word, i) => !word.startsWith("-") && !SSH_VALUE_FLAGS.has(rest[i - 1] ?? ""));
    const remote = at >= 0 ? rest.slice(at + 1).join(" ") : "";
    if (remote) {
      const inner = meaningful(describeChain(remote, depth + 1));
      const shown = cut(`ssh ${rest[at]} · ${chainText(inner)}`, 96);
      const risk = inner.find((segment) => segment.risk)?.risk;
      return [{ step: { verb: "run", target: shown }, text: shown, minor: false, risky: inner.some((segment) => segment.risky), ...(risk ? { risk } : {}) }];
    }
  }
  if (into && WRITERS.has(head)) return plain({ verb: "write", target: shortPath(into) });
  if (head === "tee" && names.length > 0) return plain({ verb: "write", target: shortPath(names[names.length - 1]!) });
  if ((INTERPRETERS.test(head) || SHELLS.has(head)) && (heredoc || flag("-c") || flag("-e") || flag("--eval") || flag("-"))) {
    return plain({ verb: "script", target: head });
  }
  if (READ.has(head)) {
    const files = names.filter((name) => !/^\d+$/.test(name));
    if (files.length > 0) return plain({ verb: "read", target: files.map(shortPath).join("、"), group: "read" });
  }
  if (head === "sed" && names.length >= 2) {
    const file = shortPath(names[names.length - 1]!);
    if (rest.some((word) => word.startsWith("-i"))) return plain({ verb: "edit", target: file });
    const range = names[0]!.match(/^(\d+)(?:,(\d+))?p$/);
    if (range) return plain({ verb: "read", target: `${file}:${range[1]}${range[2] ? `-${range[2]}` : ""}`, group: "read" });
  }
  if (SEARCH.has(head) && names.length > 0) {
    const where = names.slice(1).map(shortPath).filter(Boolean);
    const pattern = cut(names[0]!, 48);
    return plain({ verb: "search", target: where.length > 0 ? `${pattern} · ${cut(where.join(" "), 48)}` : pattern, group: "search" });
  }
  if (head === "find" || head === "fd") {
    const at = rest.findIndex((word) => word === "-name" || word === "-iname" || word === "-path" || word === "-regex");
    const pattern = head === "fd" ? names[0] : at >= 0 ? rest[at + 1] : undefined;
    const where = shortPath((head === "fd" ? names[1] : rest[0]?.startsWith("-") ? undefined : rest[0]) ?? ".");
    return plain({ verb: "search", target: pattern ? `${cut(pattern, 48)} · ${where}` : where, group: "search" });
  }
  if (LIST.has(head)) return plain({ verb: "list", target: names.map(shortPath).join("、") || ".", group: "list" });
  const minor = MINOR.has(head) || (head === "git" && rest[0] === "add");
  return [{ step: { verb: "run", target: text }, text, minor, risky, ...(risk ? { risk } : {}) }];
}

/** Labels are built while rendering: long lines and deep wrappers (`ssh … bash -c …`) stop being parsed. */
const MAX_SOURCE = 8000;
const MAX_DEPTH = 3;

function describeChain(raw: string, depth = 0): Segment[] {
  if (depth > MAX_DEPTH) {
    const text = cut(raw.trim().split("\n")[0]!, 72);
    return [{ step: { verb: "run", target: text }, text, minor: false, risky: false }];
  }
  return splitChain(withoutHeredocs(safeSlice(raw, 0, MAX_SOURCE))).flatMap((stages) => {
    // A later stage of the pipeline (`… | xargs rm`) is shown too when it is the risky one.
    const later = stages.slice(1).flatMap((stage) => describeCommand(stage, depth).filter((segment) => segment.risky));
    return [...describeCommand(stages[0]!, depth), ...later];
  });
}

/** The commands that say what a chain does; all of them when none does. */
function meaningful(segments: readonly Segment[]): readonly Segment[] {
  const kept = segments.filter((segment) => !segment.minor);
  return kept.length > 0 ? kept : segments.slice(0, 1);
}

/** The first command, up to three risky ones after it, and how many more there are. */
function chainText(segments: readonly Segment[], first = segments[0]?.text ?? ""): string {
  const risky = segments
    .slice(1)
    .filter((segment) => segment.risky)
    .slice(0, 3);
  const more = segments.length - 1 - risky.length;
  return [first, ...risky.map((segment) => cut(segment.text, 40))].join(" · ") + (more > 0 ? ` +${more}` : "");
}

/** One step for a whole command line. */
export function describeShell(raw: string): ShellStep {
  const segments = meaningful(describeChain(raw));
  const first = segments[0];
  if (!first) return { verb: "run" };
  if (segments.length === 1) return first.step;
  const group = first.step.group;
  if (group && segments.every((segment) => segment.step.group === group)) {
    return { verb: first.step.verb, target: cut(segments.map((segment) => segment.step.target).join("、"), 96), group };
  }
  // Mixed: worded after the first command, never folded into a neighbouring row.
  return { verb: first.step.verb, target: cut(chainText(segments, first.step.target ?? first.text), 96) };
}

/** What the risky commands of a line do, for saying beside a description the model wrote (the commands themselves are
 * in the step's details). */
export function shellRisks(raw: string): ShellRisk[] {
  return [...new Set(describeChain(raw).flatMap((segment): ShellRisk[] => (segment.risk ? [segment.risk] : [])))];
}

/** The first meaningful command of a line, for classifying what kind of work is running. */
export function primaryShellCommand(raw: string): string {
  return meaningful(describeChain(raw))[0]?.text ?? "";
}
