// Assistant, identity, user-context, and member-messaging bridge dialog handlers.
import { randomBytes } from "node:crypto";
import { assistantDir, readAssistant, saveUserContext, userContextSoftWarning, userFile } from "../assistant.ts";
import { describeAvatar } from "../avatar-spec.ts";
import { clientError } from "../client-errors.ts";
import { mainOf } from "../people.ts";
import { saveReplyLanguage } from "../reply-language.ts";
import { resolveAssistantSender } from "../sender-tag.ts";
import { briefWithPersonWords, requestNote } from "../sessions/news.ts";
import type { ConversationRow } from "../store.ts";
import type { DialogTools, GookoDialogContext } from "./dialog.ts";
import { findPerson, memberMessage, memberMessageAllowed, renewOtherGookos } from "./dialog-access.ts";
import { clip, lastAssistantFromEntries, MAIN } from "./helpers.ts";
import { readIdentity, saveIdentity } from "./identity.ts";

const ASSISTANT_METHODS = new Set([
  "assistant_digest",
  "save_assistant",
  "send_to_assistant",
  "notify_assistant",
  "set_identity",
  "send_to_member",
  "save_user_context",
]);

export function isAssistantDialogMethod(method: string): boolean {
  return ASSISTANT_METHODS.has(method);
}

