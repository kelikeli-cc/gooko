// A person's own Gooko (docs/multi-user.md D12, D14): its home from the templates and its conversation `main_<user>`,
// made at the first start for the owner and the first time a member connects.

import { existsSync, lstatSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ensureAssistantHome, prefersChinese } from "../assistant.ts";
import type { ConversationHost } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { settleSharedOff, writeEffectiveMcp } from "../mcp/layers.ts";
import { mainOf, personDataDir, personGookoDir, personPiDir } from "../people.ts";
import { assistantDefaults, settingsFor } from "../settings.ts";
import type { Store } from "../store.ts";

export function ensurePersonGooko(home: GookoHome, store: Store, host: ConversationHost, userId: string): void {
  const id = mainOf(userId);
  const dir = ensureAssistantHome(home, personGookoDir(home, userId), prefersChinese(home, userId));
  mkdirSync(personDataDir(home, userId), { recursive: true });
  ensurePersonPiDir(home, userId);
  writeEffectiveMcp(home, userId);
  if (store.conversation(id)) return;
  const settings = settingsFor(home, userId);
  const defaults = assistantDefaults(settings);
  store.upsertConversation({
    id,
    kind: "main",
    cwd: dir,
    title: "Gooko",
    userId,
    ownerConversation: id,
    model: settings.mainModel ?? defaults.model,
    ...(defaults.thinking ? { thinking: defaults.thinking } : {}),
  });
  host.listChanged();
}

/** At start: everyone who is not disabled has theirs. Returns their ids. */
export function ensureEveryonesGooko(home: GookoHome, store: Store, host: ConversationHost): string[] {
  const users = store.accounts.listUsers();
  settleSharedOff(
    home,
    users.map((user) => user.id),
  );
  const ids = users.flatMap((user) => (user.status === "disabled" ? [] : [user.id]));
  for (const id of ids) ensurePersonGooko(home, store, host, id);
  return ids;
}

/**
 * The person's Pi agent directory (docs/multi-user.md §4.5): their own `mcp.json` and `mcp-auth.json`; `auth.json` (the
 * model login) and `models.json` are links to the instance's, so there is one model login for everyone. Pi locks
 * `auth.json` by its resolved path, so every agent directory shares one file and one lock (Pi's CHANGELOG: "a symlinked
 * auth.json in a separate agent directory", #11655).
 */
export function ensurePersonPiDir(home: GookoHome, userId: string): string {
  const dir = personPiDir(home, userId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const file of ["auth.json", "models.json"]) {
    const link = join(dir, file);
    const target = join(home.piDir, file);
    if (isSymlink(link)) continue;
    rmSync(link, { force: true });
    if (file === "auth.json" || existsSync(target)) symlinkSync(target, link);
  }
  return dir;
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}
