// `gooko doctor` (read-only): what is healthy on this install and what is not, each with what to do, and a
// diagnostics file to share. Built on the setup status (status.ts). Nothing here prints a secret: the export leaves out
// credentials, keeps only the log's warnings and errors, and masks tokens, addresses and the home folder.
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hasDedicatedBrowser } from "../browser-profile.ts";
import { findCuaDriverBinary } from "../computer-control.ts";
import type { FilesStoreStats } from "../files/gc.ts";
import type { GookoHome } from "../home.ts";
import { type ClientLanguage, localizer } from "../local-text.ts";
import { localizeModelTest } from "../model-auth/test.ts";
import { cliCommand } from "../release.ts";
import { CUA_DRIVER_DOCS, CUA_DRIVER_INSTALL, olderThanTested, TESTED_CUA_DRIVER } from "../shared/cua-driver.ts";
import { readServiceInfo } from "../update/control.ts";
import { shortRelease } from "../update/report.ts";
import { masterKeyStoreFor } from "../vault/master-key.ts";
import { type VaultStatus, vaultStatus } from "../vault/status.ts";
import type { DoctorCheck, SetupStatus } from "./types.ts";

export type { DoctorCheck };

export interface DoctorInput {
  readonly home: GookoHome;
  readonly status: SetupStatus;
  /**
   * The server answers on this home (the CLI asks it; the server itself is), and the release it runs: the install
   * (`status.server.release`, read now) may have moved on without a restart.
   */
  readonly live: { readonly running: boolean; readonly detail: string; readonly release?: string };
  readonly env?: NodeJS.ProcessEnv;
  /** The words of titles, details and hints (Settings shows them); the command line and the export are English. */
  readonly language?: ClientLanguage;
  /** The saved secrets' vault (tests give one; else it is looked at here). */
  readonly vault?: VaultStatus;
  /** Optional read-only files store audit (`src/files/gc.ts`). */
  readonly files?: FilesStoreStats;
  /** The optional tools found (`optionalTools`); without it their lines are left out. */
  readonly tools?: OptionalTools;
  /** The server's machine: what installs a missing tool there. */
  readonly platform?: NodeJS.Platform;
}

/** Tools Gooko does not install that some features use (README.md's table). Missing, a feature is off, nothing fails. */
export interface OptionalTools {
  /** `signed-out`: installed, with no sign-in saved (`gh auth token` fails). */
  readonly gh: "missing" | "signed-out" | "signed-in";
  readonly agentBrowser: boolean;
  readonly agentDevice: boolean;
  readonly cuaDriver: boolean;
  /** What `cua-driver --version` printed (`0.78.0`); left out when it is missing or did not answer. */
  readonly cuaDriverVersion?: string;
  readonly chrome: boolean;
  /** ffmpeg and ffprobe both. */
  readonly ffmpeg: boolean;
}

const GB = 2 ** 30;

/** The release `cua-driver --version` prints (`cua-driver 0.78.0`), or nothing when it does not answer in time. */
function cuaDriverVersion(bin: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(bin, ["--version"], { env, encoding: "utf8", timeout: 3000, killSignal: "SIGKILL" }, (error, stdout) => {
      resolve(error ? undefined : /\b(\d+\.\d+(?:\.\d+)?)\b/.exec(stdout)?.[1]);
    });
  });
}

function onPath(name: string, path: string): boolean {
  return path.split(":").some((dir) => dir && existsSync(join(dir, name)));
}

/** Whether a command exits 0, its output thrown away (`gh auth token` prints the token: it never reaches this process). */
function succeeds(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, stdio: "ignore", timeout: 5000 });
    child.on("error", () => resolve(false));
    child.on("exit", (code) => resolve(code === 0));
  });
}

