// Client secret-management request handlers (`list_secrets`, `submit_secret`, `set_project_secrets`,
// `cancel_secret_request`, `delete_secret`, `revoke_conversation_secrets`). Plaintext values never enter chat history or logs.
import { clientError, errorText, localizer, pick } from "../client-errors.ts";
import { makeParamHelpers, unknownRequest } from "../gooko/helpers.ts";
import type { GookoRequestContext } from "../gooko/requests.ts";
import type { ClientContext, QueuedSender, SecretOutcomeDetail } from "../protocol.ts";
import { allowRoutineSecrets, refreshRoutineSecretNotices, routineRev } from "../routines/secrets.ts";
import type { MethodsIn } from "../shared/methods.ts";
import { normalizeSecretScope } from "./secrets.ts";

export function handleSecretRequest(
  ctx: GookoRequestContext,
  method: MethodsIn<"secrets">,
  params: Readonly<Record<string, unknown>>,
  key: string,
  client: ClientContext,
): unknown {
  const { str, bool, need } = makeParamHelpers(params);
  const snapshot = (conversationId?: string) =>
    ctx.secrets.listSnapshot({
      conversationId,
      conversationTitle: (id) => ctx.store.conversation(id)?.title,
    });

  switch (method) {
    case "list_secrets": {
      const conversation = str("conversation")?.trim() || undefined;
      return snapshot(conversation);
    }
    case "submit_secret": {
      const conversation = str("conversation")?.trim() || undefined;
      const requestId = str("requestId")?.trim() || undefined;
      const name = need("name");
      const rawValue = str("value");
      const useExisting = bool("useExisting") === true;
      const scope = normalizeSecretScope(str("scope"), conversation ? "session" : "permanent");
      const label = str("label");
      const note = str("note");
      const notifyAgent = bool("notifyAgent");
      // The owner ticked "also allow routine …" on the card: only for a saved (permanent) secret.
      const routineId = str("routine")?.trim() || undefined;
      const routine = routineId ? ctx.store.getSchedule(routineId) : undefined;
      if (routineId && !routine) throw clientError(`Scheduled task not found: ${routineId}`, `找不到这个定时任务：${routineId}`);
      if (routine && !useExisting && scope !== "permanent") throw clientError("Scheduled tasks can only use saved secrets", "定时任务只能用长期保存的密钥");
      // The tick belongs to the card still on screen and covers the routine as that card showed it: an expired or
      // replaced card, or a routine edited since, is allowed in Settings instead.
      if (routine) {
        const card = conversation ? ctx.secrets.findPendingRequest(conversation, requestId, name) : undefined;
        const same = card && card.name === name && (!requestId || card.id === requestId) && card.routine?.id === routine.id;
        if (!same)
          throw clientError(
            `This card has expired. Allow “${routine.name}” in Settings → Schedules.`,
            `这张卡片已失效，请前往「设置 → 定时任务」允许「${routine.name}」使用`,
          );
        if (card.routine?.rev !== routineRev(routine)) {
          throw clientError(
            `Scheduled task “${routine.name}” changed after this card appeared. Check it in Settings → Schedules before allowing it.`,
            `定时任务「${routine.name}」在卡片出现后已修改，请前往「设置 → 定时任务」确认后再允许`,
          );
        }
      }

      const conv = conversation ? ctx.store.conversation(conversation) : undefined;
      if (conversation && (!conv || conv.status === "archived")) {
        throw clientError(`Conversation not found: ${conversation}`, `找不到这个对话：${conversation}`);
      }
      // The owner ticked "all sessions of this project" on the card: a saved secret, from the card still on screen (the
      // server put the project there: a session's own, or one of the person's an assistant asked for); a stale card is
      // granted in the project's settings instead.
      const projectId = str("project")?.trim() || undefined;
      const projectCard = projectId && conversation ? ctx.secrets.findPendingRequest(conversation, requestId, name) : undefined;
      if (projectId) {
        if (!useExisting && scope !== "permanent") throw clientError("Only a saved secret can be allowed for a project", "只有长期保存的密钥能授权给整个项目");
        const same =
          projectCard?.name === name &&
          (!requestId || projectCard.id === requestId) &&
          projectCard.project?.id === projectId &&
          (conv?.kind !== "session" || conv.project === projectId);
        if (!same) throw clientError("This card has expired. Allow the secret in the project’s settings.", "这张卡片已失效，请前往项目设置授权");
      }

      const say = localizer(client.language);
      let scopeSummary: string;
      if (useExisting) {
        if (!conversation) throw clientError("Allowing a saved secret needs a conversation", "授权已有密钥需要指定对话");
        ctx.secrets.authorizePermanentForConversation(conversation, name, label);
        scopeSummary = say("saved secret authorized for this conversation", "已授权本次对话使用已保存的密钥");
      } else {
        if (!rawValue) throw clientError("The secret cannot be empty", "密钥内容不能为空");
        if (scope === "permanent") {
          ctx.secrets.savePermanent({ name, value: rawValue, label, note });
          if (conversation) ctx.secrets.authorizePermanentForConversation(conversation, name, label);
          scopeSummary = say("saved", "已长期保存");
        } else {
          if (!conversation) throw clientError("A temporary secret must belong to a conversation", "临时密钥需要绑定到具体对话");
          ctx.secrets.saveTemporary({ conversationId: conversation, name, value: rawValue, scope, label });
          scopeSummary =
            scope === "hour"
              ? say("for 1 hour, kept in memory", "临时有效（1 小时，仅存内存）")
              : say("this conversation only, kept in memory", "仅本次对话有效（仅存内存）");
        }
      }
      const grantedProject = projectId ? projectCard?.project : undefined;
      if (projectId) ctx.secrets.grantProject(projectId, name);
      // The secret is stored by now: a routine that cannot be saved must not look like the secret was refused.
      let allowed = false;
      let allowError: unknown;
      try {
        if (routine) allowRoutineSecrets(ctx, routine.id, [name]);
        allowed = Boolean(routine);
      } catch (error) {
        allowError = error;
      }
      if (!allowed && (useExisting || scope === "permanent")) refreshRoutineSecretNotices(ctx, client.userId);

      let clearedPending = false;
      if (conversation) {
        const pending = ctx.secrets.findPendingRequest(conversation, requestId, name);
        const offered = pending?.name === name ? pending.routine : undefined;
        if (pending) {
          ctx.secrets.clearPendingRequest(conversation, pending.id, "answered", key, { deferUnblocked: true });
          clearedPending = true;
        }
        if (!clearedPending && requestId) ctx.host.broadcastDock(conversation);
        const shouldNotify = notifyAgent ?? (clearedPending || Boolean(requestId));
        const routineNote =
          allowed && routine
            ? say(`Scheduled task “${routine.name}” may use it`, `已允许定时任务「${routine.name}」使用`)
            : offered || routine
              ? say(
                  `Scheduled task “${(routine ?? offered)?.name}” may not use it yet; allow it from the notice in the conversation or in Settings → Schedules`,
                  `未允许定时任务「${(routine ?? offered)?.name}」使用，请在对话里的提示或「设置 → 定时任务」中手动允许`,
                )
              : "";
        const projectNote = grantedProject
          ? say(`Every session of project “${grantedProject.title}” may use it from now on`, `以后项目「${grantedProject.title}」的所有会话都可以用`)
          : "";
        const mainNote = useExisting
          ? say(`Authorized saved secret “${name}” for this conversation`, `已授权本次对话使用已保存的密钥「${name}」`)
          : say(`Authorized secret “${name}” (${scopeSummary})`, `已授权密钥「${name}」（${scopeSummary}）`);
        const parts = [mainNote, routineNote, projectNote].filter(Boolean);
        const safeMessage = shouldNotify
          ? parts.length > 1
            ? `${parts.join(client.language === "zh-CN" ? "。" : ". ")}${client.language === "zh-CN" ? "。" : "."}`
            : parts[0]
          : undefined;
        wakeAfterSecrets(ctx, conversation, `secret-${key}`, safeMessage, client, safeMessage ? { name, action: "authorized" } : undefined, "answered");
      }

      if (routine && allowError !== undefined)
        throw clientError(
          `Secret saved, but couldn’t authorize scheduled task “${routine.name}”: ${errorText(allowError, "en")}`,
          `密钥已保存，但未能授权定时任务「${routine.name}」使用：${errorText(allowError, "zh-CN")}`,
        );
      return {
        ok: true,
        name,
        scope: useExisting ? "permanent" : scope,
        ...(routine ? { routine: routine.id } : {}),
        ...(grantedProject ? { project: grantedProject.id } : {}),
        snapshot: snapshot(conversation),
      };
    }
    case "set_project_secrets": {
      // The person's own choice in the project's settings; no agent tool reaches this (project.json is theirs to edit).
      const id = need("id");
      ctx.project(id);
      if (!Array.isArray(params.names) || params.names.some((n) => typeof n !== "string")) throw new Error("names must be an array of strings");
      const secrets = ctx.secrets.setProjectGrants(id, params.names as string[]);
      return { id, secrets, snapshot: snapshot() };
    }
    case "cancel_secret_request": {
      const conversation = need("conversation");
      const requestId = str("requestId")?.trim() || undefined;
      const notifyAgent = bool("notifyAgent") !== false;
      const cleared = ctx.secrets.clearPendingRequest(conversation, requestId, "cancelled", key, { deferUnblocked: true });
      if (!cleared) ctx.host.broadcastDock(conversation);
      if (cleared && ctx.store.conversation(conversation)) {
        wakeAfterSecrets(
          ctx,
          conversation,
          `secret-cancel-${key}`,
          notifyAgent
            ? pick({ en: `Providing the secret \`${cleared.name}\` was cancelled`, zh: `已取消提供密钥 \`${cleared.name}\`` }, client.language)
            : undefined,
          client,
          notifyAgent ? { name: cleared.name, action: "cancelled" } : undefined,
          "cancelled",
        );
      } else if (cleared) {
        ctx.store.attention?.notifyUnblockedIfClear(conversation, "cancelled");
      }
      return { ok: true, cancelled: Boolean(cleared) };
    }
    case "delete_secret": {
      const name = need("name");
      const rawScope = str("scope") ?? "permanent";
      const conversation = str("conversation")?.trim() || undefined;
      if (rawScope === "permanent") {
        ctx.secrets.deletePermanent(name);
        refreshRoutineSecretNotices(ctx, client.userId);
      } else if (rawScope === "temporary") {
        ctx.secrets.deleteTemporary(name, conversation);
      } else {
        throw clientError(`Invalid secret scope: ${rawScope}`, `无效的密钥范围：${rawScope}`);
      }
      return { ok: true, snapshot: snapshot(conversation) };
    }
    case "revoke_conversation_secrets": {
      const conversation = str("conversation")?.trim() || undefined;
      const name = str("name")?.trim() || undefined;
      const scope = str("scope")?.trim() || undefined;
      if (scope !== undefined && scope !== "temporary" && scope !== "all") {
        throw clientError(`Invalid clear scope: ${scope}`, `无效的清除范围：${scope}`);
      }
      const temporaryOnly = scope === "temporary";
      const revoked = ctx.secrets.revokeConversation(conversation, name, { temporaryOnly });
      return { ok: true, revoked, snapshot: snapshot(conversation) };
    }
    default:
      return unknownRequest(method);
  }
}

