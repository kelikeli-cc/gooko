// Device and browser testing from a session: the agent finds agent-browser and agent-device on its PATH and the
// device-testing skill, drives a local page and the iOS simulator, and leaves evidence in GOOKO_EVIDENCE_DIR.
//   node spikes/devices.ts
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko } from "../src/gooko.ts";
import { type GookoHome, gookoHome } from "../src/home.ts";
import type { ServerMessage } from "../src/protocol.ts";
import { Store } from "../src/store.ts";
import { evidenceDir } from "../src/tools.ts";
import { check, summary } from "./lib.ts";

const real = gookoHome();
const root = mkdtempSync(join(tmpdir(), "gooko-p1-devices-"));
const home: GookoHome = { ...real, root, sessionsDir: join(root, "sessions") };
mkdirSync(home.sessionsDir, { recursive: true });
const page = join(root, "page.html");
writeFileSync(
  page,
  `<!doctype html><title>Gooko check</title><h1 id="h">Hello from Gooko ${Date.now().toString(36)}</h1><button onclick="h.textContent='Clicked'">Press me</button>`,
);

const store = new Store(join(root, "app.sqlite"));
const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-5-5" });
const gooko = new Gooko(home, store, host);
const id = gooko.createSession({
  userId: store.accounts.owner().id,
  message: [
    "This is a check of your testing tools; do not ask questions, just do it.",
    `1. With agent-browser (session name "p1"), open file://${page}, press the button, and save a screenshot as page.png in $GOOKO_EVIDENCE_DIR. Close the browser session.`,
    '2. With agent-device, open the iOS Settings app (bundle id com.apple.Preferences) on the simulator "Gooko iPhone", take a screenshot as settings.png in $GOOKO_EVIDENCE_DIR, close the agent-device session and shut the simulator down.',
    "Then reply with the heading text you saw after pressing the button, and the names of the evidence files.",
  ].join("\n"),
  origin: "owner",
});
const done = new Promise<void>((resolve) => {
  host.subscribe(id, (message: ServerMessage) => {
    if (message.t === "live" && (message.event as { type: string }).type === "agent_settled") resolve();
  });
});
await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 15 * 60_000))]);
await new Promise((resolve) => setTimeout(resolve, 3000));

const evidence = evidenceDir(home, id);
const files = existsSync(evidence) ? readdirSync(evidence) : [];
const sized = (name: string) => files.includes(name) && statSync(join(evidence, name)).size > 1000;
const reply = store
  .entries(id, 50)
  .map((row) => row.entry as { message?: { role?: string; content?: { type: string; text?: string }[] } })
  .filter((e) => e.message?.role === "assistant")
  .flatMap((e) => e.message?.content ?? [])
  .filter((b) => b.type === "text")
  .map((b) => b.text)
  .join("\n");
check("the browser screenshot is in the evidence folder", sized("page.png"), files.join(", "));
check("the page was driven (the button was pressed)", /Clicked/.test(reply), reply.slice(-200));
check("the simulator screenshot is in the evidence folder", sized("settings.png"), files.join(", "));
await host.drainAll();
await gooko.stop();
console.log(`evidence: ${evidence}`);
summary();
process.exit();