/** Looks for the optional tools on this PATH, and asks gh whether a sign-in is saved (offline: no request to GitHub). */
export async function optionalTools(env: NodeJS.ProcessEnv = process.env): Promise<OptionalTools> {
  const path = env.PATH ?? "";
  const gh = onPath("gh", path) ? ((await succeeds("gh", ["auth", "token"], env)) ? "signed-in" : "signed-out") : "missing";
  const cua = findCuaDriverBinary(env);
  const cuaVersion = cua ? await cuaDriverVersion(cua, env) : undefined;
  return {
    gh,
    agentBrowser: onPath("agent-browser", path),
    agentDevice: onPath("agent-device", path),
    cuaDriver: cua !== undefined,
    ...(cuaVersion ? { cuaDriverVersion: cuaVersion } : {}),
    chrome: hasDedicatedBrowser(),
    ffmpeg: onPath("ffmpeg", path) && onPath("ffprobe", path),
  };
}

/**
 * One line per optional tool: ok when it is there, else information (`info`) with the feature it is for and how to get
 * it. A cua-driver older than the tested release is a warning.
 */
function optionalChecks(tools: OptionalTools, reinstall: string, platform: NodeJS.Platform, l: (en: string, zh: string) => string): DoctorCheck[] {
  const restart = l(`then restart the server: ${reinstall}`, `然后重启服务端：${reinstall}`);
  const line = (id: string, title: string, found: boolean, ok: string, missing: string, hint: string): DoctorCheck =>
    found ? { id, level: "ok", title, detail: ok } : { id, level: "ok", info: true, title, detail: missing, hint };
  const gh: DoctorCheck =
    tools.gh === "signed-in"
      ? { id: "gh", level: "ok", title: "GitHub CLI", detail: l("signed in", "已登录") }
      : tools.gh === "signed-out"
        ? {
            id: "gh",
            level: "ok",
            info: true,
            title: "GitHub CLI",
            detail: l("Optional, not signed in: PR follow-up is off and assistants can’t open pull requests", "可选，尚未登录：不会跟进 PR，助手也无法开 PR"),
            hint: l("Run gh auth login in Terminal", "在终端运行 gh auth login"),
          }
        : {
            id: "gh",
            level: "ok",
            info: true,
            title: "GitHub CLI",
            detail: l("Optional, not installed: PR follow-up is off and assistants can’t open pull requests", "可选，尚未安装：不会跟进 PR，助手也无法开 PR"),
            hint: l(`Install gh (https://cli.github.com), run gh auth login, ${restart}`, `安装 gh（https://cli.github.com）并运行 gh auth login，${restart}`),
          };
  const browserMissing = [!tools.cuaDriver && "cua-driver", !tools.chrome && l("Google Chrome (or Edge, Brave)", "Google Chrome（或 Edge、Brave）")]
    .filter(Boolean)
    .join(l(" and ", " 和 "));
  const computer = line(
    "computer-control",
    l("Computer control", "电脑操控"),
    tools.cuaDriver,
    l("cua-driver found; Settings → Browser & computer use shows its permissions", "已找到 cua-driver；权限见「设置 → 浏览器与电脑操控」"),
    l("Optional, cua-driver not installed: assistants can’t use the computer’s apps", "可选，尚未安装 cua-driver：助手无法操作电脑上的应用"),
    platform === "darwin"
      ? l(`Run ${CUA_DRIVER_INSTALL}, or see Settings → Browser & computer use`, `运行 ${CUA_DRIVER_INSTALL}，或看「设置 → 浏览器与电脑操控」`)
      : l(`Needs a desktop session: ${CUA_DRIVER_DOCS}`, `需要桌面环境：${CUA_DRIVER_DOCS}`),
  );
  // An older driver still runs: a warning, with the browser and the computer's known problems behind it.
  const old = tools.cuaDriver && tools.cuaDriverVersion !== undefined && olderThanTested(tools.cuaDriverVersion);
  return [
    gh,
    line(
      "agent-browser",
      "agent-browser",
      tools.agentBrowser,
      l("on PATH", "可用"),
      l("Optional, not installed: assistants can’t test web pages and Electron apps", "可选，尚未安装：助手无法测试网页和 Electron 应用"),
      l(`Install it (https://github.com/vercel-labs/agent-browser), ${restart}`, `安装它（https://github.com/vercel-labs/agent-browser），${restart}`),
    ),
    line(
      "agent-device",
      "agent-device",
      tools.agentDevice,
      l("on PATH", "可用"),
      l("Optional, not installed: assistants can’t test on simulators and devices", "可选，尚未安装：助手无法在模拟器和设备上测试"),
      l(`Install it (https://github.com/callstack/agent-device), ${restart}`, `安装它（https://github.com/callstack/agent-device），${restart}`),
    ),
    old
      ? {
          ...computer,
          level: "warn",
          detail: l(
            `CuaDriver ${tools.cuaDriverVersion} is older than the tested ${TESTED_CUA_DRIVER} — update it`,
            `CuaDriver ${tools.cuaDriverVersion} 比测试过的 ${TESTED_CUA_DRIVER} 旧，请更新`,
          ),
          hint: l(`Run ${CUA_DRIVER_INSTALL}, ${restart}`, `运行 ${CUA_DRIVER_INSTALL}，${restart}`),
        }
      : computer,
    line(
      "browser-control",
      l("Browser control", "浏览器操控"),
      tools.cuaDriver && tools.chrome,
      l("cua-driver and a browser for it found", "已找到 cua-driver 和可用的浏览器"),
      l(
        `Optional, needs ${browserMissing}: assistants can’t use a signed-in browser of their own`,
        `可选，缺少 ${browserMissing}：助手无法使用自己的已登录浏览器`,
      ),
      l("Install what is missing; Settings → Browser & computer use shows how", "装上缺少的部分，方法见「设置 → 浏览器与电脑操控」"),
    ),
    line(
      "video",
      l("Video", "视频"),
      tools.ffmpeg,
      l("ffmpeg and ffprobe on PATH", "ffmpeg 和 ffprobe 可用"),
      l(
        "Optional, ffmpeg not installed: videos in conversations get no preview, and the model sees no frames",
        "可选，尚未安装 ffmpeg：对话里的视频没有预览，模型也看不到画面",
      ),
      l(`Install ffmpeg (it brings ffprobe), ${restart}`, `安装 ffmpeg（自带 ffprobe），${restart}`),
    ),
  ];
}

