// The desktop release published for everyone (`gookoReleaseFeed` in the app's package.json: GitHub Releases), read by
// the app itself so a Mac gets updates whichever server it is connected to: servers know nothing of desktop builds.
// Every file in it is an https:// address. Nothing here is trusted for the install: updater.ts checks the download's
// size and SHA-256 against this manifest and the app inside it against the running app's signature.
import fs from "node:fs";
import path from "node:path";
import { parseVersion } from "../../../src/shared/version.ts";
import type { DesktopDeltaInfo, DesktopReleaseInfo } from "../src/clientTypes.ts";

const SHA256_RE = /^[a-f0-9]{64}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
/** Characters of notes per language kept: as many as a release may have (scripts/release-notes.mjs, LIMIT). */
const NOTES_LIMIT = 4000;
const FETCH_TIMEOUT_MS = 20_000;

/**
 * The manifest's address: GOOKO_RELEASE_FEED (empty: none), else the app's package.json. None when it is not https.
 */
export function releaseFeedUrl(appPath: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  let url: unknown = env.GOOKO_RELEASE_FEED;
  if (url === undefined) {
    try {
      url = JSON.parse(fs.readFileSync(path.join(appPath, "package.json"), "utf8")).gookoReleaseFeed;
    } catch {}
  }
  return httpsUrl(url);
}

/**
 * The Beta channel's manifest beside a Stable feed on GitHub (`…/releases/latest/download/latest.json`): the rolling
 * `beta` release's, which the release workflow points at the newest release or beta (docs/releases/README.md). None
 * beside any other feed: no Beta channel there.
 */
export function betaFeedUrl(stable: string | undefined): string | undefined {
  const match = stable ? /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/)latest\/download\/latest\.json$/.exec(stable) : null;
  return match ? `${match[1]}download/beta/latest.json` : undefined;
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

const positiveInt = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined);
const sha256 = (value: unknown): string | undefined => {
  const s = typeof value === "string" ? value.trim().toLowerCase() : "";
  return SHA256_RE.test(s) ? s : undefined;
};

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/** A release from the public manifest, or undefined when any field is missing or not what a release has. */
export function parsePublicRelease(raw: unknown): DesktopReleaseInfo | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === "string" ? obj.version.trim() : "";
  const build = positiveInt(obj.build);
  const arch = obj.arch === "arm64" || obj.arch === "x64" ? obj.arch : undefined;
  const publishedAt = typeof obj.publishedAt === "string" ? obj.publishedAt.trim() : "";
  const platform = obj.platform === "darwin" ? "darwin" : undefined;
  const sha = sha256(obj.sha256);
  const size = positiveInt(obj.size);
  const notes = typeof obj.notes === "string" ? obj.notes.trim().slice(0, NOTES_LIMIT) : "";
  const zipPath = httpsUrl(obj.zipPath);
  // A version the updater could not compare is no release (src/shared/version.ts).
  if (!parseVersion(version) || !build || !arch || !platform || !sha || !size || !publishedAt || !zipPath) {
    return undefined;
  }
  const out: Writable<DesktopReleaseInfo> = { version, build, arch, platform, sha256: sha, size, notes, publishedAt, zipPath };
  if (obj.localizedNotes && typeof obj.localizedNotes === "object" && !Array.isArray(obj.localizedNotes)) {
    const localized: Record<string, string> = {};
    for (const [tag, text] of Object.entries(obj.localizedNotes).slice(0, 16)) {
      if (LANGUAGE_TAG_RE.test(tag) && typeof text === "string" && text.trim()) localized[tag] = text.trim().slice(0, NOTES_LIMIT);
    }
    if (Object.keys(localized).length) out.localizedNotes = localized;
  }
  if (obj.dmgPath !== undefined) {
    const dmgPath = httpsUrl(obj.dmgPath);
    if (!dmgPath) return undefined;
    out.dmgPath = dmgPath;
  }
  if (obj.aarPath !== undefined || obj.aarSha256 !== undefined || obj.aarSize !== undefined) {
    const aar = { aarPath: httpsUrl(obj.aarPath), aarSha256: sha256(obj.aarSha256), aarSize: positiveInt(obj.aarSize) };
    if (!aar.aarPath || !aar.aarSha256 || !aar.aarSize) return undefined;
    out.aarPath = aar.aarPath;
    out.aarSha256 = aar.aarSha256;
    out.aarSize = aar.aarSize;
  }
  if (obj.delta !== undefined) {
    const d = obj.delta && typeof obj.delta === "object" && !Array.isArray(obj.delta) ? (obj.delta as Record<string, unknown>) : {};
    const manifestPath = httpsUrl(d.manifestPath);
    const manifestSha256 = sha256(d.manifestSha256);
    const manifestSize = positiveInt(d.manifestSize);
    const packPath = httpsUrl(d.packPath);
    const packSize = positiveInt(d.packSize);
    const blockSize = positiveInt(d.blockSize);
    if (
      manifestPath === undefined ||
      manifestSha256 === undefined ||
      manifestSize === undefined ||
      packPath === undefined ||
      packSize === undefined ||
      blockSize === undefined
    ) {
      return undefined;
    }
    const delta: DesktopDeltaInfo = { manifestPath, manifestSha256, manifestSize, packPath, packSize, blockSize };
    out.delta = delta;
  }
  return out;
}

/**
 * Fetches and reads the public manifest. Resolves undefined when nothing is published there (404: no release yet, or
 * a repository that is not public); rejects on a network error, a timeout or a manifest that is not a release.
 */
export async function fetchPublicRelease({
  url,
  fetch,
  signal,
}: {
  url: string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  signal?: AbortSignal;
}): Promise<DesktopReleaseInfo | undefined> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: "no-store" });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`release feed answered ${response.status}`);
  if (Number(response.headers.get("content-length")) > 64 * 1024) throw new Error("release feed manifest is too large");
  const text = await response.text();
  if (text.length > 64 * 1024) throw new Error("release feed manifest is too large");
  const release = parsePublicRelease(JSON.parse(text));
  if (!release) throw new Error("release feed manifest is not a release");
  return release;
}
