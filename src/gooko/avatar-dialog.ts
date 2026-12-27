// How Gooko and the assistants change how they look (docs/multi-user.md D12): `design_avatars` draws six to show the
// person, `set_assistant_avatar` saves the one they chose. Gooko may change its own and its person's assistants'; an
// assistant only its own.
import { assistantSlugFromId } from "../assistant.ts";
import { designAvatars } from "../avatar.ts";
import { type AvatarOwner, describeAvatar } from "../avatar-spec.ts";
import { resolveAvatarInput, syncAvatarRef } from "../avatar-store.ts";
import { clientError } from "../client-errors.ts";
import { mainOf } from "../people.ts";
import type { AssistantInfo } from "../protocol.ts";
import type { ConversationRow } from "../store.ts";
import type { GookoDialogContext } from "./dialog.ts";
import { readIdentity, saveIdentity } from "./identity.ts";

export async function handleAvatarDialog(ctx: GookoDialogContext, row: ConversationRow, _method: string, input: Record<string, unknown>): Promise<unknown> {
  const text = (key: string) => (typeof input[key] === "string" && (input[key] as string).trim() ? (input[key] as string).trim() : undefined);

  const target = whose(ctx, row, text("target"));
  const owner: AvatarOwner = target ? "assistant" : "main";
  const seed = text("avatar_seed");
  const choice = typeof input.avatar_choice === "number" ? input.avatar_choice : undefined;
  const preset = text("preset");
  const imagePath = text("image_path");
  const given = [preset, seed ?? choice, imagePath].filter((v) => v !== undefined).length;
  if (given !== 1) throw new Error("Give one of: preset, avatar_seed with avatar_choice, image_path");
  let raw: unknown;
  if (preset) {
    if (preset !== "gooko" && preset !== "starlight" && preset !== "initials") throw new Error("preset is gooko, starlight or initials");
    if (preset === "initials" && owner === "main") throw new Error("Gooko shows a picture, not initials: use preset gooko for its own");
    raw = preset === "initials" ? null : { kind: "preset", id: preset };
  } else if (imagePath) {
    raw = { kind: "image", path: imagePath };
  } else {
    if (!seed || choice === undefined) throw new Error("avatar_seed and avatar_choice must be given together");
    const art = designAvatars(seed)[choice - 1];
    if (!art) throw new Error("avatar_choice must be 1-6");
    raw = { kind: "art", art };
  }
  const avatar = await resolveAvatarInput(ctx.home, ctx.store, row.userId, raw, owner);
  if (target) {
    const saved = await ctx.saveAssistant({ id: target.id, name: target.name, avatar, userId: row.userId });
    return { assistant: saved.name, avatar: describeAvatar(saved.avatar, "assistant"), note: "Saved: the apps show it now." };
  }
  const identity = saveIdentity(ctx.home, row.userId, { avatar });
  syncAvatarRef(ctx.home, ctx.store, mainOf(row.userId), identity.avatar);
  ctx.host.listChanged();
  return { assistant: identity.name, avatar: describeAvatar(identity.avatar, "main"), note: "Saved: the apps show it now." };
}

/** The assistant `target` names (undefined: the person's own Gooko); an assistant may only name itself. */
function whose(ctx: GookoDialogContext, row: ConversationRow, target: string | undefined): AssistantInfo | undefined {
  const wanted = target?.replace(/^@/, "").toLowerCase();
  const mainName = readIdentity(ctx.home, row.userId).name.toLowerCase();
  if (row.kind === "main" && (!wanted || wanted === "self" || wanted === mainName)) return undefined;
  const own = ctx.assistants().filter((a) => a.userId === row.userId);
  const self = row.kind === "assistant" ? own.find((a) => a.id === assistantSlugFromId(row.id)) : undefined;
  if (row.kind === "assistant") {
    if (wanted && wanted !== "self" && wanted !== self?.id && wanted !== self?.name.toLowerCase()) {
      throw clientError("An assistant may only change its own avatar", "助手只能换自己的头像");
    }
    if (!self) throw new Error("This assistant is gone");
    return self;
  }
  // "main" or "gooko" is the person's Gooko unless an assistant has that name.
  const found = own.find((a) => a.id === wanted || a.name.toLowerCase() === wanted);
  if (!found && (wanted === "main" || wanted === "gooko")) return undefined;
  if (!found) throw clientError(`No such assistant: ${target}`, `没有这个助手：${target}`, "not_found");
  return found;
}
