// The network proxy: whatever a conversation sends leaves through the proxy its owner set, and through nothing else. The
// names used here exist nowhere: only the lab's proxy leads them anywhere (test/fixtures/logging-proxy.ts), and a request
// that goes around it reaches the direct route, which fails the scenario whatever the recording says.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { saveMcpServer } from "../../src/mcp/config.ts";
import { personalMcp, writeEffectiveMcp } from "../../src/mcp/layers.ts";
import { runWorker } from "../../src/model-auth/manager.ts";
import { LabCodex, labCodexToken } from "../fixtures/lab-codex.ts";
import { LabMcpHttp } from "../fixtures/lab-mcp-http.ts";
import { DirectRoute, LAB_DNS, LoggingProxy, labTls } from "../fixtures/logging-proxy.ts";
import { conversationText } from "../fixtures/mock-anthropic.ts";
import { git, tmpRoot } from "../helpers.ts";
import { type ScenarioOptions, type Stage, scenario } from "./parity.ts";

// What the computer running the tests uses itself: a scenario that is about the host's own variables sets them.
const PROXY_NAMES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"].flatMap((name) => [name, name.toLowerCase()]);
for (const name of PROXY_NAMES) delete process.env[name];

const dir = mkdtempSync(join(tmpRoot(), "gooko-proxy-net-"));
const tls = labTls(dir, ["*.lab.example.com", "*.ghe.lab.example.com", "platform.claude.com"]);
const proxy = await new LoggingProxy().start();
const second = await new LoggingProxy().start();
const direct = await new DirectRoute().start();
after(async () => {
  direct.close();
  await Promise.all([proxy.stop(), second.stop()]);
});

const MODEL = "model.lab.example.com";
const LAB_ODD = fileURLToPath(new URL("../fixtures/lab-mcp-odd.ts", import.meta.url));
/** An address nobody listens at but the direct route: with the proxy the port does not matter, without it it is the trap. */
const at = (host: string, scheme = "http") => `${scheme}://${host}:${direct.port}`;
/** Asked by today's engine for its own model catalog, now and then: its business, as long as it takes the proxy. */
const ENGINE_OWN = "pi.dev";
const portOf = (url: string) => Number(new URL(url).port);
const agentEnv = { NODE_OPTIONS: `--import=${pathToFileURL(LAB_DNS).href}`, NODE_EXTRA_CA_CERTS: tls.ca };
// What the server starts itself (a sign-in to an MCP server) has the server's own environment.
Object.assign(process.env, agentEnv);
const PROXY_LINES = "env | grep -iE '^(http|https|no|all)_proxy=' | sort";

const sawBy = (which: LoggingProxy) => which.facts().filter((fact) => !fact.endsWith(` ${ENGINE_OWN}`));

interface ProxiedOptions extends ScenarioOptions {
  readonly strangers?: readonly string[];
  /** The scenario is about something that does not take the proxy: it checks for itself what went where. */
  readonly around?: boolean;
}

/** A scenario whose owner set the lab's proxy: at its end nothing went around it, and what it was asked for is noted. */
function proxied(name: string, options: ProxiedOptions, play: (lab: Stage) => Promise<void>): void {
  scenario(
    `proxy/${name}`,
    {
      baseUrl: at(MODEL),
      without: ["live", "requests"],
      ...options,
      settings: { httpProxy: proxy.url, ...options.settings },
      host: { ...options.host, env: { ...agentEnv, ...options.host?.env } },
    },
    async (lab) => {
      for (const each of [proxy, second, direct]) each.reset();
      for (const each of [proxy, second]) each.hosts = { [MODEL]: portOf(lab.api.url) };
      try {
        await play(lab);
        await lab.quiet();
        assert.ok(options.around || direct.connections === 0, `went around the proxy: ${direct.wanted.join(", ") || "a connection that said nothing"}`);
        assert.deepEqual(
          proxy.strangers().filter((host) => host !== ENGINE_OWN),
          options.strangers ?? [],
          "hosts nobody planned",
        );
        assert.ok(options.around || lab.api.requests.length === 0 || proxy.count(MODEL) + second.count(MODEL) > 0, "the model was reached without the proxy");
        lab.note("the proxy saw", sawBy(proxy));
      } finally {
        await second.resume().catch(() => undefined);
        await proxy.resume().catch(() => undefined);
      }
    },
  );
}

type Provider = { baseUrl: string; apiKey?: string; headers?: Record<string, string> };

/** Changes what the processes started from now on read of their providers. */
function providers(lab: Stage, change: (all: { [id: string]: Provider; anthropic: Provider }) => void): void {
  const file = join(lab.home.piDir, "models.json");
  const models = JSON.parse(readFileSync(file, "utf8")) as { providers: { anthropic: Provider } };
  change(models.providers);
  writeFileSync(file, JSON.stringify(models));
}

