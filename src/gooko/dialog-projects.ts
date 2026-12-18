// Project- and skill-domain bridge dialog handlers (`get_project`, `note_project`, `save_project`, `save_skill`, `delete_skill`).
import { clientError } from "../client-errors.ts";
import { toolEnv } from "../home.ts";
import {
  appendProjectNote,
  commitProjectsHome,
  getProjectDetail,
  invalidateWarmWorktree,
  loadProjects,
  mergeProjectEnv,
  type ProjectFolderInput,
  saveProject,
  summarizeProjectChanges,
} from "../projects.ts";
import { loadPersonSettings, savePersonSettings } from "../settings.ts";
import { deleteSkill, makeSkillId, saveSkill } from "../skills.ts";
import type { ConversationRow } from "../store.ts";
import type { DialogTools, GookoDialogContext } from "./dialog.ts";

const PROJECT_METHODS = new Set(["get_project", "note_project", "save_project", "save_skill", "delete_skill"]);

export function isProjectDialogMethod(method: string): boolean {
  return PROJECT_METHODS.has(method);
}

export async function handleProjectDialog(
  ctx: GookoDialogContext,
  row: ConversationRow,
  method: string,
  input: Record<string, unknown>,
  tools: DialogTools,
): Promise<unknown> {
  const { text, gookoDir } = tools;
  switch (method) {
    case "get_project":
      return getProjectDetail(ctx.home, text("project")!);
    case "note_project": {
      const projectId = text("project")!;
      const found = loadProjects(ctx.home).find((p) => p.id === projectId && p.userId === row.userId);
      if (!found) throw clientError(`No such project: ${projectId}`, `没有这个项目：${projectId}`);
      if (typeof input.note !== "string") throw clientError("Project note must be a string", "项目笔记必须是文本");
      const result = appendProjectNote(ctx.home, projectId, input.note);
      if (result.added) {
        void commitProjectsHome(ctx.home, `gooko: ${projectId} note (${row.id})`);
        // Sessions of the project already under way read the notes when they started: they hear of this one at their next turn.
        for (const other of ctx.store.listActiveConversations()) {
          if (other.kind !== "session" || other.project !== projectId || other.userId !== row.userId || other.id === row.id) continue;
          if (!ctx.host.launchEnv(other.id)) continue;
          ctx.store.addNote(other.id, `A project note was added (${result.path}): ${result.line}`, "Project note");
          ctx.host.notifyNotesChanged(other.id);
        }
      }
      return result;
    }
    case "save_project": {
      const existingId = text("project", false);
      const before = existingId ? getProjectDetail(ctx.home, existingId) : undefined;
      const prevProject = existingId ? loadProjects(ctx.home).find((p) => p.id === existingId) : undefined;
      const optStr = (key: string) => {
        const val = input[key];
        if (val === undefined) return undefined;
        if (typeof val !== "string") throw new Error(`${key} must be a string`);
        return val;
      };
      const optBool = (key: string) => {
        const val = input[key];
        if (val === undefined) return undefined;
        if (typeof val !== "boolean") throw new Error(`${key} must be a boolean`);
        return val;
      };
      const optStrings = (key: string) => {
        const val = input[key];
        if (val === undefined) return undefined;
        if (!Array.isArray(val) || val.some((v) => typeof v !== "string")) throw new Error(`${key} must be an array of strings`);
        return val as string[];
      };
      const optRecord = (key: string) => {
        const val = input[key];
        if (val === undefined) return undefined;
        if (!val || typeof val !== "object" || Array.isArray(val) || Object.values(val).some((v) => typeof v !== "string")) {
          throw new Error(`${key} must be an object with string values`);
        }
        return val as Record<string, string>;
      };
      let folders: (string | ProjectFolderInput)[] | undefined;
      if (input.folders !== undefined) {
        if (!Array.isArray(input.folders)) throw new Error("folders must be an array");
        folders = input.folders.map((item) => {
          if (typeof item === "string") return item;
          if (!item || typeof item !== "object" || Array.isArray(item) || typeof (item as { path?: unknown }).path !== "string") {
            throw new Error("each folder must be a path string or { path, base?, worktree? }");
          }
          const obj = item as Record<string, unknown>;
          return {
            path: obj.path as string,
            ...(typeof obj.base === "string" ? { base: obj.base } : {}),
            ...(typeof obj.worktree === "boolean" ? { worktree: obj.worktree } : {}),
          };
        });
      }
      const envSet = optRecord("env_set");
      const envUnset = optStrings("env_unset");
      const env = envSet !== undefined || envUnset !== undefined ? mergeProjectEnv(before?.env ?? {}, envSet, envUnset) : undefined;
      const id = await saveProject(
        ctx.home,
        {
          id: existingId,
          userId: row.userId,
          folders,
          title: optStr("title"),
          worktree: optBool("worktree"),
          warmPool: optBool("warm_pool"),
          base: optStr("base"),
          branchPrefix: optStr("branch_prefix"),
          folder: optStr("folder") || undefined,
          copyFiles: optStrings("copy_files"),
          setupScript: optStr("setup_script"),
          setupFrom: optStr("setup_from") || undefined,
          startScript: optStr("start_script"),
          archiveScript: optStr("archive_script"),
          archiveFrom: optStr("archive_from") || undefined,
          env,
          instructions: optStr("instructions"),
        },
        { ...process.env, ...toolEnv(ctx.home) },
      );
      const savedProject = loadProjects(ctx.home).find((p) => p.id === id);
      const primaryChanged = Boolean(prevProject && savedProject && prevProject.repo !== savedProject.repo);
      const warmConfigChanged =
        primaryChanged ||
        optBool("warm_pool") === false ||
        optStr("base") !== undefined ||
        folders !== undefined ||
        optStrings("copy_files") !== undefined ||
        optStr("setup_script") !== undefined ||
        optStr("setup_from") !== undefined ||
        env !== undefined;
      if (savedProject && warmConfigChanged) {
        await ctx.cancelWarmRefill(id);
        await invalidateWarmWorktree(savedProject, { ...process.env, ...toolEnv(ctx.home) }, prevProject ? [prevProject.repo] : []);
      }
      const after = getProjectDetail(ctx.home, id);
      const diff = before
        ? summarizeProjectChanges(before, after)
        : { changed: ["created"], summary: `created ${after.title} (${after.folders.length} folder(s))` };
      if (diff.changed.length > 0) {
        void commitProjectsHome(ctx.home, `gooko: ${id} ${before ? `update ${diff.changed.join(", ")}` : "create project"}`);
      }
      ctx.projectsChanged();
      if (savedProject?.warmPool) ctx.scheduleWarmRefill(id);
      const sharedWith = [
        ...new Set([...after.scripts.start.sharedWith, ...after.folders.flatMap((f) => [...f.scripts.setup.sharedWith, ...f.scripts.archive.sharedWith])]),
      ];
      return {
        id,
        created: !before,
        folders: after.folders,
        changed: diff.changed,
        summary: diff.summary,
        ...(sharedWith.length ? { shared_with: sharedWith } : {}),
      };
    }
    case "save_skill": {
      const scope = input.scope === "shared" ? "shared" : "assistant";
      const name = text("name")!;
      const result = saveSkill(ctx.home, gookoDir, {
        scope,
        name,
        description: typeof input.description === "string" ? input.description : "",
        body: typeof input.body === "string" ? input.body : "",
        disableModelInvocation: input.disable_model_invocation === true,
      });
      return {
        id: result.id,
        name,
        scope,
        path: result.filePath,
        existed: result.existed,
        note: "Saved skill. Discovered automatically on the next turn.",
      };
    }
    case "delete_skill": {
      const scope = input.scope === "shared" ? "shared" : "assistant";
      const name = text("name")!;
      const skillId = makeSkillId(scope, name);
      deleteSkill(ctx.home, gookoDir, skillId);
      const { disabledSkills } = loadPersonSettings(ctx.home, row.userId);
      if (disabledSkills.includes(skillId)) savePersonSettings(ctx.home, row.userId, { disabledSkills: disabledSkills.filter((s) => s !== skillId) });
      return { deleted: name, scope };
    }
    default:
      throw new Error(`unknown project dialog method ${method}`);
  }
}