/**
 * Tells the agent what the owner did with its secret prompts: kept while more prompts wait, then all at once (one wake,
 * not one per prompt).
 */
function wakeAfterSecrets(
  ctx: GookoRequestContext,
  conversation: string,
  key: string,
  note: string | undefined,
  client: ClientContext,
  item?: SecretOutcomeDetail,
  resolution: "answered" | "cancelled" = "answered",
): void {
  const outcome = ctx.secrets.notePendingOutcome(conversation, note, item);
  if (!outcome) {
    ctx.store.attention?.notifyUnblockedIfClear(conversation, resolution);
    return;
  }
  const busy = ctx.host.isBusy(conversation);
  const sender: QueuedSender = {
    kind: "system",
    id: "secret",
    conversationId: conversation,
    name: pick({ en: "Secret", zh: "密钥" }, client.language),
  };
  const message = outcome.notes.join("\n");
  void ctx.host
    .command(key, conversation, { type: busy ? "follow_up" : "prompt", message }, client, { kind: "owner", continuation: true }, false, {
      origin: "system",
      intent: "secret_resume",
      sender,
      details: { kind: "secret_resume", items: outcome.items },
    })
    .then((ack) => {
      if (ack.t === "ack" && ack.status === "failed") {
        console.error(`${new Date().toISOString()} secret wake failed for ${conversation}: ${ack.error ?? "unknown"}`);
        ctx.store.attention?.notifyUnblockedIfClear(conversation, resolution);
      }
    })
    .catch((error) => {
      console.error(`${new Date().toISOString()} secret wake error for ${conversation}:`, error);
      ctx.store.attention?.notifyUnblockedIfClear(conversation, resolution);
    });
}