/** Points the provider elsewhere (a port known only once the lab runs). */
const provider = (lab: Stage, baseUrl: string) =>
  providers(lab, ({ anthropic }) => {
    anthropic.baseUrl = baseUrl;
  });

/** The small request behind Settings' connection test; it is no conversation's, so it does not say whose it is. */
async function connectionTest(lab: Stage): Promise<Record<string, unknown>> {
  providers(lab, ({ anthropic }) => {
    anthropic.headers = undefined;
  });
  const { at: _at, ...tested } = (await lab.gooko.handle("model_auth", { action: "test" }, "test", lab.client)) as Record<string, unknown>;
  return tested;
}

/** What a tool answered, as the conversation's last such result has it. */
function lastResult(lab: Stage, id: string, tool: string): string {
  const entry = lab.host.history(id, Number.MAX_SAFE_INTEGER, 200).findLast((each) => each.kind === "tool_result" && each.toolName === tool);
  return entry?.kind === "tool_result" ? (entry.output ?? "") : "";
}

const say = (lab: Stage, id: string, message: string, times = 1, ms = 60_000) => lab.settles(id, () => lab.send(id, { type: "prompt", message }), times, ms);

proxied("model-requests", {}, async (lab) => {
  const id = await lab.session();
  await say(lab, id, "hello through the proxy");
  lab.plan(id, [
    { thinking: "Slowly.", text: ["In ", "three ", "pieces."], gapMs: 100 },
    ...Array.from({ length: 6 }, (_, i) => ({ calls: [{ name: "bash", input: { command: `echo call ${i}` } }] })),
    { calls: [0, 1, 2].map((i) => ({ name: "bash", input: { command: `echo together ${i}` } })) },
    { text: "Done." },
  ]);
  await say(lab, id, "stream it");
  await say(lab, id, "many calls");
  lab.note("model requests", lab.requests(id).length);
});

proxied("model-requests-https", { baseUrl: at(MODEL, "https") }, async (lab) => {
  proxy.hosts[MODEL] = await tls.front(portOf(lab.api.url));
  const id = await lab.session();
  lab.plan(id, [{ text: ["Over ", "TLS."], gapMs: 100, calls: [{ name: "bash", input: { command: "echo hi" } }] }, { text: "Done." }]);
  await say(lab, id, "hello over TLS");
  lab.note("model requests", lab.requests(id).length);
});

proxied("retry", { without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ status: 529, error: { type: "overloaded_error", message: "Overloaded" } }, { text: "The second time it worked." }]);
  await say(lab, id, "an overloaded provider");
  lab.note("model requests", lab.requests(id).length);
});

proxied("compaction-summary", { without: ["live", "requests", "entries"], timeout: 180_000 }, async (lab) => {
  await say(lab, lab.main, "hello");
  const before = proxy.count(MODEL);
  await lab.compact(lab.main);
  assert.ok(proxy.count(MODEL) >= before);
  await say(lab, lab.main, "after the compaction");
  lab.note("goes on from the summary", conversationText(lab.requests(lab.main).at(-1)!).includes("LAB-CHECKPOINT"));
  lab.note("model requests", lab.requests(lab.main).length);
});

proxied("settle-check", { settings: { settleCheck: { enabled: true } } }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [{ name: "write", input: { path: "notes.txt", content: "hello\n" } }] },
    { text: "Written and tested." },
    { text: "VERDICT: concern\n- The reply says tested, but nothing was run." },
    { text: "Right, it was not tested." },
  ]);
  await say(lab, id, "write the notes and test them");
  lab.note("model requests", lab.requests(id).length);
});

proxied("subagents", {}, async (lab) => {
  const id = await lab.session();
  const task = (label: string) => ({ name: "subagent", input: { label, task: `look around for ${label}` } });
  lab.plan(id, [
    { calls: [task("one")] },
    { calls: [{ name: "bash", input: { command: PROXY_LINES } }] },
    { text: "The subagent is done." },
    { text: "All done." },
  ]);
  await say(lab, id, "hand it on");
  lab.note("model requests", lab.requests(id).length);
});

proxied("memory-capture", { without: ["live", "requests", "entries"], timeout: 180_000 }, async (lab) => {
  lab.api.reply = (request) => (lab.store.conversation(request.conversation ?? "")?.kind === "run" ? "- LAB-CAPTURED Alice prefers trains" : undefined);
  const capture = await lab.started("run", async () => {
    for (let i = 1; i <= 10; i += 1) await say(lab, lab.main, `message ${i}: I like trains`);
  });
  lab.note("the capture read the conversation", JSON.stringify(capture.body).includes("I like trains"));
});

