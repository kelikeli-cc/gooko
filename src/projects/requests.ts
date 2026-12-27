// What the apps ask about projects: browsing for a folder, reading and saving one, its branches and copied files.

import { realpathSync } from "node:fs";
import { clientError, invalidParams } from "../client-errors.ts";
import type { Answers, RequestCall } from "../gooko/answers.ts";
import {} from "../gooko/helpers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import { serverEnv } from "../home.ts";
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

export function projectAnswers(ctx: GookoRequestContext, { client }: RequestCall): Answers<"projects"> {
  return {
    browse: ({ str }) => browse(ctx.home, str("path") || undefined),
    project_branches: async ({ str, need }) => {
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
      if (!targetFolder) throw clientError("This project has no usable Git repository", "该项目没有可用的 Git 仓库", "not_configured");
      return { ...(await listBranches(targetFolder.path)), base: targetFolder.base, repo: targetFolder.path };
    },
    project_copy_preview: async ({ str, strings, need }) => {
      const project = ctx.project(need("project"));
      const folder = str("repo") ? projectFolder(project, expandPath(str("repo")!)) : project.folders[0];
      if (!folder) throw clientError("The project has no such source folder", "项目里没有这个源文件夹", "not_found");
      const patterns = strings("patterns");
      if (patterns?.length) return await previewCopyFiles(folder.path, patterns, client.language);
      // No rules of its own: what its .worktreeinclude would copy.
      const fallback = folderCopyPatterns({ path: folder.path, copyFiles: [] });
      return fallback.length
        ? { ...(await previewCopyFiles(folder.path, fallback, client.language)), source: "worktreeinclude" }
        : await previewCopyFiles(folder.path, []);
    },
    get_project: ({ need }) => getProjectDetail(ctx.home, need("id")),
    save_project: async ({ str, bool, strings, record, params }) => {
      const env = record("env");
      const existingId = str("id");
      const isNew = !existingId;
      const prevProject = existingId ? loadProjects(ctx.home).find((p) => p.id === existingId) : undefined;
      let folders: (string | ProjectFolderInput)[] | undefined;
      if (params.folders !== undefined && params.folders !== null) {
        if (!Array.isArray(params.folders)) throw invalidParams("folders must be an array");
        folders = params.folders.map((item) => {
          if (typeof item === "string") return item;
          if (!item || typeof item !== "object" || Array.isArray(item) || typeof (item as { path?: unknown }).path !== "string") {
            throw invalidParams("each folder must be a path string or { path, base?, worktree? }");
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
        serverEnv(ctx.home),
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
        await invalidateWarmWorktree(savedProject, serverEnv(ctx.home), prevProject ? [prevProject.repo] : []);
      }
      void commitProjectsHome(ctx.home, `app: ${id} ${isNew ? "add project" : "update settings"}`);
      ctx.projectsChanged();
      if (savedProject?.warmPool) ctx.scheduleWarmRefill(id);
      return { id };
    },
    remove_project: async ({ need }) => {
      const id = need("id");
      const prevProject = loadProjects(ctx.home).find((p) => p.id === id);
      await ctx.cancelWarmRefill(id);
      if (prevProject) await invalidateWarmWorktree(prevProject, serverEnv(ctx.home));
      removeProjectConfig(ctx.home, id);
      // A later project of the same name does not inherit what its sessions were allowed.
      ctx.secrets.setProjectGrants(id, []);
      void commitProjectsHome(ctx.home, `app: ${id} remove project`);
      ctx.projectsChanged();
      return {};
    },
  };
}
