// What the box in Add integration holds: words to search the services by, or something to import: an address, a command
// line as a service's docs give it, or JSON. The server takes JSON only, so the others are written as that here.

export type PastedMcp =
  | { readonly kind: "search"; readonly query: string }
  /** `text`: the mcpServers JSON to import. */
  | { readonly kind: "import"; readonly text: string }
  | { readonly kind: "invalid"; readonly what: "json" | "command" };

const RUNNERS = new Set(["npx", "bunx", "pnpx", "pnpm", "yarn", "npm", "bun", "node", "deno", "uvx", "uv", "pipx", "python", "python3", "docker", "podman"]);
/** `claude mcp add …` and the same in the other command-line tools. */
const ADD = /^(?:claude|codex|gemini) mcp (add|add-json)$/;
const ENV = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;
/** Words that say nothing of which server it is. */
const GENERIC = new Set(["", "mcp", "server", "mcp-server", "index", "main", "cli", "dist", "build", "src", "bin", "www", "api"]);

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 40);

/** The address in `text` when that is all there is; without its scheme it needs a path, so a plain word stays a search. */
function addressOf(text: string): string | undefined {
  if (/\s/.test(text)) return undefined;
  if (/^https?:\/\//i.test(text)) return URL.canParse(text) ? text : undefined;
  if (/^(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(text)) return `http://${text}`;
  return /^[\w-]+(?:\.[\w-]+)+(?::\d+)?\/\S*$/.test(text) && URL.canParse(`https://${text}`) ? `https://${text}` : undefined;
}

/** `https://mcp.linear.app/mcp` is linear: the name in front of the domain's ending, not the parts every server has. */
function nameOfAddress(url: string): string {
  const { hostname } = new URL(url);
  if (/^[\d.]+$|^\[/.test(hostname)) return "local";
  const labels = hostname.split(".");
  if (labels.length > 1) labels.pop();
  // co.uk, com.cn
  if (labels.length > 1 && /^(?:co|com|net|org)$/.test(labels.at(-1)!)) labels.pop();
  return slug(labels.reverse().find((label) => !GENERIC.has(label)) ?? hostname) || "integration";
}

/** `npx -y @playwright/mcp@latest` is playwright, `docker run -i --rm mcp/github` is github. */
function nameOfCommand(command: string, args: readonly string[]): string {
  const url = args.find((arg) => /^https?:\/\//i.test(arg) && URL.canParse(arg));
  if (url) return nameOfAddress(url);
  const words = args.filter((arg) => !arg.startsWith("-") && !/^(?:run|dlx|exec|tool|x)$/.test(arg));
  const what = (/^(?:docker|podman)$/.test(command) ? words.at(-1) : words[0]) ?? command;
  for (const part of what.split("/").reverse()) {
    const bare = part
      .replace(/(?<=.)(?:@|==|:).*$/, "")
      .replace(/\.(?:[cm]?[jt]s|py|git)$/, "")
      .replace(/^(?:mcp[-_]server|server|mcp)[-_]/, "")
      .replace(/[-_](?:mcp[-_]server|mcp|server)$/, "");
    if (!GENERIC.has(slug(bare))) return slug(bare);
  }
  return slug(command.split("/").at(-1)!) || "integration";
}

/** A command line as its words, or undefined when it is more than one command or a quote is left open. */
function wordsOf(line: string): string[] | undefined {
  const words: string[] = [];
  let word: string | undefined;
  let quote = "";
  const text = line.replace(/\\\r?\n/g, " ").trim();
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\$`]/.test(text[i + 1] ?? "")) word += text[++i]!;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (c === "\\" && i + 1 < text.length) word = (word ?? "") + text[++i]!;
    else if (/[|&;<>\n]/.test(c)) return undefined;
    else if (/\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else word = (word ?? "") + c;
  }
  if (quote) return undefined;
  if (word !== undefined) words.push(word);
  return words;
}

type Entry = Record<string, unknown>;

/** `API_KEY=… npx -y …`, or undefined when no command is left. */
function commandEntry(words: readonly string[], env: Record<string, string> = {}): Entry | undefined {
  let at = 0;
  const all = { ...env };
  for (let found = ENV.exec(words[0] ?? ""); found; found = ENV.exec(words[++at] ?? "")) all[found[1]!] = found[2]!;
  const [command, ...args] = words.slice(at);
  return command ? { command, ...(args.length > 0 ? { args } : {}), ...(Object.keys(all).length > 0 ? { env: all } : {}) } : undefined;
}

/** What follows `claude mcp add` (or codex, gemini). An option not known here is not guessed at. */
function addedByCli(words: readonly string[]): [name: string, entry: Entry] | undefined {
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  const oauth: Record<string, unknown> = {};
  const rest: string[] = [];
  let transport = "";
  let url = "";
  const header = (text: string) => {
    const at = text.indexOf(":");
    if (at > 0) headers[text.slice(0, at).trim()] = text.slice(at + 1).trim();
    return at > 0;
  };
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word === "--") {
      rest.push(...words.slice(i + 1));
      break;
    }
    // Past the name and a command, everything is the command's own.
    if (!word.startsWith("-") || (rest.length > 1 && !addressOf(rest[1]!))) {
      rest.push(word);
      continue;
    }
    const equals = word.startsWith("--") ? word.indexOf("=") : -1;
    const value = equals > 0 ? word.slice(equals + 1) : words[++i];
    if (value === undefined) return undefined;
    switch (equals > 0 ? word.slice(0, equals) : word) {
      case "-t":
      case "--transport":
        transport = value;
        break;
      case "-s":
      case "--scope":
        break;
      case "-e":
      case "--env": {
        const pair = ENV.exec(value);
        if (!pair) return undefined;
        env[pair[1]!] = pair[2]!;
        // It takes several: `-e A=1 B=2`.
        for (let more = ENV.exec(words[i + 1] ?? ""); more; more = ENV.exec(words[i + 1] ?? "")) {
          env[more[1]!] = more[2]!;
          i++;
        }
        break;
      }
      case "-H":
      case "--header":
        if (!header(value)) return undefined;
        break;
      case "--url":
        url = value;
        break;
      case "--bearer-token-env-var":
        headers.Authorization = `Bearer \${${value}}`;
        break;
      case "--client-id":
        oauth.clientId = value;
        break;
      case "--callback-port":
        oauth.callbackPort = Number(value);
        break;
      default:
        return undefined;
    }
  }
  const [name, target, ...args] = rest;
  if (!name) return undefined;
  const address = url || (target && args.length === 0 ? addressOf(target) : undefined);
  if (address) {
    return [
      name,
      {
        ...(transport === "sse" ? { type: "sse" } : {}),
        url: address,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(Object.keys(oauth).length > 0 ? { oauth } : {}),
      },
    ];
  }
  const entry = target ? commandEntry([target, ...args], env) : undefined;
  return entry && [name, entry];
}

const importing = (name: string, entry: Entry): PastedMcp => ({ kind: "import", text: JSON.stringify({ mcpServers: { [name]: entry } }) });

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * What `raw` is. `taken`: the names in use. A name made up here never replaces one of them; one the person's own text
 * gives may, and the preview says so.
 */
export function readPastedMcp(raw: string, taken: readonly string[] = []): PastedMcp {
  const text = raw.trim();
  if (/^[{[]/.test(text)) return isJson(text) ? { kind: "import", text } : { kind: "invalid", what: "json" };
  const used = new Set(taken.map((name) => name.toLowerCase()));
  const free = (name: string) => {
    let next = name;
    for (let n = 2; used.has(next); n++) next = `${name}-${n}`;
    return next;
  };
  const address = addressOf(text);
  if (address) return importing(free(nameOfAddress(address)), { url: address });

  const line = text.replace(/^\$\s+/, "");
  const first = line.split(/\s+/).filter((word) => !ENV.test(word));
  const add = ADD.exec(first.slice(0, 3).join(" "));
  if (!add && !(first.length > 1 && (RUNNERS.has(first[0]!) || /^(?:~|\.{0,2})\/\S/.test(first[0]!)))) return { kind: "search", query: text };
  const words = wordsOf(line);
  if (!words) return { kind: "invalid", what: "command" };
  if (add?.[1] === "add-json") {
    const [name, json] = words.slice(3).filter((word) => !word.startsWith("-"));
    return name && json && isJson(json) ? importing(name, JSON.parse(json) as Entry) : { kind: "invalid", what: "command" };
  }
  if (add) {
    const added = addedByCli(words.slice(3));
    return added ? importing(...added) : { kind: "invalid", what: "command" };
  }
  const entry = commandEntry(words);
  if (!entry) return { kind: "invalid", what: "command" };
  return importing(free(nameOfCommand(String(entry.command), (entry.args as string[] | undefined) ?? [])), entry);
}
