// Pi bridge pieces for coding sessions working in several folders: their own `add_worktree` tool, and the other
// worktrees' AGENTS.md and the attached folders' skills joining the prompt on every turn (the `workspace` part of the
// bridge's `context` reply).
import { existsSync, realpathSync } from "node:fs";
import {
  defineTool,
  type ExtensionAPI,
  type ExtensionContext,
  loadSkillsFromDir,
  type NormalizedBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createNoteProjectTool } from "./project-notes.ts";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

const safeReal = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

const addWorktreeTool = (host: HostCall, json: JsonWrap) =>
  defineTool({
    name: "add_worktree",
    label: "Add worktree",
    description:
      "Create an isolated git worktree of one of this session's reference folders (a project source folder or attached git repository, now a main checkout) so you can change it: it goes next to this session's other worktrees on the same branch name. Returns its path and the setup command still to run there. Its AGENTS.md and skills load from your next turn.",
    parameters: Type.Object({
      repo: Type.String({ description: "Absolute path of the reference folder (its main checkout)" }),
      base: Type.Optional(Type.String({ description: "Base branch to start from (default: the folder's configured base or the repository default)" })),
      branch: Type.Optional(Type.String({ description: "Custom branch name (default: this session's branch name)" })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "add_own_worktree", params));
    },
  });

export interface WorkspaceContextReply {
  readonly contextFiles?: readonly { readonly path: string; readonly content: string }[];
  readonly omitted?: readonly string[];
  readonly skillDirs?: readonly string[];
}

/** The session's own project: read it, and change its per-folder scripts, copied files, env and instructions. */
const projectTools = (host: HostCall, json: JsonWrap) => [
  defineTool({
    name: "get_project",
    label: "Get project settings",
    description:
      "Read this session's project: its source folders, each folder's copyFiles and setup/archive scripts (with sharedWith when another folder or project uses the same file), the start script, env variables, instructions, and project notes metadata.",
    parameters: Type.Object({}),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "get_project", params));
    },
  }),
  defineTool({
    name: "update_project",
    label: "Update project settings",
    description:
      "Change this session's project for its future sessions: a folder's copy_files, setup_script and archive_script (pick the folder with `folder`, default Primary), the project's start_script, env and instructions. Follow the project-setup skill. Read get_project first; ask your person before changing a script that sharedWith lists, and tell your person what you changed. Never put secrets in env or scripts. Folders, branches and worktree defaults are changed by your person in the app.",
    parameters: Type.Object({
      folder: Type.Optional(Type.String({ description: "Absolute path of the source folder the folder fields apply to (default: Primary)" })),
      copy_files: Type.Optional(
        Type.Array(Type.String(), { description: "Git-ignored file globs copied into the folder's new worktrees (empty: its .worktreeinclude)" }),
      ),
      setup_script: Type.Optional(Type.String({ description: 'Bash setup script for the folder\'s new worktrees; "" removes it' })),
      setup_from: Type.Optional(Type.String({ description: "Use the setup script file of this other source folder (absolute path)" })),
      archive_script: Type.Optional(Type.String({ description: 'Bash archive script for the folder\'s worktrees; "" removes it' })),
      archive_from: Type.Optional(Type.String({ description: "Use the archive script file of this other source folder (absolute path)" })),
      start_script: Type.Optional(Type.String({ description: 'Bash start/dev script of the project (runs in the primary worktree); "" removes it' })),
      env_set: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "Environment variables to add or update (no secrets)" })),
      env_unset: Type.Optional(Type.Array(Type.String(), { description: "Environment variable names to remove" })),
      instructions: Type.Optional(Type.String({ description: 'Instructions appended to the project\'s session prompts; "" clears' })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      return json(await host(ctx, "save_project", params));
    },
  }),
];

/** A session's tools for its own worktrees and project. */
export function setupSessionWorkspaces(pi: ExtensionAPI, host: HostCall, json: JsonWrap) {
  pi.registerTool(addWorktreeTool(host, json));
  if (process.env.GOOKO_PROJECT) {
    for (const tool of projectTools(host, json)) pi.registerTool(tool);
    pi.registerTool(createNoteProjectTool(host, json, { isSession: true }));
  }
}

/** A session's other worktrees and reference folders: their AGENTS.md and skills join this turn's prompt. */
export function applyWorkspaceContext(options: NormalizedBuildSystemPromptOptions, reply: WorkspaceContextReply) {
  const known = new Set(options.contextFiles.map((file) => safeReal(file.path)));
  options.contextFiles = [...options.contextFiles, ...(reply.contextFiles ?? []).filter((file) => !known.has(safeReal(file.path)))];
  const names = new Set(options.skills.map((skill) => skill.name));
  for (const dir of reply.skillDirs ?? []) {
    if (!existsSync(dir)) continue;
    for (const skill of loadSkillsFromDir({ dir, source: "project" }).skills) {
      if (names.has(skill.name)) continue;
      names.add(skill.name);
      options.skills.push(skill);
    }
  }
  if (reply.omitted?.length) {
    options.sections["gooko-workspace-instructions"] =
      `Instructions of this session's other worktrees that did not fit in the prompt; read each before changing that repository:\n${reply.omitted.join("\n")}`;
  } else {
    delete options.sections["gooko-workspace-instructions"];
  }
}
