// `server/bin/secret-get --user <id> --name <NAME> [--prefix <p>]` (src/vault/helper.ts): one saved secret on stdout, for
// a `!command` in Pi's MCP config. Read-only: no database, no lock, only the person's vault file and the master key.
import { gookoHome } from "../home.ts";
import { vaultGet } from "./get.ts";

process.exitCode = vaultGet(gookoHome().root, process.argv.slice(2));
