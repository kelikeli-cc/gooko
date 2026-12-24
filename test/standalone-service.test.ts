// The standalone server on its own machine: the systemd service (src/standalone/systemd.ts, with systemctl faked), the
// command it starts (scripts/gooko-server.sh) and the installer (scripts/install-server.sh).
import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gookoHome } from "../src/home.ts";
import { type Exec, servicePaths, systemdService, unitFile } from "../src/standalone/systemd.ts";
import { scratch } from "./helpers.ts";

const script = (name: string) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));

function serverPackage(path: string, build: number): string {
  mkdirSync(join(path, "server"), { recursive: true });
  writeFileSync(join(path, "server", "release.json"), JSON.stringify({ version: "0.4.0", build, kind: "standalone" }));
  writeFileSync(join(path, "gooko-server"), "");
  return path;
}
const buildAt = (path: string) => (JSON.parse(readFileSync(join(path, "server", "release.json"), "utf8")) as { build: number }).build;

function machine(name: string, answers: { manager?: boolean; starts?: boolean } = {}) {
  const root = scratch(name);
  const home = gookoHome({ GOOKO_HOME: join(root, ".gooko") });
  const paths = servicePaths(home, root, "");
  const calls: string[] = [];
  let running: number | undefined;
  const exec: Exec = (command, args) => {
    if (command === "cp") {
      const { status, stderr } = spawnSync(command, [...args], { encoding: "utf8" });
      return { status, output: stderr };
    }
    const call = [command, ...args].join(" ");
    calls.push(call);
    if (call.includes("show-environment") && answers.manager === false) return { status: 1, output: "Failed to connect to bus" };
    if (call.includes(" stop ")) running = undefined;
    if (call.includes(" start ") && answers.starts !== false) running = buildAt(paths.installed);
    if (call.includes("show-user")) return { status: 0, output: "Linger=yes" };
    return { status: 0, output: "" };
  };
  const said: string[] = [];
  const install = (build: number) =>
    systemdService({
      home,
      paths,
      from: serverPackage(join(root, `download-${build}`), build),
      exec,
      say: (line) => said.push(line),
      live: async () => (running === undefined ? undefined : `0.4.0+${running}`),
      startTimeoutMs: 0,
    }).install();
  return { root, paths, calls, said, install, running: () => running };
}

test("installing puts the package in place and starts it; a newer one keeps the one before", async () => {
  const { paths, install, running } = machine("service-install");
  await install(300);
  assert.equal(running(), 300);
  assert.equal(readlinkSync(paths.link), join(paths.installed, "gooko-server"));
  await install(301);
  assert.equal(running(), 301);
  assert.equal(buildAt(`${paths.installed}.previous`), 300);
});

test("an older package neither replaces nor stops the server: it may not read a newer one's data", async () => {
  const { paths, install, running, calls } = machine("service-older");
  await install(301);
  calls.length = 0;
  await assert.rejects(install(300), /0\.4\.0\+301 is installed, which is newer/);
  assert.equal(running(), 301);
  assert.equal(buildAt(paths.installed), 301);
  assert.ok(!calls.some((call) => call.includes(" stop ")), calls.join("\n"));
});

test("without systemd's user services nothing is installed, and the way to run it there is said", async () => {
  const { paths, install } = machine("service-no-manager", { manager: false });
  await assert.rejects(install(300), /gooko-server run/);
  assert.ok(!existsSync(paths.installed) && !existsSync(paths.unit));
});

test("a server that does not come up fails the install, and names its log", async () => {
  const { paths, install } = machine("service-down", { starts: false });
  await assert.rejects(install(300), (error: Error) => error.message.includes(paths.log));
});

test("someone else's ~/.local/bin/gooko-server is left alone", async () => {
  const { paths, install, said } = machine("service-foreign-link");
  mkdirSync(join(paths.link, ".."), { recursive: true });
  writeFileSync(paths.link, "mine");
  await install(300);
  assert.equal(readFileSync(paths.link, "utf8"), "mine");
  assert.match(said.join("\n"), /was left alone/);
});

