// The PATH the server under launchd takes from the login shell (src/login-path.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { FALLBACK_PATH, loginShellPath, mergePath, parseShellPath, type ShellRunner } from "../src/login-path.ts";

const PLIST_PATH = ["/Users/me/.gooko/server/Gooko Server.app/Contents/Resources/bin", ...FALLBACK_PATH].join(":");

test("the PATH is read between the markers, whatever the startup files print around it", () => {
  const output = "Last login: Mon\nnvm: using node 24\n__GOOKO_PATH__/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin__END__\nbye\n";
  assert.equal(parseShellPath(output), "/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin");
  assert.equal(parseShellPath("zsh: no job control\n"), undefined);
  assert.equal(parseShellPath("__GOOKO_PATH____END__"), undefined);
});

test("the service's own tools stay first, then the login shell's PATH, then the fallback, each directory once", () => {
  const shell = "/Users/me/.local/share/mise/installs/node/24/bin:/opt/homebrew/bin:relative:/usr/bin:/bin:/Users/me/.cargo/bin";
  assert.equal(
    mergePath(PLIST_PATH, shell),
    [
      "/Users/me/.gooko/server/Gooko Server.app/Contents/Resources/bin",
      "/Users/me/.local/share/mise/installs/node/24/bin",
      "/opt/homebrew/bin",
      "/usr/bin",
      "/bin",
      "/Users/me/.cargo/bin",
      "/usr/local/bin",
      "/usr/sbin",
      "/sbin",
    ].join(":"),
  );
  // Nothing found: what the process had, with both Homebrew prefixes.
  assert.equal(mergePath("/usr/bin:/bin", undefined), "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin");
});

test("the account's login shell is asked, interactive first, and its PATH is merged", async () => {
  const calls: { shell: string; args: readonly string[]; env: Record<string, string> }[] = [];
  const run: ShellRunner = async (shell, args, env) => {
    calls.push({ shell, args, env });
    // An interactive shell that fails (a broken .zshrc) prints nothing usable; the login shell does.
    return args[0] === "-ilc" ? "compinit: insecure directories\n" : "welcome\n__GOOKO_PATH__/Users/me/bin:/usr/bin__END__";
  };
  const path = await loginShellPath(PLIST_PATH, { run });
  assert.deepEqual(
    calls.map((call) => call.args[0]),
    ["-ilc", "-lc"],
  );
  assert.ok(calls[0]!.shell.startsWith("/"), "a shell even when $SHELL is not set");
  assert.equal(calls[0]!.env.TERM, "dumb");
  assert.equal(calls[0]!.env.PATH, undefined, "the shell builds its own PATH");
  assert.deepEqual(path.split(":").slice(0, 3), ["/Users/me/.gooko/server/Gooko Server.app/Contents/Resources/bin", "/Users/me/bin", "/usr/bin"]);
});

test("a shell that does not answer in time leaves the PATH the process had, plus Homebrew", async () => {
  const hung: ShellRunner = () => new Promise(() => undefined);
  const started = Date.now();
  assert.equal(await loginShellPath("/usr/bin:/bin", { run: hung, timeoutMs: 50 }), "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin");
  assert.ok(Date.now() - started < 2_000);
  // Each try gets only what is left of the budget.
  const budgets: number[] = [];
  const slow: ShellRunner = async (_shell, _args, _env, timeoutMs) => {
    budgets.push(timeoutMs);
    await new Promise((resolve) => setTimeout(resolve, 30));
    return "";
  };
  await loginShellPath("/usr/bin", { run: slow, timeoutMs: 1_000 });
  assert.equal(budgets.length, 2);
  assert.ok(budgets[1]! < budgets[0]!);
});
