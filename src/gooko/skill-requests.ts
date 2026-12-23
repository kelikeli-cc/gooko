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
import { carrySkillChoices, deleteSkill, getSkill, listSkills, makeSkillId, parseSkillId, saveSkill } from "../skills.ts";
import { makeParamHelpers, unknownRequest } from "./helpers.ts";

export function handleSkillRequest(
  home: GookoHome,
  method: MethodsIn<"skills">,
  params: Readonly<Record<string, unknown>>,
  client: ClientContext,
  /** Everyone on the host: a shared skill moved or deleted is gone for them too. */
  everyone: () => readonly string[] = () => [client.userId],
): unknown {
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
  // Who may have turned this skill off.
  const usersOf = (id: string) => (parseSkillId(id)?.scope === "shared" ? everyone() : [client.userId]);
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
      const name = need("name").trim();
      const project = str("project") || undefined;
      // A new skill never replaces one: only an assistant's save by name does (src/gooko/dialog-projects.ts).
      const id = makeSkillId(scope, name, project);
      if (!previousId && listSkills(home, gookoDir, projects, [], owner).some((s) => s.id === id))
        throw clientError(`A skill named “${name}” already exists here`, `这里已有名为「${name}」的技能`);
      const saved = saveSkill(home, gookoDir, {
        scope,
        project,
        name,
        description: need("description"),
        body: need("body"),
        disableModelInvocation: bool("disableModelInvocation"),
        previousId,
      });
      if (previousId && previousId !== saved.id) {
        carrySkillChoices(home, [client.userId], previousId, saved.id);
        // Off for others too when it is still shared; their choice goes when it is no longer theirs to use.
        carrySkillChoices(home, usersOf(previousId), previousId, scope === "shared" ? saved.id : undefined);
      }
      return { skill: listSkills(home, gookoDir, projects, disabled(), owner).find((s) => s.id === saved.id) };
    }
    case "delete_skill": {
      const id = need("id");
      mayChange(parseSkillId(id)?.scope, parseSkillId(id)?.project);
      deleteSkill(home, gookoDir, id);
      carrySkillChoices(home, usersOf(id), id);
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