proxied("memory-tidy-up", { without: ["live", "requests", "entries"] }, async (lab) => {
  const { cwd } = lab.store.conversation(lab.main)!;
  writeFileSync(join(cwd, "memory", "conversation-notes.md"), "# Noted in conversations\n\n## 2026-12-01\n\n- 2026-12-01 Alice prefers trains\n");
  const dream = await lab.started("run", () => lab.send(lab.main, { type: "prompt", message: "/gooko-dream" }));
  lab.note("the tidy-up was given the note", conversationText(dream).includes("Alice prefers trains"));
});

const WEB = "web.lab.example.com";
const GIT = "git.lab.example.com";

proxied("commands", { without: ["live", "requests", "entries"] }, async (lab) => {
  proxy.hosts[WEB] = portOf(lab.api.url);
  proxy.hosts[GIT] = portOf(lab.api.url);
  proxy.hosts["secure.lab.example.com"] = await tls.front(portOf(lab.api.url));
  const id = await lab.session();
  // Each name has a way there that is not the proxy, for a command that would take it.
  const curl = (host: string, scheme = "http") =>
    `curl -s -o /dev/null -w '%{http_code}\\n' --cacert "$NODE_EXTRA_CA_CERTS" --resolve ${host}:${direct.port}:127.0.0.1 ${at(host, scheme)}/`;
  const command = [
    curl(WEB),
    curl("secure.lab.example.com", "https"),
    `git -c http.curloptResolve=${GIT}:${direct.port}:127.0.0.1 ls-remote ${at(GIT)}/a.git 2>/dev/null; echo git ended`,
    PROXY_LINES,
  ].join("; ");
  const job = { command: PROXY_LINES, description: "Show the environment", notify: "on_complete" };
  lab.plan(id, [{ calls: [{ name: "bash", input: { command } }] }, { calls: [{ name: "start_job", input: job }] }]);
  await say(lab, id, "run them");
  lab.note("a command's requests and proxy variables", lastResult(lab, id, "bash").split("\n"));
  await lab.quiet();
  const log = readdirSync(join(lab.root, "users"), { recursive: true, encoding: "utf8" }).find((path) => /job_[0-9a-f]+\.log$/.test(path));
  lab.note(
    "a background command's proxy variables",
    log
      ? readFileSync(join(lab.root, "users", log), "utf8")
          .trim()
          .split("\n")
      : "no log",
  );
});

proxied("no-proxy-names", { without: ["live", "requests", "entries"] }, async (lab) => {
  const id = await lab.session();
  const port = portOf(lab.api.url);
  const lan = ["192.168.1.20", "10.0.0.3"];
  for (const host of lan) proxy.hosts[host] = port;
  const agent: Record<string, string> = {};
  const command: Record<string, string> = {};
  const way = (host: string) => (proxy.count(host) > 0 ? "proxy" : "direct");
  for (const host of ["localhost", "127.0.0.1", "host.local", ...lan]) {
    provider(lab, `http://${host}:${port}`);
    await lab.restart(id);
    const before = lab.requests(id).length;
    await say(lab, id, `hello from ${host}`);
    assert.equal(lab.requests(id).length, before + 1, `the model at ${host} was not reached`);
    agent[host] = way(host);
  }
  provider(lab, at(MODEL));
  await lab.restart(id);
  proxy.seen.length = 0;
  for (const host of ["localhost", "127.0.0.1", "host.local", ...lan]) {
    const calls = [
      { name: "bash", input: { command: `curl -s -o /dev/null -w '%{http_code}' --max-time 5 --resolve ${host}:${port}:127.0.0.1 http://${host}:${port}/` } },
    ];
    lab.plan(id, [{ calls }, { text: "Asked." }]);
    await say(lab, id, `curl ${host}`);
    // Reached either way: the stand-in knows no such page.
    assert.equal(lastResult(lab, id, "bash"), "404", host);
    command[host] = way(host);
  }
  // Loopback and `.local` never leave the computer or its network, whoever asks.
  for (const ways of [agent, command]) for (const host of ["localhost", "127.0.0.1", "host.local"]) assert.equal(ways[host], "direct", host);
  lab.note("a model at", agent);
  lab.note("curl to", command);
});