function parses(file: string): boolean | undefined {
  if (!existsSync(file)) return undefined;
  try {
    JSON.parse(readFileSync(file, "utf8"));
    return true;
  } catch {
    return false;
  }
}

/** Saved secrets: a damaged file, or a key that is missing, unreadable or not the one the secrets were sealed with. */
function vaultCheck(vault: VaultStatus, l: (en: string, zh: string) => string): DoctorCheck {
  const title = l("Saved secrets", "已保存的密钥");
  const check = (level: DoctorCheck["level"], detail: string, hint?: string): DoctorCheck => ({ id: "vault", level, title, detail, ...(hint ? { hint } : {}) });
  const sealed = vault.people.reduce((sum, p) => sum + p.sealed, 0) + (vault.server?.sealed ?? 0);
  const damaged = [...vault.people.filter((p) => p.error).map((p) => p.error!), ...(vault.server?.error ? [vault.server.error] : [])];
  const bad = vault.keys.find((k) => k.present !== true);
  if (damaged.length) {
    return check(
      "fail",
      damaged.join("; "),
      l(`Restore the file from a backup; ${cliCommand()} vault status shows the rest`, `从备份恢复这个文件；${cliCommand()} vault status 可查看其余情况`),
    );
  }
  if (sealed > 0 && bad?.notHere) return check("warn", String(bad.present));
  if (sealed > 0 && bad) {
    return check(
      "fail",
      typeof bad.present === "string"
        ? bad.present
        : l(`${sealed} saved, but the key is missing (${vault.where})`, `已保存 ${sealed} 个，但找不到主密钥（${vault.where}）`),
      l(
        "Unlock the login keychain, or restore the key these secrets were sealed with; without it they cannot be opened",
        "请解锁登录钥匙串，或恢复保存这些密钥时用的主密钥；没有它，已保存的密钥都打不开",
      ),
    );
  }
  return check("ok", sealed ? l(`${sealed}, key in ${vault.where}`, `${sealed} 个，主密钥在 ${vault.where}`) : l("none yet", "还没有"));
}

