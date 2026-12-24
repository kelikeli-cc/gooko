// The system prompt as named sections, and what a typed `/skill:name` or `/template` stands for. Pi builds both inside
// its AgentSession and exports neither, so this follows pi-coding-agent's core/system-prompt and core/prompt-templates
// (MIT): the model reads the same words as before.
import { readFileSync } from "node:fs";
import {
  type BuildSystemPromptOptions,
  formatSkillsForPrompt,
  getDocsPath,
  getExamplesPath,
  getReadmePath,
  type NormalizedBuildSystemPromptOptions,
  type PromptTemplate,
  type Skill,
  stripFrontmatter,
} from "@earendil-works/pi-coding-agent";

export type PromptOptions = NormalizedBuildSystemPromptOptions;

export function normalizePromptOptions(input: BuildSystemPromptOptions): PromptOptions {
  return {
    ...(input.customPrompt === undefined ? {} : { customPrompt: input.customPrompt }),
    ...(input.forceSystemPrompt === undefined ? {} : { forceSystemPrompt: input.forceSystemPrompt }),
    selectedTools: [...(input.selectedTools ?? [])],
    hiddenTools: [...(input.hiddenTools ?? [])],
    toolSnippets: { ...input.toolSnippets },
    toolGuidelines: Object.fromEntries(Object.entries(input.toolGuidelines ?? {}).map(([name, guidelines]) => [name, [...guidelines]])),
    promptGuidelines: [...(input.promptGuidelines ?? [])],
    appendSystemPrompt: input.appendSystemPrompt ?? "",
    sections: { ...input.sections },
    ...(input.model ? { model: { ...input.model } } : {}),
    cwd: input.cwd,
    contextFiles: (input.contextFiles ?? []).map((file) => ({ ...file })),
    skills: (input.skills ?? []).map((skill) => ({ ...skill })),
  };
}

function rules(tools: readonly string[], options: PromptOptions): string {
  const has = (name: string) => tools.includes(name);
  const all = [
    ...(has("bash") && !has("grep") && !has("find") && !has("ls") ? ["Use bash for file operations like ls, rg, find"] : []),
    ...tools.flatMap((name) => options.toolGuidelines[name] ?? []),
    ...options.promptGuidelines,
    "Be concise in your responses",
    "Show file paths clearly when working with files",
  ];
  return [...new Set(all.map((rule) => rule.trim()).filter(Boolean))].map((rule) => `- ${rule}`).join("\n");
}

const DEFAULT_PREAMBLE = "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.";

const docs = () => `Pi documentation (read only when the user asks about the harness itself, its SDK, extensions, themes, skills, or TUI):
- Main documentation: ${getReadmePath()}
- Additional docs: ${getDocsPath()}
- Examples: ${getExamplesPath()} (extensions, custom tools, SDK)
- When reading pi docs or examples, resolve docs/... under Additional docs and examples/... under Examples, not the current working directory
- When asked about: extensions (docs/extensions.md, examples/extensions/), themes (docs/themes.md), skills (docs/skills.md), prompt templates (docs/prompt-templates.md), TUI components (docs/tui.md), keybindings (docs/keybindings.md), SDK integrations (docs/sdk.md), custom providers (docs/custom-provider.md), adding models (docs/models.md), packages (docs/packages.md), environment variables (docs/environment-variables.md), MCP servers (docs/mcp.md), codemode scripts and non-LLM models such as classifiers and image models (docs/codemode.md)
- Before implementing harness changes, read the relevant docs and examples in full, following related cross-references.`;

function projectContext(files: PromptOptions["contextFiles"]): string {
  return [
    "Project-specific instructions and guidelines:",
    ...files.map(({ path, content }) => `<project_instructions path="${path}">\n${content}\n</project_instructions>`),
  ].join("\n\n");
}

function skillList(options: PromptOptions, declared: readonly string[]): string {
  const readers = ["read", "bash"] as const;
  const reader = readers.find((tool) => declared.includes(tool)) ?? (readers.some((tool) => options.selectedTools.includes(tool)) ? "indirect" : undefined);
  return reader && options.skills.length > 0 ? formatSkillsForPrompt(options.skills, reader).trim() : "";
}