// What a person sees when the proxy fails, and that the next message goes through once it is back.
const answering = (behaviour: LoggingProxy["behaviour"]) => () => {
  proxy.behaviour = behaviour;
};
const FAILURES: Record<string, { readonly fail: () => unknown; readonly mend: () => unknown }> = {
  refuses: { fail: () => proxy.stop(), mend: () => proxy.resume() },
  "asks-for-a-password": { fail: answering(407), mend: answering("forward") },
  "answers-502": { fail: answering(502), mend: answering("forward") },
};
for (const [name, { fail, mend }] of Object.entries(FAILURES)) {
  proxied(`failure/${name}`, { without: ["requests"], timeout: 180_000 }, async (lab) => {
    const id = await lab.session();
    await say(lab, id, "before");
    const reached = lab.requests(id).length;
    // The tunnel that is open would outlive the change.
    proxy.drop();
    await fail();
    await say(lab, id, "while it fails", 1, 120_000);
    assert.equal(lab.requests(id).length, reached, "the model was reached although the proxy refused");
    const answer = lab.host.history(id, Number.MAX_SAFE_INTEGER, 50).findLast((entry) => entry.kind === "assistant");
    assert.ok(answer?.kind === "assistant" && answer.stop?.kind === "error" && answer.stop.message, "the failed turn says why");
    await mend();
    lab.plan(id, [{ text: "Here again." }]);
    await say(lab, id, "and once it is back");
    assert.equal(lab.requests(id).length, reached + 1);
  });
}

proxied("failure/back-before-the-retry", { without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  await say(lab, id, "before");
  proxy.drop();
  await proxy.stop();
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "while it is away" });
    lab.plan(id, [{ text: "Just in time." }]);
    await lab.until(() => lab.watch(id).some((frame) => frame.t === "state" && frame.state.retry !== undefined), "the first retry");
    await proxy.resume();
  });
});

proxied("failure/hangs-until-stopped", { without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  await say(lab, id, "before");
  proxy.drop();
  proxy.behaviour = "hang";
  const before = proxy.count(MODEL);
  await lab.send(id, { type: "prompt", message: "into the void" });
  await lab.until(() => proxy.count(MODEL) > before, "the request to reach the proxy");
  await lab.send(id, { type: "abort" });
  await lab.until(() => !lab.host.isBusy(id), "the stopped turn to end");
  proxy.behaviour = "forward";
  proxy.drop();
  lab.plan(id, [{ text: "Here again." }]);
  await say(lab, id, "and once it is back");
});

proxied("failure/drops-mid-answer", { without: ["requests"], timeout: 180_000 }, async (lab) => {
  const id = await lab.session();
  const held = Promise.withResolvers<void>();
  lab.plan(id, [{ text: ["The first half", " and the second"], hold: held.promise }, { text: "Whole this time." }]);
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "a long answer" });
    await lab.until(() => lab.seen(id, "message_update") > 1, "the first half");
    proxy.drop();
  });
  held.resolve();
  await say(lab, id, "go on");
});

/** The owner's request from the app's Settings. */
const settings = (lab: Stage, params: Record<string, unknown>) => lab.gooko.handle("save_settings", params, "settings", lab.client);

proxied("changed-while-running", { around: true, without: ["live", "requests", "entries"] }, async (lab) => {
  const id = await lab.session();
  await say(lab, lab.main, "hello Gooko");
  const { cwd } = lab.store.conversation(id)!;
  const command = `until [ -e go-on ]; do sleep 0.1; done; ${PROXY_LINES}`;
  lab.plan(id, [{ calls: [{ name: "bash", input: { command } }] }, { text: "Done." }]);
  const ways: Record<string, string> = {};
  /** Which proxy saw something of the conversation's since the last look. */
  const looked = (what: string) => {
    ways[what] = [...(proxy.count(MODEL) > 0 ? ["first"] : []), ...(second.count(MODEL) > 0 ? ["second"] : [])].join(" and ") || "neither";
    proxy.seen.length = 0;
    second.seen.length = 0;
  };
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "a turn under way" });
    await lab.until(() => lab.seen(id, "tool_execution_start") > 0, "the command to run");
    looked("before the change");
    await settings(lab, { httpProxy: second.url });
    // The turn's next request has to open a tunnel again: through the proxy it began with.
    proxy.drop();
    writeFileSync(join(cwd, "go-on"), "");
  });
  looked("the running turn");
  const usedIn = (output: string) => (output.includes(second.url) ? "second" : output.includes(proxy.url) ? "first" : "neither");
  ways["a command of the running turn"] = usedIn(lastResult(lab, id, "bash"));
  lab.plan(id, [{ calls: [{ name: "bash", input: { command: PROXY_LINES } }] }, { text: "Done." }]);
  await say(lab, id, "the next turn");
  looked("the next turn");
  ways["a command of the next turn"] = usedIn(lastResult(lab, id, "bash"));
  await say(lab, lab.main, "hello again");
  looked("a conversation that was idle");
  await settings(lab, { httpProxy: "" });
  direct.target = portOf(lab.api.url);
  await say(lab, id, "without a proxy");
  looked("after it was removed");
  assert.ok(direct.connections > 0, "it went out by itself");
  direct.reset();
  await settings(lab, { httpProxy: proxy.url });
  await say(lab, id, "and with it again");
  looked("after it was set again");
  assert.deepEqual(ways, {
    "before the change": "first",
    "the running turn": "first",
    "a command of the running turn": "first",
    "the next turn": "second",
    "a command of the next turn": "second",
    "a conversation that was idle": "second",
    "after it was removed": "neither",
    "after it was set again": "first",
  });
});

