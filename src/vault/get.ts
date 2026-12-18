// `secret-get` / `vault get --user <id> --name <NAME> [--prefix <p>]`: one saved secret on stdout, nothing else of it
// anywhere. Kept apart from the rest of the vault's commands so the helper Pi runs loads little.
import { parseArgs } from "node:util";
import { EnvelopeVault, VaultKey } from "./envelope.ts";
import { masterKeyStoreFor } from "./master-key.ts";
import { VALID_SECRET_NAME } from "./secrets.ts";

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PREFIX = /^[A-Za-z0-9 _.:-]{0,32}$/;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** `get`: never prints anything of the value but the value. */
export function vaultGet(root: string, args: readonly string[], write: (text: string) => void = (text) => process.stdout.write(text)): number {
  let values: { user?: string; name?: string; prefix?: string };
  try {
    values = parseArgs({ args: [...args], options: { user: { type: "string" }, name: { type: "string" }, prefix: { type: "string" } } }).values;
  } catch (error) {
    console.error(`secret-get: ${message(error)}`);
    return 64;
  }
  const { user = "", name = "", prefix = "" } = values;
  // The id becomes a path: only an id's characters, never `..` or `/`.
  if (!USER_ID.test(user) || !VALID_SECRET_NAME.test(name) || !PREFIX.test(prefix)) {
    console.error("usage: secret-get --user <id> --name <NAME> [--prefix <prefix>]");
    return 64;
  }
  const key = new VaultKey(root, masterKeyStoreFor(root));
  try {
    const value = new EnvelopeVault({ root, userId: user, key }).get(name);
    if (value === undefined) {
      console.error(`secret-get: ${user} has no saved secret ${name}`);
      return 2;
    }
    write(`${prefix}${value}`);
    return 0;
  } catch (error) {
    console.error(`secret-get: ${message(error)}`);
    return 1;
  } finally {
    key.dispose();
  }
}