test("the unit starts a home whose path has characters systemd reads as its own", () => {
  const unit = unitFile(servicePaths({ root: "/srv/a b/100%/$x" }, "/home/alice", ""));
  assert.match(unit, /^ExecStart="\/srv\/a b\/100%%\/\$\$x\/server\/release\/gooko-server" run$/m);
  assert.match(unit, /^WorkingDirectory=\/srv\/a b\/100%%\/\$x\/server$/m);
  assert.match(unit, /^Environment="GOOKO_HOME=\/srv\/a b\/100%%\/\$x" /m);
});

test("the command finds its package through its link, and reads gooko.env as the service does", () => {
  // The launcher says where it really is: a Mac's temporary folder is reached through a link.
  const root = realpathSync(scratch("service-launcher"));
  const files = join(root, "a package");
  mkdirSync(join(files, "server"), { recursive: true });
  copyFileSync(script("gooko-server.sh"), join(files, "gooko-server"));
  writeFileSync(join(files, "node"), '#!/bin/sh\necho "$0 $GOOKO_PORT $PWD $*"\necho "$PATH"\n');
  for (const file of ["gooko-server", "node"]) chmodSync(join(files, file), 0o755);
  mkdirSync(join(root, "home", "server"), { recursive: true });
  writeFileSync(join(root, "home", "server", "gooko.env"), "GOOKO_PORT=4900\n");
  symlinkSync(join(files, "gooko-server"), join(root, "gooko-server"));
  const run = (...args: string[]) =>
    spawnSync(join(root, "gooko-server"), args, { encoding: "utf8", cwd: root, env: { PATH: "/usr/bin:/bin", GOOKO_HOME: join(root, "home") } }).stdout.split(
      "\n",
    );
  assert.equal(run("pair", "--url", "wss://host.local:4801")[0], `${files}/node 4900 ${root} ${files}/server/src/cli.ts pair --url wss://host.local:4801`);
  const [server, path] = run("run");
  assert.equal(server, `${files}/node 4900 ${files}/server src/main.ts`);
  assert.ok(path!.startsWith(`${files}/bin:`), "Pi's search tools come with the package");
});

test("the installer runs only a package that matches its checksum", () => {
  const root = scratch("service-installer");
  const [tools, release] = [join(root, "tools"), join(root, "release")];
  for (const dir of [tools, join(release, "gooko-server")]) mkdirSync(dir, { recursive: true });
  const tool = (path: string, body: string) => writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  tool(join(tools, "uname"), '[ "$1" = -m ] && echo x86_64 || echo Linux');
  tool(join(tools, "getconf"), "echo glibc 2.41");
  tool(join(tools, "flock"), "");
  // The last two arguments are the file and the address.
  tool(join(tools, "curl"), `while [ $# -gt 2 ]; do shift; done; cp "${release}/$(basename "$2")" "$1"`);
  tool(join(release, "gooko-server", "gooko-server"), 'echo "ran $*"');
  const name = "gooko-server-linux-x64.tar.gz";
  spawnSync("tar", ["-C", release, "-czf", join(release, name), "gooko-server"]);
  const sum = spawnSync("sha256sum", [name], { cwd: release, encoding: "utf8" }).stdout;
  const install = (): SpawnSyncReturns<string> =>
    spawnSync("/bin/sh", [script("install-server.sh")], { encoding: "utf8", env: { HOME: root, PATH: `${tools}:${process.env.PATH}` } });

  writeFileSync(join(release, `${name}.sha256`), sum);
  const good = install();
  assert.equal(good.stdout, "ran service install\n", good.stderr);
  writeFileSync(
    join(release, `${name}.sha256`),
    sum.replace(/^./, (digit) => (digit === "0" ? "1" : "0")),
  );
  const bad = install();
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout, "");
});
