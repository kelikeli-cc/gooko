// A person's own Gooko as they shaped it (docs/multi-user.md D12): its name, its avatar and its impression (SOUL.md),
// kept in its home (`identity.json` beside SOUL.md). Without one it is the default Gooko.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write.ts";
import { avatarSvg, designAvatars } from "../avatar.ts";
import { storedAvatar } from "../avatar-spec.ts";
import { resolveAvatarInput, syncAvatarRef } from "../avatar-store.ts";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { mainOf, personAssistantsDir, personGookoDir } from "../people.ts";
import type { AvatarArt, AvatarSpec } from "../protocol.ts";
import type { Store } from "../store.ts";

export const DEFAULT_GOOKO_NAME = "Gooko";
const MAX_SOUL_CHARS = 20_000;

export interface GookoIdentity {
  readonly name: string;
  /** Left out: Gooko's own picture. */
  readonly avatar?: AvatarSpec;
}

const identityFile = (home: Pick<GookoHome, "root">, userId: string) => join(personGookoDir(home, userId), "identity.json");
const soulFile = (home: Pick<GookoHome, "root">, userId: string) => join(personGookoDir(home, userId), "SOUL.md");

const identityCache = new Map<string, { readonly mtimeMs: number; readonly size: number; readonly value: GookoIdentity }>();
const DEFAULT_IDENTITY: GookoIdentity = { name: DEFAULT_GOOKO_NAME };

export function readIdentity(home: Pick<GookoHome, "root">, userId: string): GookoIdentity {
  const file = identityFile(home, userId);
  try {
    const st = statSync(file);
    const cached = identityCache.get(file);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.value;
    const raw = JSON.parse(readFileSync(file, "utf8")) as { name?: unknown; avatar?: unknown };
    const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : DEFAULT_GOOKO_NAME;
    const avatar = storedAvatar(raw, "main");
    const value: GookoIdentity = { name, ...(avatar ? { avatar } : {}) };
    identityCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, value });
    return value;
  } catch {
    identityCache.delete(file);
    return DEFAULT_IDENTITY;
  }
}