/** With proxy variables in the server's own environment, as a host that needs a proxy has them. */
async function onAHostWithAProxy(play: () => Promise<void>): Promise<void> {
  for (const variable of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"]) process.env[variable] = proxy.url;
  try {
    await play();
  } finally {
    for (const variable of PROXY_NAMES) delete process.env[variable];
  }
}

for (const [name, httpProxy] of [
  ["direct-chosen", null],
  ["direct-never-asked", undefined],
] as const) {
  // The host's own variables are not the owner's choice: a conversation neither uses nor sees them.
  proxied(name, { settings: { httpProxy }, around: true, without: ["live", "requests", "entries"] }, async (lab) => {
    direct.target = portOf(lab.api.url);
    await onAHostWithAProxy(async () => {
      const id = await lab.session();
      lab.plan(id, [{ calls: [{ name: "bash", input: { command: `${PROXY_LINES}; echo that was all` } }] }, { text: "Done." }]);
      await say(lab, id, "hello directly");
      assert.equal(lab.requests(id).length, 2);
      assert.ok(direct.connections > 0);
      assert.deepEqual(proxy.facts(), [], "the host's proxy was used");
      lab.note("a command's proxy variables", lastResult(lab, id, "bash").split("\n"));
    });
  });
}

const PASSWORD = ["pa55", "word", "lab"].join("-");

proxied(
  "with-a-password",
  { envProxy: proxy.urlFor(`alice:${PASSWORD}`), settings: { httpProxy: undefined }, without: ["live", "requests"], timeout: 180_000 },
  async (lab) => {
    proxy.credentials = `alice:${PASSWORD}`;
    const printed: string[] = [];
    const { log, warn, error } = console;
    for (const name of ["log", "warn", "error"] as const) console[name] = (...args: unknown[]) => void printed.push(args.map(String).join(" "));
    try {
      const id = await lab.session();
      await say(lab, id, "hello with a password");
      // Turned away: what the person is told must not repeat the address with the password in it.
      proxy.credentials = "alice:another";
      proxy.drop();
      await say(lab, id, "with a password no longer right", 1, 120_000);
      proxy.credentials = `alice:${PASSWORD}`;
      lab.plan(id, [{ text: "Here again." }]);
      await say(lab, id, "and right again");
      const refused = await settings(lab, { httpProxy: second.url }).then(
        () => "saved",
        (reason: Error) => reason.message,
      );
      lab.note("changing the proxy in Settings", refused);
      const shown = (await lab.gooko.handle("get_settings", {}, "get", lab.client)) as Record<string, unknown>;
      lab.note("Settings show", { httpProxy: shown.httpProxy, httpProxySource: shown.httpProxySource });
      const tested = await connectionTest(lab);
      lab.note("the connection test", tested);
      await lab.quiet();
      const secrets = [PASSWORD, Buffer.from(`alice:${PASSWORD}`).toString("base64")];
      const holds = (bytes: Buffer | string) => secrets.some((secret) => bytes.includes(secret));
      const files = readdirSync(lab.root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
      assert.ok(files.length > 20);
      assert.deepEqual(
        files.map((file) => join(file.parentPath, file.name)).filter((path) => holds(readFileSync(path))),
        [],
        "the password is in a file",
      );
      assert.ok(!printed.some(holds), "the password is in the server's log");
      assert.ok(!holds(JSON.stringify([lab.watch(id), lab.host.history(id, Number.MAX_SAFE_INTEGER, 200), shown, tested, refused])), "the password was shown");
    } finally {
      Object.assign(console, { log, warn, error });
    }
  },
);

const asIs = (play: () => Promise<void>) => play();
for (const [name, set, onHost, own, conversations] of [
  ["with-scope-conversations", { httpProxyScope: "conversations" }, asIs, "direct", "proxy"],
  ["with-scope-all", { httpProxyScope: "all" }, asIs, "proxy", "proxy"],
  ["goes-directly-on-a-host-with-a-proxy", { httpProxy: null }, onAHostWithAProxy, "direct", "direct"],
] as const) {
  proxied(`server-git-${name}`, { settings: set, around: true, without: ["live", "requests", "entries"] }, async (lab) => {
    // The repository's origin, one commit ahead of the checkout, served as plain files.
    const origin = join(lab.root, "served", "origin.git");
    git(lab.root, "clone", "-q", "--bare", lab.repo, origin);
    const work = join(lab.root, "work");
    git(lab.root, "clone", "-q", origin, work);
    writeFileSync(join(work, "new.txt"), "from the origin\n");
    git(work, "add", "-A");
    git(work, "commit", "-qm", "ahead");
    git(work, "push", "-q", "origin", "main");
    git(origin, "update-server-info");
    const served = createServer((req, res) => {
      const path = join(lab.root, "served", decodeURIComponent(new URL(req.url ?? "", "http://lab").pathname));
      if (existsSync(path) && statSync(path).isFile()) res.end(readFileSync(path));
      else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => served.listen(0, "127.0.0.1", resolve));
    const { port } = served.address() as AddressInfo;
    proxy.hosts[GIT] = port;
    direct.target = port;
    if (conversations === "direct") provider(lab, lab.api.url);
    try {
      git(lab.repo, "remote", "add", "origin", `${at(GIT)}/origin.git`);
      git(lab.repo, "config", "http.curloptResolve", `${GIT}:${direct.port}:127.0.0.1`);
      git(lab.repo, "update-ref", "refs/remotes/origin/main", "HEAD");
      const input = { title: "With an origin", folders: [lab.repo], worktree: true, base: "origin/main" };
      const saved = (await lab.gooko.handle("save_project", input, "save", lab.client)) as { id: string };
      let id = "";
      await onHost(async () => {
        id = lab.gooko.createSession({ userId: lab.owner, project: saved.id, title: "From the origin", origin: "owner" });
        await lab.until(() => lab.store.conversation(id)?.status === "ready", "the session's folder");
      });
      assert.ok(existsSync(join(lab.store.conversation(id)!.cwd, "new.txt")), "the base was fetched");
      const way = () => ({ proxy: proxy.count(GIT) > 0, direct: direct.connections > 0 });
      assert.deepEqual(way(), { proxy: own === "proxy", direct: own === "direct" }, "the server's own fetch");
      lab.note("the server's own fetch went", way());
      direct.connections = 0;
      proxy.seen.length = 0;
      lab.plan(id, [{ calls: [{ name: "bash", input: { command: "git fetch -q origin main && echo fetched" } }] }, { text: "Done." }]);
      await onHost(() => say(lab, id, "fetch it yourself"));
      assert.deepEqual(way(), { proxy: conversations === "proxy", direct: conversations === "direct" }, "a conversation's fetch has no scope");
      lab.note("a conversation's fetch", lastResult(lab, id, "bash"));
    } finally {
      served.close();
    }
  });
}

proxied(
  "connection-test-and-sign-ins",
  { without: ["live", "requests", "entries"], strangers: ["api.ghe.lab.example.com", "ghe.lab.example.com"] },
  async (lab) => {
    const listed = (await lab.gooko.handle("model_auth", { action: "list" }, "list", lab.client)) as { providers: { id: string }[] };
    assert.ok(listed.providers.some(({ id }) => id === "github-copilot"));
    assert.deepEqual(sawBy(proxy), [], "listing what can be signed in to asks nobody");
    const works = await connectionTest(lab);
    assert.equal(works.ok, true, String(works.error));
    assert.equal(proxy.count(MODEL), 1);
    await proxy.stop();
    const fails = await connectionTest(lab);
    await proxy.resume();
    lab.note("the connection test", { works, "with the proxy away": fails });
    // A sign-in at a company's own GitHub, whose name leads nowhere: as far as the proxy, which knows no such host.
    const start = (await lab.gooko.handle("model_auth", { action: "start", provider: "github-copilot", method: "oauth" }, "start", lab.client)) as SignIn;
    const steps: string[] = [];
    let at = start;
    while (at.prompt && steps.length < 4) {
      steps.push(at.prompt.type);
      const value = at.prompt.type === "select" ? at.prompt.options![0]!.id : "ghe.lab.example.com";
      const answer = { action: "answer", loginId: at.loginId, promptId: at.prompt.id, value };
      at = (await lab.gooko.handle("model_auth", answer, `answer-${steps.length}`, lab.client)) as SignIn;
    }
    lab.note("a sign-in the proxy lets go nowhere", { steps, state: at.state, error: at.error });
    // One about to expire is renewed the same way.
    const stored = {
      type: "oauth",
      refresh: ["lab", "refresh"].join("-"),
      access: ["lab", "access"].join("-"),
      expires: 1,
      enterpriseUrl: "ghe.lab.example.com",
    };
    writeFileSync(join(lab.home.piDir, "auth.json"), JSON.stringify({ "github-copilot": stored }), { mode: 0o600 });
    const checked = await runWorker(lab.home, ["check"], 60_000);
    lab.note("a sign-in renewed", checked);
  },
);

interface SignIn {
  readonly loginId: string;
  readonly state: string;
  readonly error?: string;
  readonly prompt?: { readonly id: number; readonly type: string; readonly options?: readonly { readonly id: string }[] };
}

proxied("model-sign-in-renewed-in-a-conversation", { without: ["live", "requests"] }, async (lab) => {
  // The provider's own address for tokens, answered by the lab: as real as it gets without anyone's account.
  const issued = ["sk", "ant", "oat01", "lab"].join("-");
  const asked: string[] = [];
  const tokens = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    req
      .resume()
      .on("end", () =>
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ access_token: issued, refresh_token: "lab-refresh-2", expires_in: 3600 })),
      );
  });
  await new Promise<void>((resolve) => tokens.listen(0, "127.0.0.1", resolve));
  proxy.hosts["platform.claude.com"] = await tls.front((tokens.address() as AddressInfo).port);
  try {
    providers(lab, ({ anthropic }) => {
      anthropic.apiKey = undefined;
    });
    const stored = { type: "oauth", refresh: ["lab", "refresh"].join("-"), access: ["lab", "access"].join("-"), expires: 1 };
    writeFileSync(join(lab.home.piDir, "auth.json"), JSON.stringify({ anthropic: stored }), { mode: 0o600 });
    const id = await lab.session();
    await say(lab, id, "hello after an hour");
    assert.match(lab.requests(id)[0]?.headers["anthropic-beta"] ?? "", /oauth/, "the request is the one of a signed-in person");
    assert.ok(readFileSync(join(lab.home.piDir, "auth.json"), "utf8").includes(issued), "what was issued is kept");
    lab.note("the token server was asked", asked);
  } finally {
    tokens.close();
  }
});

