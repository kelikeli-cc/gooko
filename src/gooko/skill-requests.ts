// The app's skill requests. Everyone uses the shared and built-in skills and manages their own (their Gooko's, their
// projects'); shared skills are the owner's to edit. Which skills are on is each person's own (docs/multi-user.md §0).

import { projectOwner } from "../access.ts";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { personGookoDir } from "../people.ts";
import { loadProjects } from "../projects.ts";
import type { ClientContext, SkillScope } from "../protocol.ts";
import { loadPersonSettings, savePersonSettings } from "../settings.ts";
import type { MethodsIn } from "../shared/methods.ts";
import { deleteSkill, getSkill, listSkills, parseSkillId, saveSkill } from "../skills.ts";
import { makeParamHelpers, unknownRequest } from "./helpers.ts";

export function handleSkillRequest(home: GookoHome, method: MethodsIn<"skills">, params: Readonly<Record<string, unknown>>, client: ClientContext): unknown {
  const { str, bool, need } = makeParamHelpers(params);
  const gookoDir = personGookoDir(home, client.userId);
  const projects = loadProjects(home).filter((p) => p.userId === client.userId);
  const owner = client.role === "owner";
  const disabled = () => loadPersonSettings(home, client.userId).disabledSkills;
  const setDisabled = (next: readonly string[]) => savePersonSettings(home, client.userId, { disabledSkills: [...new Set(next)] });
  // Shared skills are the owner's to change; a project's, its person's (the `project` param is checked in access.ts).
  const mayChange = (scope: SkillScope | undefined, project?: string) => {
    if (scope === "shared" && !owner) throw clientError("Only the admin can change shared skills", "只有管理员可以修改共享技能");
    if (scope === "project" && project && projectOwner(home.root, project) !== client.userId)
      throw clientError(`Project not found: ${project}`, `找不到这个项目：${project}`);
  };
  switch (method) {
    case "list_skills":
      return { skills: listSkills(home, gookoDir, projects, disabled(), owner) };
    case "get_skill":
      return { skill: getSkill(home, gookoDir, projects, disabled(), need("id"), owner) };
    case "save_skill": {
      const scope = need("scope") as Exclude<SkillScope, "builtin">;
      if (scope !== "assistant" && scope !== "shared" && scope !== "project")
        throw clientError(`Invalid skill scope: ${String(scope)}`, `无效的技能层级：${String(scope)}`);
      const previousId = str("previousId") || undefined;
      mayChange(scope, str("project"));
      if (previousId) mayChange(parseSkillId(previousId)?.scope, parseSkillId(previousId)?.project);
      const saved = saveSkill(home, gookoDir, {
        scope,
        project: str("project") || undefined,
        name: need("name"),
        description: need("description"),
        body: need("body"),
        disableModelInvocation: bool("disableModelInvocation"),
        previousId,
      });
      if (previousId && previousId !== saved.id && disabled().includes(previousId)) setDisabled(disabled().map((s) => (s === previousId ? saved.id : s)));
      return { skill: listSkills(home, gookoDir, projects, disabled(), owner).find((s) => s.id === saved.id) };
    }
    case "delete_skill": {
      const id = need("id");
      mayChange(parseSkillId(id)?.scope, parseSkillId(id)?.project);
      deleteSkill(home, gookoDir, id);
      if (disabled().includes(id)) setDisabled(disabled().filter((s) => s !== id));
      return { deleted: id };
    }
    case "toggle_skill": {
      const id = need("id");
      const enabled = bool("enabled");
      if (enabled === undefined) throw new Error("enabled is required");
      setDisabled(enabled ? disabled().filter((s) => s !== id) : [...disabled(), id]);
      return { id, enabled };
    }
    default:
      return unknownRequest(method);
  }
}