export async function handleAssistantDialog(
  ctx: GookoDialogContext,
  row: ConversationRow,
  method: string,
  input: Record<string, unknown>,
  tools: DialogTools,
): Promise<unknown> {
  const { text, ownMain, ownAssistants, ownAssistant, handedWords } = tools;
  const resolvePeerAssistant = (raw: string): { id: string; conversationId: string; name: string; description: string; model?: string } => {
    // By id (`main` for the person's Gooko), or by name: a person's assistants each have their own.
    const target = raw.trim().replace(/^@/, "").toLowerCase();
    const mainName = readIdentity(ctx.home, row.userId).name;
    if (target === MAIN || target === mainName.toLowerCase() || target === ownMain) {
      if (row.id === ownMain) throw clientError("You cannot message or look up yourself", "不能给自己发消息或查询自己");
      return { id: MAIN, conversationId: ownMain, name: mainName, description: "Oversees everything: personal projects and personal matters" };
    }
    const cfg = ownAssistant(target) ?? ownAssistants().find((a) => a.name.toLowerCase() === target);
    if (!cfg) throw clientError(`No such assistant: ${raw}`, `没有这个助手：${raw}`);
    if (cfg.conversationId === row.id) throw clientError("You cannot message or look up yourself", "不能给自己发消息或查询自己");
    return cfg;
  };

  switch (method) {
    case "assistant_digest": {
      const peer = resolvePeerAssistant(text("assistant")!);
      const recent = ctx.store.entries(peer.conversationId, 30);
      const last = lastAssistantFromEntries(recent);
      const pendingQuestions = ctx.host.isRunning(peer.conversationId) ? [] : ctx.store.attention.questionSummaries(peer.conversationId);
      const openUpdateRow = ctx.host.isRunning(peer.conversationId)
        ? undefined
        : ctx.store.attention.openRows(peer.conversationId).find((r) => r.kind === "update");
      const openUpdate = openUpdateRow ? (openUpdateRow.payload as { readonly request: string; readonly behind: number }) : undefined;
      const pendingSecret = ctx.store.attention.firstOpenSecret(peer.conversationId);
      const fullConfig = row.kind === "main" && peer.id !== MAIN ? readAssistant(ctx.home, row.userId, peer.id) : undefined;
      return {
        id: peer.id,
        name: peer.name,
        description: peer.description,
        ...(fullConfig ? { avatar: describeAvatar(fullConfig.avatar, "assistant") } : {}),
        model: peer.model,
        ...(fullConfig?.thinking ? { thinking: fullConfig.thinking } : {}),
        ...(fullConfig ? { dir: assistantDir(ctx.home, row.userId, peer.id), soul: fullConfig.soul } : {}),
        running: ctx.host.isRunning(peer.conversationId),
        last_reply: last ? clip(last.text, 3000) : undefined,
        last_error: last?.error,
        ...(pendingQuestions.length > 0 ? { pending_questions: pendingQuestions } : {}),
        ...(openUpdate ? { pending_update: { request: openUpdate.request, behind: openUpdate.behind } } : {}),
        ...(pendingSecret ? { pending_secret: { name: pendingSecret.name, ...(pendingSecret.label ? { label: pendingSecret.label } : {}) } } : {}),
      };
    }
    case "save_assistant": {
      const rawId = text("id", false)?.toLowerCase();
      const existing = rawId ? ownAssistant(rawId) : undefined;
      if (rawId && !existing) throw clientError(`No such assistant: ${rawId} (leave id out to create one)`, `没有这个助手：${rawId}（新建时不用传 id）`);
      const name = text("name", !existing) ?? existing!.name;
      const assistant = await ctx.saveAssistant({
        id: rawId,
        name,
        description: typeof input.description === "string" ? input.description : undefined,
        soul: typeof input.soul === "string" ? input.soul : undefined,
        model: typeof input.model === "string" ? input.model : undefined,
        thinking: typeof input.thinking === "string" ? input.thinking : undefined,
        userId: row.userId,
      });
      return {
        assistant,
        created: !existing,
        dir: assistantDir(ctx.home, row.userId, assistant.id),
      };
    }
    case "send_to_assistant": {
      const peer = resolvePeerAssistant(text("assistant")!);
      const conv = ctx.store.conversation(peer.conversationId);
      if (!conv || conv.status === "archived") throw clientError(`Assistant conversation unavailable: ${peer.id}`, `助手对话不可用：${peer.id}`);
      if (input.only_if_running === true && !ctx.host.isRunning(peer.conversationId)) {
        return { sent: false, assistant: peer.id, reason: "not_running", note: "Assistant is not currently running a turn; nothing was sent." };
      }
      const words = handedWords(0);
      const message = briefWithPersonWords(text("message")!, words.said);
      const heldPending = ctx.store.attention.checkPeerHold(peer.conversationId, row.id, ctx.host.isRunning(peer.conversationId));
      if (heldPending) return heldPending;
      const prevFollowUp = conv.followUp;
      const prevOwner = conv.ownerConversation;
      const setFollow = typeof input.follow_up_on_complete === "boolean" ? input.follow_up_on_complete : row.kind === "main";
      ctx.store.setFollowUp(peer.conversationId, setFollow);
      if (setFollow) ctx.store.setOwnerConversation(peer.conversationId, row.id);
      const sender = resolveAssistantSender(ctx.home, ctx.store, row.id);
      const onlyIfRunning = input.only_if_running === true;
      const ack = await ctx.host.command(
        `gooko-asst-${randomBytes(6).toString("hex")}`,
        peer.conversationId,
        {
          type: input.mode === "steer" ? "steer" : "prompt",
          message,
          ...(words.files.length ? { fileIds: words.files.map((f) => ({ id: f.id, name: f.name })) } : {}),
        },
        ctx.host.lastClient(row.id),
        { kind: "assistant", conversationId: row.id },
        false,
        {
          origin: `assistant:${row.id}`,
          intent: "peer",
          sender,
          details: { kind: "peer", assistantId: sender.id, conversationId: sender.conversationId, name: sender.name },
          includeAssistantPrefix: true,
          ...(onlyIfRunning ? { onlyIfRunning: true } : {}),
        },
      );
      if (ack.t === "ack" && ack.status !== "failed") {
        ctx.onAssistantSent?.(row.id, peer.conversationId);
        return { sent: true, assistant: peer.id, disposition: ack.disposition ?? "queued" };
      }
      ctx.store.setFollowUp(peer.conversationId, prevFollowUp);
      if (setFollow) ctx.store.setOwnerConversation(peer.conversationId, prevOwner);
      if (onlyIfRunning && ack.t === "ack" && ack.error === "not_running") {
        return { sent: false, assistant: peer.id, reason: "not_running", note: "Assistant is not currently running a turn; nothing was sent." };
      }
      return { sent: false, error: ack.t === "ack" ? ack.error : "unexpected" };
    }
    case "notify_assistant": {
      const peer = resolvePeerAssistant(text("assistant")!);
      const conv = ctx.store.conversation(peer.conversationId);
      if (!conv || conv.status === "archived") throw clientError(`Assistant conversation unavailable: ${peer.id}`, `助手对话不可用：${peer.id}`);
      const message = text("message")!;
      // A subject of its own, not the session's: a request is no result of it, so it waits for no batch, no later note
      // or word of the person's replaces it, and the session's task does not count as handing back its result.
      ctx.noteTo(peer.conversationId, `request:${row.id}:${randomBytes(6).toString("hex")}`, requestNote(row.title, row.id, message), {
        wake: true,
        priority: "action",
        details: { kind: "request", conversationId: row.id, title: row.title, message },
      });
      return { sent: true, assistant: peer.name, note: `${peer.name} takes it up as soon as it is free. It is passed on, not done.` };
    }
    case "set_identity": {
      if (row.kind !== "main") throw new Error("set_identity is only for Gooko");
      const nextName = text("name", false);
      const hasSoul = typeof input.soul === "string";
      const before = readIdentity(ctx.home, row.userId).name;
      const identity = saveIdentity(ctx.home, row.userId, {
        ...(nextName ? { name: nextName } : {}),
        ...(hasSoul ? { soul: input.soul as string } : {}),
      });
      ctx.store.setTitle(row.id, identity.name);
      ctx.host.listChanged();
      // Name and SOUL.md are baked into Pi's launch prompt, so recycle after this turn settles to apply them next turn.
      if (nextName || hasSoul) void ctx.host.recycle(row.id).catch(() => undefined);
      if (identity.name !== before) renewOtherGookos(ctx.store, row.userId, (id) => ctx.host.recycle(id));
      return {
        name: identity.name,
        note: "Saved. Your new name shows in the apps now; the impression applies from your next turn.",
      };
    }
    case "send_to_member": {
      if (row.kind !== "main") throw new Error("send_to_member is only for Gooko");
      const target = findPerson(ctx.store, row.userId, text("member")!);
      if (!memberMessageAllowed(row.userId, target.id))
        throw clientError(`Enough messages to ${target.name} this hour; pass this on later`, `这一小时给 ${target.name} 传的话够多了，晚点再传`);
      const sender = ctx.store.accounts.user(row.userId)?.name ?? "";
      const senderGooko = readIdentity(ctx.home, row.userId).name;
      const message = memberMessage(sender, senderGooko, text("message")!);
      ctx.noteTo(mainOf(target.id), `member:${row.userId}:${Date.now()}`, message, {
        wake: true,
        details: { kind: "member", person: sender, assistant: senderGooko },
      });
      return { sent: true, to: target.name, assistant: readIdentity(ctx.home, target.id).name };
    }
    case "save_user_context": {
      if (typeof input.content !== "string") throw new Error("content must be a string");
      saveUserContext(ctx.home, row.userId, input.content);
      const language = saveReplyLanguage(ctx.home, row.userId, input.reply_language);
      const warning = userContextSoftWarning(input.content);
      return {
        path: userFile(ctx.home, row.userId),
        chars: input.content.length,
        ...(warning ? { warning } : {}),
        ...(language !== undefined ? { replyLanguage: language || "(the language they write in)" } : {}),
        note: "Saved to USER.md. Takes effect on the next turn in this conversation and in new coding sessions.",
      };
    }
    default:
      throw new Error(`unknown assistant dialog method ${method}`);
  }
}