const CODEX = "codex.lab.example.com";
for (const sockets of [true, false]) {
  proxied(`${sockets ? "websocket" : "websocket-refused"}`, { settings: { model: "openai-codex/gpt-5.6-sol" }, without: ["live", "requests"] }, async (lab) => {
    const codex = await new LabCodex().start();
    codex.refuseSockets = !sockets;
    proxy.hosts[CODEX] = await tls.front(codex.port);
    try {
      providers(lab, (all) => {
        all["openai-codex"] = { baseUrl: at(CODEX, "https"), apiKey: labCodexToken() };
      });
      const id = await lab.session();
      await say(lab, id, "hello Codex");
      await say(lab, id, "and again");
      assert.deepEqual({ sockets: codex.sockets > 0, streams: codex.streams > 0 }, { sockets, streams: !sockets });
      assert.ok(proxy.count(CODEX) > 0);
      lab.note("came", { "over a WebSocket": codex.sockets > 0, "as plain requests": codex.streams });
    } finally {
      await codex.close();
    }
  });
}

const MCP = "mcp.lab.example.com";
const AUTH = "auth.lab.example.com";

/** One of the person's own MCP servers over HTTP, its tools declared from the start. */
function addHttpServer(lab: Stage, name: string, url: string, headers?: Record<string, string>): void {
  saveMcpServer(personalMcp(lab.home, lab.owner), { name, transport: "http", url, exposure: "direct", ...(headers ? { headers } : {}) });
  writeEffectiveMcp(lab.home, lab.owner);
}

