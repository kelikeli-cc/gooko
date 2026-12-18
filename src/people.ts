// Where each person's things live (docs/multi-user.md §0): everything of a person is under `~/.gooko/users/<id>/`, the
// owner's too. Everything that needs a per-person path asks here.
import { join } from "node:path";
import type { GookoHome } from "./home.ts";

/** Only the root of Gooko's home is needed here. */
type Home = Pick<GookoHome, "root">;

export { isMainId, mainOf } from "./shared/conversation-ids.ts";

export const personDir = (home: Home, userId: string): string => join(home.root, "users", userId);

export const personUserFile = (home: Home, userId: string): string => join(personDir(home, userId), "USER.md");

/** Data the person's assistants share (watchlists, scraped data), by topic. */
export const personDataDir = (home: Home, userId: string): string => join(personDir(home, userId), "data");

/** The home of the person's own Gooko (SOUL.md, AGENTS.md, memory/, skills/). */
export const personGookoDir = (home: Home, userId: string): string => join(personDir(home, userId), "gooko");

export const personAssistantsDir = (home: Home, userId: string): string => join(personDir(home, userId), "assistants");

/** The person's Pi agent directory: their MCP servers and logins; the model login is the instance's (src/gooko/person.ts). */
export const personPiDir = (home: Home, userId: string): string => join(personDir(home, userId), "pi");

/** Gooko's home as one person's Pi children and MCP tools see it: the same, with their own agent directory. */
export const personHome = (home: GookoHome, userId: string): GookoHome => ({ ...home, piDir: personPiDir(home, userId) });

/** What the person's permanent secrets are (names, labels, when used); their values are sealed beside it (src/vault). */
export const personSecretsFile = (home: Home, userId: string): string => join(personDir(home, userId), "secrets.json");
