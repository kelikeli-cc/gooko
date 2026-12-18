// Archive validation and staging helpers for macOS updates (.aar Apple Archive, .zip ditto fallback, and delta pack).
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { DesktopReleaseInfo, DesktopUpdatePhase } from "../src/clientTypes.ts";
import { applyDeltaUpdate } from "./delta-update.ts";
import type { UpdateNet } from "./http-download.ts";
import { say } from "./main-text.ts";

const execFileAsync = promisify(execFile);

/** Validates archive listing output so archives cannot extract outside `allowedRoots`. */
export function validateArchiveEntries(output: string, allowedRoots: readonly string[]): void {
  const lines = String(output ?? "")
    .split(/\r?\n/)
    .filter((l) => l.length > 0);
  if (lines.length === 0) throw new Error(say("emptyUpdate"));
  for (const entry of lines) {
    if (entry.startsWith("/") || entry.includes("\0")) {
      throw new Error(say("badPath"));
    }
    const parts = entry.split("/");
    if (parts.some((p) => p === "..")) {
      throw new Error(say("pathEscape"));
    }
    const top = parts[0] ?? "";
    if (!allowedRoots.includes(top)) {
      throw new Error(say("unexpectedEntry", top));
    }
  }
}

/** Validates `zipinfo -1` output so archives cannot extract outside `Gooko.app/` or `__MACOSX/`. */
export function validateZipEntries(output: string): void {
  validateArchiveEntries(output, ["Gooko.app", "__MACOSX"]);
}

/** Validates `aa list -i` output so Apple Archives cannot extract outside `Gooko.app/`. */
export function validateAaEntries(output: string): void {
  validateArchiveEntries(output, ["Gooko.app"]);
}

/** A full archive to try: Apple Archive first, then the zip. */
export interface FullArchiveAttempt {
  kind: "aar" | "zip";
  url: string;
  size: number;
  sha256: string;
}

/** Streams `url` to `destPath`, giving back how many bytes it was and their SHA-256 (updater.ts). */
export type DownloadWithSha256 = (opts: {
  url: string;
  destPath: string;
  expectedSize: number;
  signal: AbortSignal;
  net: UpdateNet;
  onProgress: (done: number, total: number) => void;
}) => Promise<{ bytes: number; sha256: string }>;

export interface StageUpdateOptions {
  rel: DesktopReleaseInfo;
  stageRoot: string;
  extractDir: string;
  stagedApp: string;
  currentAppDir: string;
  deltaManifestUrl: string | undefined;
  deltaPackUrl: string | undefined;
  fullAttempts: readonly FullArchiveAttempt[];
  signal: AbortSignal;
  net: UpdateNet;
  downloadWithSha256: DownloadWithSha256;
  onState: (next: { phase?: DesktopUpdatePhase; downloadedBytes?: number; totalBytes?: number }) => void;
}

/**
 * Downloads and stages `Gooko.app` into `extractDir`, preferring block-level delta reconstruction against
 * `currentAppDir`, then `.aar` (Apple Archive; `aa` reads LZMA and LZFSE alike), then `.zip` (ditto).
 */
export async function stageUpdateBundle({
  rel,
  stageRoot,
  extractDir,
  stagedApp,
  currentAppDir,
  deltaManifestUrl,
  deltaPackUrl,
  fullAttempts,
  signal,
  net,
  downloadWithSha256,
  onState,
}: StageUpdateOptions): Promise<boolean> {
  if (rel.delta && deltaManifestUrl && deltaPackUrl) {
    const deltaManifestFile = path.join(stageRoot, "delta.json");
    try {
      const manifestRes = await downloadWithSha256({
        url: deltaManifestUrl,
        destPath: deltaManifestFile,
        expectedSize: rel.delta.manifestSize,
        signal,
        net,
        onProgress: () => undefined,
      });
      if (signal.aborted) return false;
      if (manifestRes.bytes !== rel.delta.manifestSize || manifestRes.sha256.toLowerCase() !== String(rel.delta.manifestSha256).toLowerCase()) {
        throw new Error(say("shaMismatch"));
      }
      const deltaManifest = JSON.parse(fs.readFileSync(deltaManifestFile, "utf8"));
      await applyDeltaUpdate({
        manifest: deltaManifest,
        currentAppDir,
        stagedAppDir: stagedApp,
        packUrl: deltaPackUrl,
        signal,
        net,
        onPlan: (missingBytes) => onState({ phase: "downloading", downloadedBytes: 0, totalBytes: missingBytes }),
        onProgress: (done, total) => onState({ downloadedBytes: done, totalBytes: total }),
      });
      if (signal.aborted) return false;
      onState({ phase: "verifying" });
      return true;
    } catch (deltaErr) {
      if (signal.aborted) return false;
      fs.rmSync(extractDir, { recursive: true, force: true });
      fs.rmSync(deltaManifestFile, { force: true });
      if (fullAttempts.length === 0) throw deltaErr;
      console.warn("delta update fell back to full archive:", deltaErr instanceof Error ? deltaErr.message : deltaErr);
    }
  }

  let lastErr: unknown;
  for (const attempt of fullAttempts) {
    const archiveFile = path.join(stageRoot, attempt.kind === "aar" ? "update.aar" : "update.zip");
    try {
      onState({ phase: "downloading", downloadedBytes: 0, totalBytes: attempt.size });
      const { bytes, sha256 } = await downloadWithSha256({
        url: attempt.url,
        destPath: archiveFile,
        expectedSize: attempt.size,
        signal,
        net,
        onProgress: (done, total) => onState({ downloadedBytes: done, totalBytes: total }),
      });
      if (signal.aborted) return false;

      onState({ phase: "verifying" });
      if (bytes !== attempt.size || sha256.toLowerCase() !== String(attempt.sha256).toLowerCase()) {
        throw new Error(say("shaMismatch"));
      }

      if (attempt.kind === "aar") {
        const { stdout: aaEntries } = await execFileAsync("/usr/bin/aa", ["list", "-i", archiveFile], {
          timeout: 30_000,
          maxBuffer: 16 * 1024 * 1024,
          signal,
        });
        validateAaEntries(aaEntries);
        if (signal.aborted) return false;
        onState({ phase: "extracting" });
        fs.mkdirSync(extractDir, { recursive: true });
        await execFileAsync("/usr/bin/aa", ["extract", "-i", archiveFile, "-d", extractDir], { timeout: 120_000, signal });
      } else {
        const { stdout: zipEntries } = await execFileAsync("/usr/bin/zipinfo", ["-1", archiveFile], {
          timeout: 30_000,
          maxBuffer: 16 * 1024 * 1024,
          signal,
        });
        validateZipEntries(zipEntries);
        if (signal.aborted) return false;
        onState({ phase: "extracting" });
        fs.mkdirSync(extractDir, { recursive: true });
        await execFileAsync("/usr/bin/ditto", ["-x", "-k", archiveFile, extractDir], { timeout: 120_000, signal });
      }
      if (signal.aborted) return false;
      return true;
    } catch (err) {
      lastErr = err;
      if (signal.aborted) return false;
      console.warn(`update archive (${attempt.kind}) failed:`, err instanceof Error ? err.message : err);
      fs.rmSync(extractDir, { recursive: true, force: true });
      fs.rmSync(archiveFile, { force: true });
    }
  }
  throw lastErr ?? new Error(say("noApp"));
}