/** The sections in the order the model reads them; each but the first in a tag of its name. */
export function promptSections(options: PromptOptions): Record<string, string> {
  const { customPrompt, model } = options;
  const declared = options.selectedTools.filter((name) => !options.hiddenTools.includes(name));
  const parts: Record<string, string | undefined> = { preamble: customPrompt || DEFAULT_PREAMBLE };
  if (!customPrompt) {
    const visible = declared.filter((name) => options.toolSnippets[name]).map((name) => `- ${name}: ${options.toolSnippets[name]}`);
    parts.tools = `${visible.join("\n") || "(none)"}\n\nAdditional tools may be available.`;
    parts.rules = rules(declared, options);
    parts.docs = docs();
  }
  parts.addendum = options.appendSystemPrompt;
  if (options.contextFiles.length > 0) parts.project_context = projectContext(options.contextFiles);
  parts.skills = skillList(options, declared);
  if (model) {
    const details = model.name === model.id ? `provider: ${model.provider}` : `id: ${model.id}, provider: ${model.provider}`;
    parts.model = `You are powered by the model ${model.name} (${details}).`;
  }
  parts.cwd = options.cwd;
  Object.assign(parts, options.sections);
  return Object.fromEntries(
    Object.entries(parts).flatMap(([name, content]) => (content ? [[name, name === "preamble" ? content : `<${name}>\n${content}\n</${name}>`]] : [])),
  );
}

/** What changed between the sections the model has and the ones it should have (null: gone); undefined when nothing did. */
export function changedSections(
  shown: Readonly<Record<string, string | null>>,
  wanted: Readonly<Record<string, string>>,
): Record<string, string | null> | undefined {
  const changes: Record<string, string | null> = {};
  for (const [name, text] of Object.entries(wanted)) if (shown[name] !== text) changes[name] = text;
  for (const name of Object.keys(shown)) if (wanted[name] === undefined) changes[name] = null;
  return Object.keys(changes).length > 0 ? changes : undefined;
}

/** `/skill:name rest` becomes the skill's text with the rest after it; anything else stays as typed. */
export function expandSkill(text: string, skills: readonly Skill[], onError: (path: string, error: unknown) => void): string {
  const [, name, rest = ""] = /^\/skill:([^ ]+)(?: ([\s\S]*))?$/.exec(text) ?? [];
  const skill = skills.find((candidate) => candidate.name === name);
  if (!skill) return text;
  try {
    const body = stripFrontmatter(readFileSync(skill.filePath, "utf8")).trim();
    const block = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
    return rest.trim() ? `${block}\n\n${rest.trim()}` : block;
  } catch (error) {
    onError(skill.filePath, error);
    return text;
  }
}

/** Splits like a shell: quotes group words; a quote that never closes is a plain character. */
function splitArgs(text: string): string[] {
  const args: string[] = [];
  const token = /"((?:\\"|[^"])*)"|'((?:\\'|[^'])*)'/y;
  for (let at = 0; at < text.length; ) {
    if (/\s/.test(text[at]!)) {
      at += 1;
      continue;
    }
    let word = "";
    token.lastIndex = at;
    const quoted = token.exec(text);
    if (quoted) {
      word = quoted[1]?.replaceAll('\\"', '"') ?? quoted[2]!.replaceAll("\\'", "'");
      at = token.lastIndex;
    }
    for (; at < text.length && !/\s/.test(text[at]!); at++) word += text[at];
    args.push(word);
  }
  return args;
}

function fillIn(template: string, args: readonly string[]): string {
  const all = args.join(" ");
  const pattern = /\$\{(\d+|ARGUMENTS|@):-([^}]*)\}|\$\{@:(\d+)(?::(\d+))?\}|\$(ARGUMENTS|@|\d+)/g;
  return template.replace(pattern, (_match, target?: string, fallback?: string, from?: string, count?: string, simple?: string) => {
    if (from !== undefined) {
      const start = Math.max(0, Number(from) - 1);
      return args.slice(start, count === undefined ? undefined : start + Number(count)).join(" ");
    }
    const name = target ?? simple!;
    const value = name === "@" || name === "ARGUMENTS" ? all : (args[Number(name) - 1] ?? "");
    return value || (fallback ?? "");
  });
}

/** `/name args` becomes the prompt template of that name; anything else stays as typed. */
export function expandTemplate(text: string, templates: readonly PromptTemplate[]): string {
  const [, name, rest = ""] = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text) ?? [];
  const template = templates.find((candidate) => candidate.name === name);
  return template ? fillIn(template.content, splitArgs(rest)) : text;
}
