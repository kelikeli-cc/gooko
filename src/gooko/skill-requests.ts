// The app's skill requests. Everyone uses the shared and built-in skills and manages their own (their Gooko's, their
// projects'); shared skills are the owner's to edit. Which skills are on is each person's own (docs/multi-user.md §0).

import { projectOwner } from "../access.ts";
import { clientError, invalidParams } from "../client-errors.ts";
import { personGookoDir } from "../people.ts";
import { loadProjects } from "../projects.ts";
import type { SkillScope } from "../protocol.ts";
import { loadPersonSettings, savePersonSettings } from "../settings.ts";
import { carrySkillChoices, deleteSkill, getSkill, listSkills, makeSkillId, parseSkillId, saveSkill } from "../skills.ts";
import type { Answers, RequestCall } from "./answers.ts";
import type { GookoRequestContext } from "./requests.ts";

export function skillAnswers({ home, store }: Pick<GookoRequestContext, "home" | "store">, { client }: RequestCall): Answers<"skills"> {
  const gookoDir = personGookoDir(home, client.userId);
  const projects = loadProjects(home).filter((p) => p.userId === client.userId);
  const owner = client.role === "owner";
  const disabled = () => loadPersonSettings(home, client.userId).disabledSkills;
  const setDisabled = (next: readonly string[]) => savePersonSettings(home, client.userId, { disabledSkills: [...new Set(next)] });
  const notFound = (id: string) => clientError(`Skill not found: ${id}`, `找不到这个技能：${id}`, "not_found");
  /** Shared skills are the owner's to change. */
  const mayChangeIn = (scope: SkillScope | undefined) => {
    if (scope === "shared" && !owner) throw clientError("Only the admin can change shared skills", "只有管理员可以修改共享技能", "forbidden");
  };
  /** One there is already: a project's is its person's to change. */
  const mayChange = (id: string) => {
    const { scope, project } = parseSkillId(id) ?? {};
    mayChangeIn(scope);
    if (scope === "project" && projectOwner(home.root, project ?? "") !== client.userId) throw notFound(id);
  };
  // Who may have turned this skill off: a shared one moved or deleted is gone for everyone on the host.
  const usersOf = (id: string) => (parseSkillId(id)?.scope === "shared" ? store.accounts.listUsers().map((u) => u.id) : [client.userId]);
  return {
    "skills.list": () => ({ skills: listSkills(home, gookoDir, projects, disabled(), owner) }),
    "skills.get": ({ need }) => ({ skill: getSkill(home, gookoDir, projects, disabled(), need("id"), owner) }),
    "skills.save": ({ str, bool, need }) => {
      const scope = need("scope") as Exclude<SkillScope, "builtin">;
      if (scope !== "assistant" && scope !== "shared" && scope !== "project")
        throw clientError(`Invalid skill scope: ${String(scope)}`, `无效的技能层级：${String(scope)}`, "invalid_params");
      const previousId = str("previousId") || undefined;
      mayChangeIn(scope);
      if (previousId) mayChange(previousId);
      const name = need("name").trim();
      const project = str("projectId") || undefined;
      // A new skill never replaces one: only an assistant's save by name does (src/gooko/dialog-projects.ts).
      const id = makeSkillId(scope, name, project);
      if (!previousId && listSkills(home, gookoDir, projects, [], owner).some((s) => s.id === id))
        throw clientError(`A skill named “${name}” already exists here`, `这里已有名为「${name}」的技能`, "conflict");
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
    },
    "skills.delete": ({ need }) => {
      const id = need("id");
      mayChange(id);
      deleteSkill(home, gookoDir, id);
      carrySkillChoices(home, usersOf(id), id);
      return { deleted: id };
    },
    "skills.setEnabled": ({ bool, need }) => {
      const id = need("id");
      const enabled = bool("enabled");
      if (enabled === undefined) throw invalidParams("enabled is required");
      if (!listSkills(home, gookoDir, projects, disabled(), owner).some((s) => s.id === id)) throw notFound(id);
      setDisabled(enabled ? disabled().filter((s) => s !== id) : [...disabled(), id]);
      return { id, enabled };
    },
  };
}
