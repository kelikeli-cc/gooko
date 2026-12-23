// Builds the server's own package for Linux (docs/server.md): `gooko-server-linux-<arch>.tar.gz`, which holds
//   gooko-server/gooko-server   the command (scripts/gooko-server.sh): `run`, and src/cli.ts for the rest
//   gooko-server/{node,server,bin,licenses}   the server and what it runs on (apps/desktop/scripts/server-bundle.mjs)
//   gooko-server/{LICENSE,NOTICE,THIRD_PARTY_NOTICES.txt}
// and, beside it, its SHA-256 for scripts/install-server.sh. Built on the machine kind it is for; then boots what the
// archive holds on an empty home, as the service would, and requires it to report the release.
//   node scripts/server-package.mjs [--out <dir>]
// The version is the declared one and the build GOOKO_BUILD's in the release workflow, as for the app: one release, one number.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { bootServer } from "../apps/desktop/scripts/boot-server.mjs";
import { desktopReleaseId } from "../apps/desktop/scripts/release-id.mjs";
import { bundleServer, HOST_TARGET } from "../apps/desktop/scripts/server-bundle.mjs";
import { NOTICES_FILE, renderNotices, serverComponents, serverPackages } from "../apps/desktop/scripts/third-party-notices.mjs";
import { serverPackageName } from "./server-feed.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DESKTOP = join(ROOT, "apps", "desktop");

const { values } = parseArgs({ options: { out: { type: "string", default: join(DESKTOP, "out", "server") } } });
if (process.platform !== "linux") throw new Error("the server's package is for Linux and is built there; a Mac gets its server with the app");
const out = resolve(values.out);
const { version, build } = desktopReleaseId(JSON.parse(readFileSync(join(DESKTOP, "package.json"), "utf8")));

const top = join(out, "gooko-server");
rmSync(top, { recursive: true, force: true });
mkdirSync(top, { recursive: true });
await bundleServer({
  repoRoot: ROOT,
  resources: top,
  release: { version, build, kind: "standalone" },
  cacheDir: join(out, ".cache"),
});
cpSync(join(ROOT, "scripts", "gooko-server.sh"), join(top, "gooko-server"));
chmodSync(join(top, "gooko-server"), 0o755);
for (const file of ["LICENSE", "NOTICE"]) cpSync(join(ROOT, file), join(top, file));
const packages = [...serverPackages(ROOT), ...serverComponents({ resources: top, nodeVersion: process.version })];
writeFileSync(join(top, NOTICES_FILE), renderNotices({ product: "Gooko", version: `${version} (${build})`, packages }));

const name = serverPackageName(HOST_TARGET);
const archive = join(out, name);
// Root's in the archive, whoever built it; the installer unpacks it as the person's own.
execFileSync("tar", ["--sort=name", "--owner=0", "--group=0", "--numeric-owner", "--mode=u+rwX,go+rX,go-w", "-C", out, "-czf", archive, "gooko-server"], {
  stdio: "inherit",
});
const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
writeFileSync(`${archive}.sha256`, `${sha256}  ${name}\n`);

await smoke();
console.log(`${archive}: Gooko server ${version}+${build} for ${HOST_TARGET}, ${(statSync(archive).size / 2 ** 20).toFixed(0)} MiB, SHA-256 ${sha256}`);

/** Unpacks the archive somewhere else and runs its command with nothing of this shell's. */
async function smoke() {
  const dir = mkdtempSync(join(tmpdir(), "gooko-server-smoke-"));
  try {
    execFileSync("tar", ["-xzf", archive, "-C", dir], { stdio: "inherit" });
    const unpacked = join(dir, "gooko-server");
    const command = join(unpacked, "gooko-server");
    const boot = { command, args: ["run"], cwd: dir, env: { HOME: dir, PATH: "/usr/bin:/bin" }, home: join(dir, ".gooko"), release: `${version}+${build}` };
    await bootServer(boot, (env) => {
      // Its command, with nothing on PATH that the package should have brought.
      const listen = execFileSync(command, ["listen"], { env, encoding: "utf8" });
      if (!listen.startsWith("127.0.0.1")) throw new Error(`a new server listens on ${listen}`);
      for (const tool of readdirSync(join(unpacked, "bin"))) execFileSync(join(unpacked, "bin", tool), ["--version"], { env });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
