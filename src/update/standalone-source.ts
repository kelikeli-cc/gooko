// Releases for the server's own package (scripts/server-package.mjs, docs/server.md): the target is what a feed names,
// `server.json` beside the packages of a GitHub release: its version, build and commit, and for each platform the
// package's address, size and SHA-256. The latest release's by default, or that of a tag given with --ref. The package
// is downloaded, checked against the feed and unpacked beside the running copy; from there it moves like the app's
// (src/update/copies.ts). Trust is the HTTPS connection to the feed: the checksum ties the package to it.
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { appReleaseId } from "../release.ts";
import { parseVersion } from "../shared/version.ts";
import { type CopyRelease, sideBySide } from "./copies.ts";
import type { ReleaseSource, UpdatePlan } from "./types.ts";

type Run = (command: string, args: readonly string[], options?: { timeoutMs?: number }) => Promise<string>;

const RELEASES = "https://github.com/yikZero/gooko/releases";
/** The newest stable release's feed. */
export const LATEST_FEED = `${RELEASES}/latest/download/server.json`;
const tagFeed = (tag: string) => `${RELEASES}/download/${encodeURIComponent(tag)}/server.json`;

export interface PackageFile {
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
}

export interface ServerFeed {
  readonly version: string;
  readonly build: number;
  readonly commit?: string;
  /** By platform, as Node names it: `linux-x64`, `linux-arm64`. */
  readonly files: Readonly<Record<string, PackageFile>>;
}

/** Reads a feed; throws on anything this server would act on that is not what it should be. */
export function parseServerFeed(text: string): ServerFeed {
  let raw: Partial<ServerFeed>;
  try {
    raw = JSON.parse(text) as Partial<ServerFeed>;
  } catch {
    throw new Error("the release feed is not valid JSON");
  }
  if (!raw || typeof raw.version !== "string" || !parseVersion(raw.version) || !Number.isInteger(raw.build))
    throw new Error("the release feed names no version and build");
  const files: Record<string, PackageFile> = {};
  for (const [platform, file] of Object.entries(raw.files ?? {})) {
    if (!/^[0-9a-f]{64}$/.test(file?.sha256 ?? "") || !Number.isInteger(file.size) || !/^https:\/\/[^\s]+$/.test(file.url ?? ""))
      throw new Error(`the release feed's package for ${platform} has no usable address, size and SHA-256`);
    files[platform] = { url: file.url, size: file.size, sha256: file.sha256 };
  }
  return { version: raw.version, build: raw.build as number, ...(typeof raw.commit === "string" ? { commit: raw.commit } : {}), files };
}

export interface StandaloneSourceParts {
  /** The running copy: `~/.gooko/server/release`. */
  readonly installed: string;
  /** Another feed than the latest release's (`GOOKO_SERVER_FEED`: a mirror, or a rehearsal). */
  readonly feed?: string | undefined;
  /** `linux-x64`: the package this machine runs. */
  readonly platform: string;
  readonly run: Run;
  /** Boots a copy against a copy of the state and waits until it reports ready as `release`. */
  smoke(node: string, serverDir: string, release: string): Promise<void>;
}

const serverDir = (copy: string) => join(copy, "server");
const nodeOf = (copy: string) => join(copy, "node");

async function sha256(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export function standaloneSource(parts: StandaloneSourceParts): ReleaseSource {
  const { installed, run, platform } = parts;
  const copies = sideBySide({ installed, target: "the release", serverDir });
  const { next } = copies;
  const archive = `${next}.tar.gz`;
  /** curl, for its proxy support: `run` gives it the server's (src/home.ts `toolEnv`). HTTPS only, redirects included. */
  const curl = async (url: string, args: readonly string[], timeoutMs: number) => {
    const all = ["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--connect-timeout", "20", ...args, "--", url];
    try {
      return await run("curl", all, { timeoutMs });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      // Settings shows it: curl's own line, not its advice about certificates.
      throw new Error(`couldn't download ${url}: ${/^curl: .*$/m.exec(text)?.[0] ?? text}`);
    }
  };
  /** The package of the last plan, for its `prepare`. */
  let planned: { readonly id: string; readonly file: PackageFile } | undefined;

  const verify = async (plan: UpdatePlan) => {
    if (planned?.id !== plan.to) throw new Error(`no package of ${plan.to} was planned`);
    const { url, size, sha256: expected } = planned.file;
    rmSync(archive, { force: true });
    await curl(url, ["--max-filesize", String(size), "--output", archive], 30 * 60_000);
    const got = statSync(archive).size;
    if (got !== size) throw new Error(`the package is ${got} bytes, the feed says ${size}`);
    const sum = await sha256(archive);
    if (sum !== expected) throw new Error(`the package's SHA-256 is ${sum}, the feed says ${expected}`);
    return "matches the feed's SHA-256";
  };

  return {
    async plan(options, running) {
      const { ref } = options;
      // A release id (`0.4.0+123`) is the one the owner confirmed: the feed must still be at it. Anything else is a tag.
      const pinned = ref?.includes("+") ? ref : undefined;
      const url = ref && !pinned ? tagFeed(ref.replace(/^refs\/tags\//, "")) : (parts.feed ?? LATEST_FEED);
      const feed = parseServerFeed(await curl(url, ["--max-time", "60"], 90_000));
      const to: CopyRelease = { version: feed.version, build: feed.build, id: appReleaseId(feed.version, feed.build) };
      if (pinned && pinned !== to.id) return { ok: false, reason: `the newest release is now ${to.id}, not ${pinned}; check for updates again` };
      const file = feed.files[platform];
      if (!file) return { ok: false, reason: `release ${to.id} has no package for ${platform}` };
      planned = { id: to.id, file };
      return copies.plan(to, running, `v${feed.version}`);
    },
    prepare: (plan) =>
      plan.installed === plan.to
        ? [{ name: "smoke", run: async () => void (await parts.smoke(nodeOf(installed), serverDir(installed), plan.to)) }]
        : [
            { name: "verify", run: () => verify(plan) },
            {
              name: "copy",
              run: () =>
                copies.orDrop(async () => {
                  rmSync(next, { recursive: true, force: true });
                  mkdirSync(next, { mode: 0o755 });
                  await run("tar", ["-xzf", archive, "-C", next, "--strip-components=1", "--no-same-owner"], { timeoutMs: 10 * 60_000 });
                  if (copies.releaseOf(next)?.id !== plan.to) throw new Error(`the copy at ${next} is not ${plan.to}`);
                  return next;
                }),
            },
            { name: "smoke", run: () => copies.orDrop(async () => void (await parts.smoke(nodeOf(next), serverDir(next), plan.to))) },
          ],
    // The unpacked copy stays for the switch; the next run's copy step replaces a leftover.
    discard: async () => rmSync(archive, { force: true }),
    unchanged: copies.unchanged,
    switchTo: copies.switchTo,
    switchBack: copies.switchBack,
  };
}