export function doctorChecks({
  home,
  status,
  live,
  env = process.env,
  language,
  vault,
  files,
  tools,
  platform = process.platform,
}: DoctorInput): DoctorCheck[] {
  const l = localizer(language);
  const checks: DoctorCheck[] = [];
  const add = (check: DoctorCheck) => checks.push(check);
  const serverDir = join(home.root, "server");
  const { server, models } = status;
  // How the service comes back with a fresh PATH: the app's Repair, the package's command, or the checkout's script.
  const reinstall = {
    app: l("use Settings → Computer & devices → Advanced → Repair background service", "到「设置 → 电脑与设备 → 高级设置」点「修复后台服务」"),
    standalone: l("run gooko-server service restart on it", "在服务端的电脑上运行 gooko-server service restart"),
    source: l("run scripts/launchd.sh install in the checkout", "在源码目录运行 scripts/launchd.sh install"),
  }[server.mode];

  const behind = live.running && live.release !== undefined && live.release !== server.release;
  add({
    id: "server",
    level: live.running ? (behind ? "warn" : "ok") : "fail",
    title: l("Server", "服务端"),
    detail: behind
      ? l(
          `${shortRelease(server.release)} installed (${server.mode}), but the server still runs ${shortRelease(live.release)}; ${live.detail}`,
          `已安装 ${shortRelease(server.release)}（${server.mode}），但服务端运行的仍是 ${shortRelease(live.release)}；${live.detail}`,
        )
      : `${server.release} (${server.mode}); ${live.detail}`,
    ...(!live.running
      ? { hint: l(`Start it again: ${reinstall}. The log is server/logs/gooko.log`, `重新启动它：${reinstall}。日志在 server/logs/gooko.log`) }
      : behind
        ? {
            hint:
              server.mode !== "source"
                ? l(
                    "Update the server in Settings → Updates & about: it restarts onto the installed copy",
                    "到「设置 → 更新与关于」更新服务端，它会重启到已安装的版本",
                  )
                : l(
                    "Run node src/cli.ts update: it checks the installed commit and restarts onto it",
                    "运行 node src/cli.ts update，它会先检查已安装的提交，再重启到这个版本",
                  ),
          }
        : {}),
  });
  const service = readServiceInfo(serverDir);
  add(
    service && service.manager !== "none"
      ? {
          id: "service",
          level: "ok",
          title: l("Service", "后台服务"),
          detail: "target" in service ? `${service.manager} ${service.target}` : l("Started again when it exits", "退出后会自动重启"),
        }
      : {
          id: "service",
          level: "warn",
          title: l("Service", "后台服务"),
          detail: l("Not managed as a background service (won’t restart automatically)", "未由系统后台服务管理（退出后不会自动重启）"),
          hint:
            server.mode === "standalone"
              ? l("Run gooko-server service install", "运行 gooko-server service install")
              : l("Install it from the app, or scripts/launchd.sh install from a checkout", "在 App 里安装，或在源码目录运行 scripts/launchd.sh install"),
        },
  );
  add({ id: "runtime", level: "ok", title: l("Runtime", "运行环境"), detail: `Node ${server.node}, Pi ${server.pi}, protocol ${server.protocol}` });
  add(
    status.git
      ? { id: "git", level: "ok", title: "Git", detail: l("available", "可用") }
      : {
          id: "git",
          level: "warn",
          title: "Git",
          detail: l("Not installed, so changes aren’t versioned and Git projects can’t be added", "尚未安装，改动不会留存版本记录，也无法添加 Git 项目"),
          hint:
            platform === "darwin"
              ? l("Install Apple’s command line tools: xcode-select --install", "安装 Apple 命令行工具：xcode-select --install")
              : l("Install git with the system’s package manager", "用系统的包管理器安装 git"),
        },
  );
  const proxy = status.network;
  add({
    id: "network",
    level: "ok",
    title: l("Network", "网络"),
    detail: proxy.proxy
      ? `${l("proxy", "代理")} ${proxy.proxy} (${proxy.source === "env" ? "GOOKO_HTTP_PROXY" : l("Settings", "设置")}${proxy.everything ? l(", all requests", "，含其他网络请求") : ""})`
      : proxy.source === "unset"
        ? l("direct (never asked)", "直接连接（还没设置过）")
        : l("direct", "直接连接"),
  });
  add(
    models.unknown
      ? {
          id: "sign-ins",
          level: "warn",
          title: l("Model sign-ins", "模型登录"),
          detail: l("Couldn’t read model sign-ins", "无法读取模型登录状态"),
          hint: l("See server/logs/gooko.log; check pi/models.json if you edited it", "查看 server/logs/gooko.log；如果改过 pi/models.json 请检查格式"),
        }
      : models.providers.length
        ? { id: "sign-ins", level: "ok", title: l("Model sign-ins", "模型登录"), detail: models.providers.join(", ") }
        : {
            id: "sign-ins",
            level: "fail",
            title: l("Model sign-ins", "模型登录"),
            detail: l("No model provider signed in", "尚未登录任何模型服务商"),
            hint: l("Sign in under Settings → Models & providers", "请前往「设置 → 模型与服务商」登录"),
          },
  );
  for (const provider of models.failing) {
    add({
      id: `sign-in:${provider}`,
      level: "warn",
      title: l("Model sign-in", "模型登录"),
      detail: l(`${provider} stopped working`, `${provider} 的登录失效了`),
      hint: l("Sign in to it again in Settings → Models & providers", "在「设置 → 模型与服务商」里重新登录"),
    });
  }
  if (!models.unknown)
    add(
      models.mainReachable
        ? { id: "main-model", level: "ok", title: l("Main model", "主模型"), detail: models.main }
        : {
            id: "main-model",
            level: "fail",
            title: l("Main model", "主模型"),
            detail: l(`${models.main}: its provider is not signed in`, `${models.main}：还没登录它的服务商`),
            hint: l("Sign in to it, or pick another model in Settings → Models & providers", "登录它的服务商，或在「设置 → 模型与服务商」里换一个模型"),
          },
    );
  add(vaultCheck(vault ?? vaultStatus(home.root, masterKeyStoreFor(home.root, env)), l));
  const test = status.lastTest ? localizeModelTest(status.lastTest, language) : undefined;
  if (test) {
    const when = new Date(test.at).toISOString();
    const kindLabel = test.kind === "auth" ? l("sign-in", "登录问题") : test.kind === "network" ? l("network", "网络问题") : l("error", "其他错误");
    add(
      test.ok
        ? {
            id: "test",
            level: "ok",
            title: l("Connectivity test", "连通测试"),
            detail: l(`${test.model} answered (${when})`, `${test.model} 有回复（${when}）`),
          }
        : {
            id: "test",
            level: "warn",
            title: l("Connectivity test", "连通测试"),
            detail: l(
              `${test.model} failed (${kindLabel}, ${when}): ${test.error ?? ""}`,
              `${test.model} 失败（${kindLabel}，${when}）：${test.error ?? ""}`,
            ).trim(),
            hint:
              test.kind === "auth"
                ? l("Sign in again in Settings → Models & providers", "在「设置 → 模型与服务商」里重新登录")
                : test.kind === "network"
                  ? l("Check the network, or the proxy in Settings → Computer & devices", "检查网络，或「设置 → 电脑与设备」里的代理")
                  : l("See the error; try another model", "看一下报错，或换一个模型试试"),
          },
    );
  }
  const mount = env.GOOKO_REQUIRE_MOUNT;
  if (mount) {
    add(
      existsSync(mount)
        ? { id: "mount", level: "ok", title: l("Required volume", "必需的磁盘"), detail: mount }
        : {
            id: "mount",
            level: "fail",
            title: l("Required volume", "必需的磁盘"),
            detail: l(`${mount} is not mounted`, `${mount} 没有挂载`),
            hint: l("Mount it; the server waits for it", "挂载它，服务端会等它出现"),
          },
    );
  }
  try {
    const fs = statfsSync(home.root);
    const free = fs.bavail * fs.bsize;
    const detail = l(`${(free / GB).toFixed(1)} GB free`, `剩余 ${(free / GB).toFixed(1)} GB`);
    const title = l("Disk", "磁盘空间");
    add(
      free < GB
        ? {
            id: "disk",
            level: "fail",
            title,
            detail,
            hint: l("Free some space: conversations and backups stop being written", "清理一些空间，否则对话和备份会写不进去"),
          }
        : free < 5 * GB
          ? { id: "disk", level: "warn", title, detail, hint: l("Free some space", "清理一些空间") }
          : { id: "disk", level: "ok", title, detail },
    );
  } catch {}
  if (files) {
    const fmtMb = (b: number) => `${(b / (1024 * 1024)).toFixed(1)} MB`;
    const totalBytes = files.diskBlobBytes + files.thumbsBytes + files.framesBytes;
    add({
      id: "files",
      level: "ok",
      title: l("Files store", "文件目录"),
      detail: l(
        `${files.diskBlobs} blobs, ${fmtMb(totalBytes)} (${files.orphanBlobs} unreferenced, ${fmtMb(files.orphanBlobBytes)})`,
        `${files.diskBlobs} 个文件，${fmtMb(totalBytes)}（${files.orphanBlobs} 个未引用，${fmtMb(files.orphanBlobBytes)}）`,
      ),
    });
  }
  for (const [id, file] of [
    ["settings", join(home.root, "settings.json")],
    ["mcp", join(home.piDir, "mcp.json")],
  ] as const) {
    const ok = parses(file);
    if (ok === false)
      add({
        id,
        level: "fail",
        title: `${id}.json`,
        detail: l(`${file} is not valid JSON`, `${file} 不是有效的 JSON`),
        hint: l("Fix or remove it; Gooko uses the defaults meanwhile", "修好或删掉它，在那之前 Gooko 用默认设置"),
      });
  }
  const report = latestUpdate(serverDir);
  if (report && ["failed", "rolled_back", "rollback_failed", "interrupted"].includes(report.status)) {
    const statusLabel =
      report.status === "failed"
        ? l("Failed", "更新失败")
        : report.status === "rolled_back"
          ? l("Rolled back", "已回滚")
          : report.status === "rollback_failed"
            ? l("Rollback failed", "回滚失败")
            : l("Interrupted", "已中断");
    add({
      id: "update",
      level: report.status === "rollback_failed" ? "fail" : "warn",
      title: l("Last update", "上次更新"),
      detail: report.error ? l(`${statusLabel}: ${report.error}`, `${statusLabel}：${report.error}`) : statusLabel,
      hint: l("See server/update/runs and the update log", "看 server/update/runs 和更新日志"),
    });
  }
  // Last: information about features, after what needs attention.
  if (tools) for (const check of optionalChecks(tools, reinstall, platform, l)) add(check);
  return checks;
}

