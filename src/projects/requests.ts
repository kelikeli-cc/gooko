// What the apps ask about projects: browsing for a folder, reading and saving one, its branches and copied files.

import { realpathSync } from "node:fs";
import { clientError } from "../client-errors.ts";
import { makeParamHelpers, unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext, RequestCall } from "../gooko/requests.ts";
import { toolEnv } from "../home.ts";
import {
  browse,
  commitProjectsHome,
  folderCopyPatterns,
  getProjectDetail,
  invalidateWarmWorktree,
  listBranches,
  loadProjects,
  type ProjectFolderInput,
  previewCopyFiles,
  projectFolder,
  removeProjectConfig,
  saveProject,
} from "../projects.ts";
import { expandPath } from "../settings.ts";
import type { MethodsIn } from "../shared/methods.ts";

export async function handleProjectRequest(ctx: GookoRequestContext, method: MethodsIn<"projects">, { params, client }: RequestCall): Promise<unknown> {
  const { str, bool, strings, record, need } = makeParamHelpers(params);
  switch (method) {
    case "browse":
      return browse(ctx.home, str("path") || undefined);
    case "project_branches": {
      const project = ctx.project(need("project"));
      const requestedRepo = str("repo");
      const safeReal = (p: string) => {
        try {
          return realpathSync(p);
        } catch {
          return p;
        }
      };
      const targetFolder = requestedRepo
        ? project.folders.find((f) => f.git && safeReal(f.path) === safeReal(requestedRepo))
        : project.folders.find((f) => f.git);
      if (!targetFolder) throw clientError("This project has no usable Git repository", "该项目没有可用的 Git 仓库");
      return { ...(await listBranches(targetFolder.path)), base: targetFolder.base, repo: targetFolder.path };
    }
    case "project_copy_preview": {
      const project = ctx.project(need("project"));
      const folder = str("repo") ? projectFolder(project, expandPath(str("repo")!)) : project.folders[0];
      if (!folder) throw clientError("The project has no such source folder", "项目里没有这个源文件夹");
      const patterns = strings("patterns");
      if (patterns?.length) return await previewCopyFiles(folder.path, patterns, client.language);
      // No rules of its own: what its .worktreeinclude would copy.
      const fallback = folderCopyPatterns({ path: folder.path, copyFiles: [] });
      return fallback.length
        ? { ...(await previewCopyFiles(folder.path, fallback, client.language)), source: "worktreeinclude" }
        : await previewCopyFiles(folder.path, []);
    }
    case "get_project":
      return getProjectDetail(ctx.home, need("id"));
    case "save_project": {
      const env = record("env");
      const existingId = str("id");
      const isNew = !existingId;
      const prevProject = existingId ? loadProjects(ctx.home).find((p) => p.id === existingId) : undefined;
      let folders: (string | ProjectFolderInput)[] | undefined;
      if (params.folders !== undefined && params.folders !== null) {
        if (!Array.isArray(params.folders)) throw new Error("folders must be an array");
        folders = params.folders.map((item) => {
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
      const id = await saveProject(
        ctx.home,
        {
          id: existingId,
          userId: client.userId,
          path: str("path"),
          folders,
          title: str("title"),
          worktree: bool("worktree"),
          warmPool: bool("warmPool"),
          base: str("base"),
          branchPrefix: str("branchPrefix"),
          folder: str("folder") || undefined,
          setupScript: str("setupScript"),
          setupFrom: str("setupFrom") || undefined,
          startScript: str("startScript"),
          archiveScript: str("archiveScript"),
          archiveFrom: str("archiveFrom") || undefined,
          copyFiles: strings("copyFiles"),
          env,
          instructions: str("instructions"),
          ...(params.autoFollowPrs === null ? { autoFollowPrs: null } : { autoFollowPrs: bool("autoFollowPrs") }),
        },
        { ...process.env, ...toolEnv(ctx.home) },
      );
      const savedProject = loadProjects(ctx.home).find((p) => p.id === id);
      const primaryChanged = Boolean(prevProject && savedProject && prevProject.repo !== savedProject.repo);
      const warmConfigChanged =
        primaryChanged ||
        bool("warmPool") === false ||
        str("base") !== undefined ||
        folders !== undefined ||
        strings("copyFiles") !== undefined ||
        str("setupScript") !== undefined ||
        str("setupFrom") !== undefined ||
        env !== undefined;
      if (savedProject && warmConfigChanged) {
        await ctx.cancelWarmRefill(id);
        await invalidateWarmWorktree(savedProject, { ...process.env, ...toolEnv(ctx.home) }, prevProject ? [prevProject.repo] : []);
      }
      void commitProjectsHome(ctx.home, `app: ${id} ${isNew ? "add project" : "update settings"}`);
      ctx.projectsChanged();
      if (savedProject?.warmPool) ctx.scheduleWarmRefill(id);
      return { id };
    }
    case "remove_project": {
      const id = need("id");
      const prevProject = loadProjects(ctx.home).find((p) => p.id === id);
      await ctx.cancelWarmRefill(id);
      if (prevProject) await invalidateWarmWorktree(prevProject, { ...process.env, ...toolEnv(ctx.home) });
      removeProjectConfig(ctx.home, id);
      // A later project of the same name does not inherit what its sessions were allowed.
      ctx.secrets.setProjectGrants(id, []);
      void commitProjectsHome(ctx.home, `app: ${id} remove project`);
      ctx.projectsChanged();
      return {};
    }
    default:
      return unknownRequest(method);
  }
}