const mcpCall = (server: string, tool: string, query = "") => ({ name: `mcp__${server}__${tool}`, input: query ? { query } : {} });

for (const httpProxy of [proxy.url, null]) {
  proxied(
    httpProxy ? "mcp-server-on-this-computer" : "mcp-server-on-this-computer-without-a-proxy",
    { settings: { httpProxy }, around: !httpProxy, without: ["live", "requests", "entries"] },
    async (lab) => {
      direct.target = httpProxy ? undefined : portOf(lab.api.url);
      saveMcpServer(personalMcp(lab.home, lab.owner), { name: "labodd", transport: "stdio", command: process.execPath, args: [LAB_ODD], exposure: "direct" });
      writeEffectiveMcp(lab.home, lab.owner);
      lab.plan(lab.main, [{ calls: [mcpCall("labodd", "proxy_env")] }, { text: "Done." }]);
      await say(lab, lab.main, "what does the server have");
      lab.note("the server's proxy variables", lastResult(lab, lab.main, "mcp__labodd__proxy_env").split("\n"));
    },
  );
}

proxied("mcp-over-http", { without: ["live", "requests"] }, async (lab) => {
  const [json, stream] = await Promise.all([
    new LabMcpHttp({ name: "labjson" }).start(),
    new LabMcpHttp({ name: "labstream", sse: true, key: "Bearer lab" }).start(),
  ]);
  proxy.hosts[MCP] = json.port;
  proxy.hosts["stream.lab.example.com"] = await tls.front(stream.port);
  try {
    addHttpServer(lab, "labjson", `${at(MCP)}/mcp`);
    addHttpServer(lab, "labstream", `${at("stream.lab.example.com", "https")}/mcp`, { Authorization: "Bearer lab" });
    lab.plan(lab.main, [{ calls: [mcpCall("labjson", "echo", "as JSON"), mcpCall("labstream", "echo", "as events")] }, { text: "Done." }]);
    await say(lab, lab.main, "ask both");
    lab.note("the servers were asked", { json: json.asked, stream: stream.asked });
    lab.note("Settings' check", await lab.gooko.handle("probe_mcp", {}, "probe", lab.client));
    // Cut off, a call fails and the next one connects again: never by another way.
    proxy.behaviour = 502;
    proxy.drop();
    lab.plan(lab.main, [{ calls: [mcpCall("labjson", "echo", "cut off")] }, { text: "It failed." }]);
    // The model is behind the same proxy: only its own tunnel is let through again.
    await lab.settles(lab.main, async () => {
      await lab.send(lab.main, { type: "prompt", message: "ask while the proxy is away" });
      await lab.until(() => lab.watch(lab.main).some((frame) => frame.t === "state" && frame.state.retry !== undefined), "the retry");
      delete proxy.hosts[MCP];
      proxy.behaviour = "forward";
    });
    proxy.hosts[MCP] = json.port;
    lab.plan(lab.main, [{ calls: [mcpCall("labjson", "echo", "again")] }, { text: "Done." }]);
    await say(lab, lab.main, "ask again");
  } finally {
    await Promise.all([json.close(), stream.close()]);
  }
});