/** `doctor`'s exit status: 1 when a check failed. A missing optional tool is never a failure. */
export function doctorExitCode(checks: readonly DoctorCheck[]): number {
  return checks.some((check) => check.level === "fail") ? 1 : 0;
}

function latestUpdate(serverDir: string): { status: string; error?: string; from?: string; to?: string; id?: string } | undefined {
  const runs = join(serverDir, "update", "runs");
  try {
    const last = readdirSync(runs)
      .filter((name) => name.endsWith(".json"))
      .sort()
      .at(-1);
    return last ? JSON.parse(readFileSync(join(runs, last), "utf8")) : undefined;
  } catch {
    return undefined;
  }
}

/** Masks what should not leave the Mac: tokens and keys, e-mail addresses, URLs, addresses, the home folder. */
export function redact(text: string, home = homedir()): string {
  return (
    text
      .replaceAll(home, "~")
      // Folders under home say whose Mac and which projects; Gooko's own folder is the same everywhere.
      .replace(/~\/(?!\.gooko\b)[^\s"'<>:,)]+/g, "~/<path>")
      .replace(/\b(ENOTFOUND|EAI_AGAIN)\s+[^\s"',)]+/g, "$1 <host>")
      .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, "<key>")
      .replace(/\bgh[pousr]_[A-Za-z0-9]{16,}/g, "<token>")
      .replace(/\bxox[abposr]-[A-Za-z0-9-]{8,}/g, "<token>")
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "<token>")
      .replace(/\bya29\.[A-Za-z0-9._-]{8,}/g, "<token>")
      .replace(/\bAIza[A-Za-z0-9_-]{20,}/g, "<key>")
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 <token>")
      // `access_token=…`, `"client_secret": "…"`, `password: …`
      .replace(/\b([A-Za-z_-]*(?:token|secret|password|passwd|api[_-]?key|authorization))(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$2<redacted>")
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>")
      // Which repositories and hosts: only that there was one.
      .replace(/\b(https?|wss?):\/\/[^\s"'<>)]+/g, "$1://<url>")
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (ip) => (ip.startsWith("127.") || ip === "0.0.0.0" ? ip : "<ip>"))
      .replace(/\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*\]/g, "[<ip>]")
      // IPv6: a `::` or four colons (times have two).
      .replace(/(?<![\w:])[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,}(?![\w:])/g, (s) => (s.includes("::") || (s.match(/:/g)?.length ?? 0) >= 4 ? "<ip>" : s))
      .replace(/\b[A-Za-z0-9-]+\.local\b/g, "<host>.local")
  );
}

/** Every string in a value, masked (before JSON escapes a quote in a log line and hides a key from `redact`). */
function redactAll<T>(value: T, home?: string): T {
  if (typeof value === "string") return redact(value, home) as T;
  if (Array.isArray(value)) return value.map((item) => redactAll(item, home)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactAll(v, home)])) as T;
  return value;
}

/** The settings that help and say nothing about whose Mac this is (no folders, addresses, branch prefix or remotes). */
const SHARED_SETTINGS = [
  "model",
  "mainModel",
  "mainThinkingLevel",
  "assistantModel",
  "thinkingLevel",
  "assistantThinkingLevel",
  "models",
  "keepAwake",
  "listenOnNetwork",
  "browserControl",
  "computerControl",
  "memoryDream",
  "memoryRecall",
  "memoryCapture",
  "settleCheck",
] as const;

/** The last part of the log, without reading a log nothing rotates into memory. */
function logTail(file: string, bytes = 2 * 2 ** 20): string[] {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString("utf8").split("\n");
    // The first line is likely cut.
    return size > length ? lines.slice(1) : lines;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** One file to share when asking for help: the checks, the status and settings without secrets, the log's problems. */
export function diagnostics(input: DoctorInput & { readonly checks: readonly DoctorCheck[] }): string {
  const { home, status, checks } = input;
  const serverDir = join(home.root, "server");
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(readFileSync(join(home.root, "settings.json"), "utf8")) as Record<string, unknown>;
  } catch {}
  const kept = Object.fromEntries(SHARED_SETTINGS.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]]));
  const update = settings.update as { remote?: unknown; branch?: unknown } | undefined;
  const log = logTail(join(serverDir, "logs", "gooko.log"))
    .filter((line) => /error|fail|warn|exception|fatal|SIGTERM|server on|exited|crash/i.test(line))
    .slice(-200);
  const report = latestUpdate(serverDir);
  const bundle = {
    generatedAt: new Date().toISOString(),
    checks,
    status: { ...status, network: { source: status.network.source, proxy: status.network.proxy ? "<set>" : undefined } },
    settings: {
      ...kept,
      publicUrls: Array.isArray(settings.publicUrls) ? settings.publicUrls.length : 0,
      httpProxy: settings.httpProxy ? "<set>" : settings.httpProxy,
      ...(update ? { update: { ...(update.remote ? { remote: "<set>" } : {}), ...(update.branch ? { branch: update.branch } : {}) } } : {}),
    },
    service: readServiceInfo(serverDir),
    lastUpdate: report && { id: report.id, status: report.status, from: report.from, to: report.to, error: report.error },
    log,
  };
  return `${JSON.stringify(redactAll(bundle), null, 2)}\n`;
}
