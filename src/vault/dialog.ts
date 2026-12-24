// An agent's secret tools (`list_available_secrets`, `request_secret`, `run_with_secrets`, extensions/secret-tools.ts):
// what this conversation may inject (src/vault/secrets.ts), and the card that asks its person for more.
import { resolve } from "node:path";
import { assistantSlugFromId } from "../assistant.ts";
import type { GookoDialogContext } from "../gooko/dialog.ts";
import { conversationEnv, piEnv } from "../home.ts";
import type { ResolveJobSecrets } from "../jobs/dialog.ts";
import { loadProjects } from "../projects.ts";
import { routineRev } from "../routines/secrets.ts";
import { scratchDir } from "../scratch.ts";
import type { ConversationRow } from "../store.ts";

/** What `start_job` may put in a command's environment: what `run_with_secrets` may, for the same conversation. */
export function jobSecrets(ctx: GookoDialogContext, row: ConversationRow): ResolveJobSecrets {
  const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
  const grants = row.kind === "session" && project?.userId === row.userId ? project.id : undefined;
  return (names) => ctx.secrets.resolveForExecution(row.id, names, grants);
}

export async function handleSecretDialog(ctx: GookoDialogContext, row: ConversationRow, method: string, input: Record<string, unknown>): Promise<unknown> {
  const project = row.project ? loadProjects(ctx.home).find((p) => p.id === row.project) : undefined;
  // A coding session may also use what its person allowed every session of its project (src/vault/secrets.ts).
  const grants = row.kind === "session" && project?.userId === row.userId ? project : undefined;
  if (method === "list_available_secrets") {
    return { ok: true, ...ctx.secrets.listForAgent(row.id, grants?.id) };
  }
  if (method === "request_secret") {
    const name = typeof input.name === "string" ? input.name : "";
    const label = typeof input.label === "string" ? input.label : undefined;
    const reason = typeof input.reason === "string" ? input.reason : undefined;
    const suggestedScope =
      input.suggestedScope === "session" || input.suggestedScope === "hour" || input.suggestedScope === "permanent" ? input.suggestedScope : undefined;
    const callId = typeof input.callId === "string" ? input.callId : undefined;
    // A routine this conversation may manage (main any, a specialist its own); otherwise the card offers nothing.
    const slug = row.kind === "assistant" ? assistantSlugFromId(row.id) : undefined;
    const asked = typeof input.routine === "string" && input.routine.trim() ? ctx.store.getSchedule(input.routine.trim()) : undefined;
    const mine = asked?.userId === row.userId && (!slug || asked.assistant === slug);
    const routine = asked && mine ? { id: asked.id, name: asked.name, rev: routineRev(asked) } : undefined;
    // Already allowed for the whole project: no card (unless asked for a routine too, which the card still offers).
    const granted = grants ? ctx.secrets.projectGrants(grants.id).includes(name.trim()) : false;
    if (grants && granted && input.routine === undefined) {
      return {
        ok: true,
        status: "already_authorized",
        name: name.trim(),
        note: `Your person allowed every session of project "${grants.title}" to use it: call run_with_secrets now, no card needed.`,
      };
    }
    // An assistant may ask for a project of its person too (the sessions it opens there will need it); a session's card
    // offers its own project anyway. Only the person can tick it.
    const projectId = row.kind !== "session" && typeof input.project === "string" ? input.project.trim() : "";
    const askedProject = projectId ? loadProjects(ctx.home).find((p) => p.id === projectId && p.userId === row.userId) : undefined;
    const askedGranted = askedProject ? ctx.secrets.projectGrants(askedProject.id).includes(name.trim()) : false;
    const offered = grants && !granted ? grants : askedProject && !askedGranted ? askedProject : undefined;
    try {
      const req = ctx.secrets.createPendingRequest({
        conversationId: row.id,
        name,
        label,
        reason,
        suggestedScope,
        callId,
        routine,
        ...(offered ? { project: { id: offered.id, title: offered.title } } : {}),
      });
      // The card on screen stays: a prompt asked while another waits comes after it (`AttentionStore.open` broadcasts the dock).
      const shown = ctx.secrets.getPendingRequest(row.id);
      const waiting = shown && shown.id !== req.id;
      return {
        ok: true,
        status: "awaiting_owner_secret",
        requestId: req.id,
        name: req.name,
        existsInKeychain: req.existsInKeychain,
        suggestedScope: req.suggestedScope,
        ...(input.routine === undefined
          ? {}
          : {
              routine: routine
                ? `The card offers the owner a checkbox to also allow routine "${routine.name}" to use it (saved permanently only). Only the owner can tick it.`
                : "No such routine here: the card does not offer to allow it.",
            }),
        ...(!projectId
          ? {}
          : {
              project: !askedProject
                ? "No such project of your person: the card does not offer to allow it."
                : askedGranted
                  ? `Every session of project "${askedProject.title}" may use it already; the card is for this conversation only.`
                  : `The card offers the owner a checkbox to also allow every session of project "${askedProject.title}" to use it (saved permanently only). Only the owner can tick it.`,
            }),
        note:
          (waiting
            ? "The card is queued: the owner sees the secret cards one after another, above the composer. "
            : "The secure secret input card is now displayed above the owner's composer. ") +
          "Do not ask for the value in plain chat; your turn stops automatically once all requested cards are opened, and you get one message once every card is handled.",
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  // run_with_secrets
  const rawSecrets = Array.isArray(input.secrets) ? input.secrets.filter((s): s is string => typeof s === "string") : [];
  const command = typeof input.command === "string" ? input.command : "";
  const rawCwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
  const reqCwd = rawCwd ? resolve(row.cwd, rawCwd) : row.cwd;
  const asked = typeof input.timeoutSec === "number" && Number.isFinite(input.timeoutSec) ? input.timeoutSec : undefined;
  const run = row.kind === "run" ? ctx.activeRuns.get(row.id) : undefined;
  const left = run ? Math.max(1, Math.floor((run.deadline - Date.now()) / 1000)) : undefined;
  // Within a routine, a command ends with the run at the latest (60 s is run_with_secrets' own default).
  const timeoutSec = left === undefined ? asked : Math.min(asked ?? 60, left);
  // The conversation's own launch environment (TMPDIR, GOOKO_ROUTINE_DIR, GOOKO_SHARED_DATA_DIR, GOOKO_EVIDENCE_DIR,
  // GOOKO_DIR_*, PATH, proxy), matching what `bash` and `start_job` see; fall back when no Pi child is live.
  const launch = ctx.host.launchEnv?.(row.id);
  const baseEnv: NodeJS.ProcessEnv = launch
    ? { ...launch, TMPDIR: launch.TMPDIR || scratchDir(ctx.home, row.id) }
    : { ...conversationEnv(ctx.home), ...(project?.env ?? {}), ...piEnv(ctx.home), TMPDIR: scratchDir(ctx.home, row.id) };
  return await ctx.secrets.runWithSecrets({
    conversationId: row.id,
    secrets: rawSecrets,
    command,
    cwd: reqCwd,
    baseEnv,
    timeoutSec,
    ...(grants ? { project: grants.id } : {}),
  });
}