type Login = { readonly loginId: string; readonly state: string; readonly authUrl?: string; readonly message: string };

/** The person signs in: the page would send their browser back to this address, which they paste. */
async function signInTo(lab: Stage, name: string): Promise<{ state: string; message: string }> {
  const login = (await lab.gooko.handle("mcp_login_start", { name }, "login", lab.client)) as Login;
  assert.ok(login.authUrl, `no page to sign in at: ${login.message}`);
  const page = new URL(login.authUrl);
  assert.equal(page.hostname, AUTH);
  const back = new URL(page.searchParams.get("redirect_uri")!);
  back.searchParams.set("code", "lab-code");
  back.searchParams.set("state", page.searchParams.get("state") ?? "");
  const done = (await lab.gooko.handle("mcp_login_complete", { loginId: login.loginId, redirectUrl: back.href }, "complete", lab.client)) as Login;
  return { state: done.state, message: done.message };
}

const withSignIn = () => new LabMcpHttp({ name: "labauth", signIn: { origin: at(MCP, "https"), issuer: at(AUTH, "https") } }).start();

proxied("mcp-sign-in-and-renewal", { without: ["requests"] }, async (lab) => {
  const server = await withSignIn();
  proxy.hosts[MCP] = await tls.front(server.port);
  proxy.hosts[AUTH] = proxy.hosts[MCP]!;
  try {
    addHttpServer(lab, "labauth", `${at(MCP, "https")}/mcp`);
    lab.note("signing in", await signInTo(lab, "labauth"));
    lab.plan(lab.main, [{ calls: [mcpCall("labauth", "echo", "signed in")] }, { text: "Done." }]);
    await say(lab, lab.main, "use it");
    server.expire();
    lab.plan(lab.main, [{ calls: [mcpCall("labauth", "echo", "renewed")] }, { text: "Done." }]);
    await say(lab, lab.main, "use it an hour later");
    server.expire();
    server.revoked = true;
    lab.plan(lab.main, [{ calls: [mcpCall("labauth", "echo", "no longer")] }, { text: "It asks for a sign-in." }]);
    await say(lab, lab.main, "use it once the sign-in ended");
    lab.note("the server was asked", server.asked);
  } finally {
    await server.close();
  }
});

proxied(
  "mcp-sign-in-without-a-proxy-on-a-host-with-one",
  { settings: { httpProxy: null }, around: true, without: ["live", "requests", "entries"] },
  async (lab) => {
    const server = await withSignIn();
    direct.target = await tls.front(server.port);
    proxy.hosts[MCP] = direct.target;
    proxy.hosts[AUTH] = direct.target;
    provider(lab, lab.api.url);
    try {
      addHttpServer(lab, "labauth", `${at(MCP, "https")}/mcp`);
      const way = () => ({ "the host's proxy": proxy.facts(), directly: direct.connections > 0 });
      await onAHostWithAProxy(async () => {
        lab.note("signing in", { ...(await signInTo(lab, "labauth")), went: way() });
        proxy.seen.length = 0;
        direct.connections = 0;
        lab.plan(lab.main, [{ calls: [mcpCall("labauth", "echo", "signed in")] }, { text: "Done." }]);
        await say(lab, lab.main, "use it");
        lab.note("a conversation's call", { answered: lastResult(lab, lab.main, "mcp__labauth__echo"), went: way() });
      });
    } finally {
      await server.close();
    }
  },
);