export function readSoul(home: Pick<GookoHome, "root">, userId: string): string {
  const file = soulFile(home, userId);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

/**
 * Saves what is given (a name, an avatar checked by `resolveAvatarInput`, null for Gooko's own picture, the
 * impression) and leaves the rest as it was.
 */
export function saveIdentity(
  home: Pick<GookoHome, "root">,
  userId: string,
  input: { readonly name?: string; readonly avatar?: AvatarSpec | null; readonly soul?: string },
): GookoIdentity {
  const current = readIdentity(home, userId);
  const name = input.name === undefined ? current.name : input.name.trim().replace(/\s+/g, " ").slice(0, 24);
  if (!name) throw clientError("The name cannot be empty", "名字不能为空");
  if (name.toLowerCase() !== current.name.toLowerCase() && assistantNames(home, userId).includes(name.toLowerCase())) {
    throw clientError(`An assistant is already called ${name}`, `已经有一位助手叫 ${name}`);
  }
  if (input.soul !== undefined && input.soul.length > MAX_SOUL_CHARS) {
    throw clientError(`The personality description can be at most ${MAX_SOUL_CHARS} characters`, `性格说明最多 ${MAX_SOUL_CHARS} 字`);
  }
  const avatar = input.avatar === undefined ? current.avatar : (input.avatar ?? undefined);
  mkdirSync(personGookoDir(home, userId), { recursive: true });
  const idFile = identityFile(home, userId);
  writeFileAtomic(idFile, `${JSON.stringify({ name, ...(avatar ? { avatar } : {}) }, null, 2)}\n`);
  identityCache.delete(idFile);
  const file = soulFile(home, userId);
  const given = input.soul === undefined ? undefined : input.soul.trim() ? `${input.soul.trimEnd()}\n` : "";
  const before = given ?? (existsSync(file) ? readFileSync(file, "utf8") : undefined);
  const after = before !== undefined && name !== current.name ? renamedSoul(before, current.name, name) : before;
  if (after !== undefined && (given !== undefined || after !== before)) writeFileAtomic(file, after);
  return { name, ...(avatar ? { avatar } : {}) };
}

/** The names of the person's other assistants, lowercased: Gooko does not take one of them (they are how `@Name` finds who is meant). */
function assistantNames(home: Pick<GookoHome, "root">, userId: string): string[] {
  const root = personAssistantsDir(home, userId);
  if (!existsSync(root)) return [];
  return readdirSync(root).flatMap((id) => {
    try {
      const name = (JSON.parse(readFileSync(join(root, id, "assistant.json"), "utf8")) as { name?: unknown }).name;
      return typeof name === "string" && name.trim() ? [name.trim().toLowerCase()] : [];
    } catch {
      return [];
    }
  });
}

/**
 * A rename (Gooko's, or an assistant's: src/assistant.ts) reaches the impression where the template named it: its title line and its opening "You are <name>," /
 * "你是 <name>，". Anything the person wrote stays as written.
 */
export function renamedSoul(text: string, from: string, to: string): string {
  const lines = text.split("\n");
  const at = (prefix: string, rest: string) => lines.findIndex((line) => line.startsWith(`${prefix}${from}${rest}`));
  for (const [prefix, rest] of [
    ["# ", ""],
    ["You are ", ","],
    ["你是 ", "，"],
    ["你是", "，"],
  ] as const) {
    const i = at(prefix, rest);
    if (i === -1 || (rest === "" && lines[i] !== `${prefix}${from}`)) continue;
    lines[i] = `${prefix}${to}${lines[i]!.slice(prefix.length + from.length)}`;
  }
  return lines.join("\n");
}

/**
 * The impression as the prompt shows it: template lines still naming the default (written before a rename reached
 * SOUL.md) read with the current name.
 */
export const soulForPrompt = (soul: string, name: string): string => (name === DEFAULT_GOOKO_NAME ? soul : renamedSoul(soul, DEFAULT_GOOKO_NAME, name));

/** Avatars to choose from: a fresh seed unless one is given (the same seed gives the same six). */
export function avatarChoices(seed = randomBytes(6).toString("hex")): { readonly seed: string; readonly options: readonly AvatarArt[] } {
  return { seed, options: designAvatars(seed) };
}

/** Avatars to choose from written as SVG files (for an agent to show them in its reply), with their seed. */
export function avatarChoiceFiles(dir: string, seed?: string): { readonly seed: string; readonly files: readonly string[] } {
  const choices = avatarChoices(seed);
  const files = choices.options.map((art, i) => {
    // The seed comes from an agent: only letters, digits, `-` and `_` go into a file name.
    const file = join(dir, `avatar-${choices.seed.replace(/[^\w-]/g, "_")}-${i + 1}.svg`);
    writeFileSync(file, avatarSvg(art));
    return file;
  });
  return { seed: choices.seed, files };
}

/** The avatar a person's Gooko shows in the apps' lists, when it has one of its own. */
export function identityAvatar(home: Pick<GookoHome, "root">, userId: string): { readonly avatar?: AvatarSpec } {
  const { avatar } = readIdentity(home, userId);
  return avatar ? { avatar } : {};
}

/**
 * The app's `gooko_identity` request for the caller's own Gooko: `get` (name, avatar, impression), `design` (avatars to
 * choose from, from `seed` or a fresh one) and `save`. `saved` follows a save: the conversation's title, a relaunch when
 * the name or impression (both in its launch prompt) were given, and `renamed` when the name is a new one.
 */
export async function gookoIdentityRequest(
  home: Pick<GookoHome, "root">,
  store: Store,
  userId: string,
  params: Readonly<Record<string, unknown>>,
  saved: (change: { readonly name: string; readonly relaunch: boolean; readonly renamed: boolean }) => void,
): Promise<unknown> {
  const op = typeof params.op === "string" ? params.op : "get";
  if (op === "design") return avatarChoices(typeof params.seed === "string" && params.seed ? params.seed.slice(0, 40) : undefined);
  if (op === "save") {
    const before = readIdentity(home, userId).name;
    const avatar = await resolveAvatarInput(home, store, userId, params.avatar, "main", { allowHostPath: false });
    const identity = saveIdentity(home, userId, {
      ...(typeof params.name === "string" ? { name: params.name } : {}),
      ...(avatar !== undefined ? { avatar } : {}),
      ...(typeof params.soul === "string" ? { soul: params.soul } : {}),
    });
    if (avatar !== undefined) syncAvatarRef(home, store, mainOf(userId), identity.avatar);
    saved({ name: identity.name, relaunch: typeof params.name === "string" || typeof params.soul === "string", renamed: identity.name !== before });
    return { identity, soul: readSoul(home, userId) };
  }
  return { identity: readIdentity(home, userId), soul: readSoul(home, userId) };
}
