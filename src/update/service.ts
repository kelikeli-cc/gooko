// The server's side of an update asked for from the app or by an agent: what the owner sees before they confirm
// (the running release, the target, the commits between), the pending requests of conversations, starting the
// updater outside the server's process tree, and telling the requester how a run ended. A server run from a checkout
// updates from git; one the app installed, from the copy inside the app on this Mac (src/update/app-source.ts); the
// server's own package, from the newest release (src/update/standalone-source.ts).
import { randomUUID } from "node:crypto";
import { MemoryAttentionBackend } from "../attention/backend.ts";
import { AttentionStore } from "../attention/store.ts";
import { type ClientLanguage, clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import type { PendingUpdateCard } from "../protocol.ts";
import type { Release } from "../release.ts";
import { loadSettings } from "../settings.ts";
import { appHelperFor } from "./app-source.ts";
import { describeReport, nextClockTime } from "./cli.ts";
import { appRunner, launchUpdater, readServiceInfo, type UpdaterRunner } from "./control.ts";
import { upToDate } from "./engine.ts";
import { activeRun, BEFORE_HOLD, listReports, markInterrupted, newRunId, saveReport, type UpdatePaths, updateRunning } from "./report.ts";
import { systemPorts } from "./system.ts";
import type { PlanResult, UpdateCommit, UpdateReport, UpdateRequester } from "./types.ts";

const REQUEST_TTL_MS = 60 * 60_000;
const MAX_COMMITS = 50;

export interface UpdateCheck {
  readonly from: string;
  readonly to: string;
  /** The version of `to`, when `to` is a commit. */
  readonly toVersion?: string;
  readonly source: string;
  /** How many changes to the server `to` has. 0 with another `to`: only the apps or the docs changed, nothing to update. */
  readonly behind: number;
  readonly commits: readonly UpdateCommit[];
  readonly checkedAt: number;
}

export interface UpdateRunView {
  readonly id: string;
  readonly status: UpdateReport["status"];
  readonly step?: string;
  readonly from?: string;
  readonly to?: string;
  readonly error?: string;
  readonly waiting?: readonly string[];
  /** Until when it waits for idle before holding anyway (epoch ms). */
  readonly deadline?: number;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly requester: UpdateRequester["kind"];
}

export interface ServerUpdateState {
  /** The release this server process started from (src/release.ts): a commit, or `version+build` for a packaged copy. */
  readonly commit?: string;
  /** Its version, also for a commit. */
  readonly version: string;
  /** How it was installed: from a checkout (updates from git), by the app (from its copy) or as a package (from the releases). */
  readonly mode: Release["mode"];
  readonly check?: UpdateCheck;
  /** Why an update cannot be started or checked (no service manager, local changes, no upstream…). */
  readonly unavailable?: string;
  /** The latest run, running or ended. */
  readonly run?: UpdateRunView;
}

export interface UpdateRequestView {
  readonly request: string;
  readonly from: string;
  readonly to: string;
  readonly source: string;
  readonly behind: number;
  readonly commits: readonly UpdateCommit[];
}

export interface UpdateServiceOptions {
  readonly home: GookoHome;
  readonly paths: UpdatePaths;
  readonly release: Release;
  /** Unified SQLite-backed attention store for pending `request_update` cards. */
  readonly attention?: AttentionStore;
  /** Leaves a note for the conversation that asked. */
  readonly note: (conversation: string, subject: string, text: string) => void;
  /** `running`: this server's own release, which an update moves on from (the install may be ahead of it). */
  readonly plan?: (running: string) => Promise<PlanResult>;
  readonly launch?: (args: readonly string[], runner?: UpdaterRunner) => void;
  readonly serviceUnavailable?: () => string | undefined;
  readonly now?: () => number;
  readonly watchMs?: number;
}

export interface UpdateService {
  state(language?: ClientLanguage): ServerUpdateState;
  check(language?: ClientLanguage): Promise<ServerUpdateState>;
  /** An agent asks: nothing runs until the owner confirms the returned request from the app. */
  request(conversation: string): Promise<UpdateRequestView | { readonly upToDate: true; readonly commit: string }>;
  /** The owner's confirmation, from a paired device: of a conversation's request, or of the target shown in Settings. */
  start(input: { readonly request?: string | undefined; readonly to?: string | undefined; readonly force?: boolean; readonly by?: string | undefined }): {
    readonly run: string;
  };
  /** A pending request of this conversation, for the app's card. */
  pending(request: string): UpdateRequestView | undefined;
  deliverNotices(): void;
  dispose(): void;
}

export function outcomeNotice(report: UpdateReport): string {
  return `Gooko server ${describeReport(report)}`.trim();
}

const targetZh = (target: string) => (target === "the release" ? "最新发布的版本" : "应用内置的服务版本");

function localizeUpdateReason(reason: string, language?: ClientLanguage): string {
  if (language !== "zh-CN") return reason;
  if (reason === "the server does not run under a service manager, so nothing would start it again") {
    return "Gooko 未以系统后台服务运行，更新后无法自动重启";
  }
  if (reason === "the install's checkout is not on a branch (detached HEAD), so it cannot fast-forward") {
    return "当前代码目录不在任何分支上（detached HEAD）";
  }
  const dirty = /^the install's checkout has local changes \((.+)\)$/.exec(reason);
  if (dirty) return `当前代码目录有未提交的本地修改（${dirty[1]}）`;
  const upstream = /^branch (.+) tracks no remote branch/.exec(reason);
  if (upstream) return `分支 ${upstream[1]} 尚未关联远程分支`;
  // The target is the app's server or the newest release (src/update/copies.ts).
  const older = /^(the app's server|the release) \((.+)\) is older than the running one \((.+)\)$/.exec(reason);
  if (older) return `${targetZh(older[1]!)}（${older[2]}）比当前运行版本（${older[3]}）更旧`;
  const incomparable = /^(the app's server|the release) \((.+)\) cannot be compared with the running one \((.+)\)$/.exec(reason);
  if (incomparable) return `无法比较${targetZh(incomparable[1]!)}（${incomparable[2]}）和当前运行版本（${incomparable[3]}）`;
  const moved = /^the app now carries (.+), not (.+); check for updates again$/.exec(reason);
  if (moved) return `应用内置版本已变为 ${moved[1]}（而非 ${moved[2]}），请重新检查更新`;
  const download = /^couldn't download (\S+): (.+)$/s.exec(reason);
  if (download) return `无法下载 ${download[1]}：${download[2]}`;
  const newerFeed = /^the newest release is now (.+), not (.+); check for updates again$/.exec(reason);
  if (newerFeed) return `最新版本已变为 ${newerFeed[1]}（而非 ${newerFeed[2]}），请重新检查更新`;
  const noPackage = /^release (.+) has no package for (.+)$/.exec(reason);
  if (noPackage) return `版本 ${noPackage[1]} 没有适用于 ${noPackage[2]} 的服务端安装包`;
  const missing = /^(.+) does not exist$/.exec(reason);
  if (missing) return `找不到 ${missing[1]}`;
  const notInPlace = /^the server runs (.+), not the copy in place \((.+)\); restart the server \(it starts .+\), then update$/.exec(reason);
  if (notInPlace) return `当前运行的服务（${notInPlace[1]}）不是已安装的版本（${notInPlace[2]}），请先重启服务（将启动 ${notInPlace[2]}）再更新`;
  const notContained = /^the server runs (.+), which (.+) \((.+)\) does not contain; the checkout is at (.+)$/.exec(reason);
  if (notContained) return `当前运行的提交 ${notContained[1]} 不在 ${notContained[2]}（${notContained[3]}）中，代码目录位于 ${notContained[4]}`;
  const unknownCommit = /^unknown commit: (.+)$/.exec(reason);
  if (unknownCommit) return `未知提交：${unknownCommit[1]}`;
  return reason;
}

export function createUpdateService(options: UpdateServiceOptions): UpdateService {
  const { paths, home } = options;
  const now = options.now ?? Date.now;
  const serverDir = `${home.root}/server`;
  const { release } = options;
  /** The app on this Mac whose copy of the server is the target, for a server the app installed. */
  const app = () => (release.mode === "app" ? appHelperFor(serverDir) : undefined);
  const plan =
    options.plan ??
    ((running: string) => {
      const from = app();
      const { remote, branch } = loadSettings(home).update;
      const ports = systemPorts({ home, runId: newRunId(), ...(from ? { appSource: from } : {}) });
      return ports.source.plan({ ...(remote ? { remote } : {}), ...(branch ? { branch } : {}) }, running);
    });
  const launch = options.launch ?? launchUpdater;
  const serviceUnavailable =
    options.serviceUnavailable ??
    (() => {
      const info = readServiceInfo(serverDir);
      return !info || info.manager === "none" ? "the server does not run under a service manager, so nothing would start it again" : undefined;
    });
  const attention = options.attention ?? new AttentionStore(new MemoryAttentionBackend(), { now, scheduleTimer: false });
  const commitsByRequest = new Map<string, readonly UpdateCommit[]>();
  const offAttentionResolved = attention.addResolvedListener((row) => {
    if (row.kind === "update") commitsByRequest.delete(row.id);
  });
  let check: UpdateCheck | undefined;
  let unavailable: string | undefined;
  let checking: Promise<void> | undefined;

  const latest = () => listReports(paths).sort((a, b) => b.startedAt - a.startedAt)[0];
  const view = (report: UpdateReport | undefined): UpdateRunView | undefined =>
    report && {
      id: report.id,
      status: report.status,
      ...(report.step ? { step: report.step } : {}),
      ...(report.from ? { from: report.from } : {}),
      ...(report.to ? { to: report.to } : {}),
      ...(report.error ? { error: report.error } : {}),
      ...(report.status === "running" && report.waiting?.length ? { waiting: report.waiting } : {}),
      ...(report.status === "running" && report.deadline ? { deadline: report.deadline } : {}),
      startedAt: report.startedAt,
      ...(report.finishedAt ? { finishedAt: report.finishedAt } : {}),
      requester: report.requester.kind,
    };
  const state = (language?: ClientLanguage): ServerUpdateState => {
    markInterrupted(paths, now());
    const run = view(latest());
    return {
      commit: release.id,
      version: release.version,
      mode: release.mode,
      ...(check ? { check } : {}),
      ...(unavailable ? { unavailable: localizeUpdateReason(unavailable, language) } : {}),
      ...(run ? { run } : {}),
    };
  };

  const refresh = () => {
    checking ??= (async () => {
      try {
        const result = await plan(release.id);
        if (result.ok) {
          const { from, to, toVersion, source, serverCommits } = result.plan;
          const commits = serverCommits ?? result.plan.commits;
          // A restart for the same server would hold up what runs for nothing.
          const current = upToDate(result.plan) || serverCommits?.length === 0;
          check = {
            from,
            to,
            ...(toVersion ? { toVersion } : {}),
            source,
            behind: current ? 0 : Math.max(commits.length, 1),
            commits: commits.slice(0, MAX_COMMITS),
            checkedAt: now(),
          };
          unavailable = current ? undefined : serviceUnavailable();
        } else {
          check = undefined;
          unavailable = result.reason;
        }
      } catch (error) {
        check = undefined;
        unavailable = error instanceof Error ? error.message : String(error);
      } finally {
        checking = undefined;
      }
    })();
    return checking;
  };

  // A run still waiting gives way to a newer one (src/update/cli.ts); one that holds the server or is switching it ends first.
  const refuseWhileSwitching = () => {
    if (!updateRunning(paths)) return;
    const active = activeRun(paths);
    if (!active || !BEFORE_HOLD.has(active.step ?? "preflight")) {
      throw clientError("An update is restarting Gooko right now. Try again in a few minutes.", "Gooko 正在更新并重启，请过几分钟再试");
    }
  };

  const undelivered = () => listReports(paths).filter((report) => !report.noticed && report.status !== "running" && report.status !== "up_to_date");
  const deliverNotices = () => {
    for (const report of undelivered()) {
      if (report.requester.kind === "agent" && report.requester.conversation) {
        options.note(report.requester.conversation, "Gooko update", outcomeNotice(report));
      }
      saveReport(paths, { ...report, noticed: true });
    }
  };
  // A run that ends without a restart (failed before the switch) has no next start to report it.
  const watch = setInterval(() => {
    // The lock last: asking for it runs a command on Linux, and there is almost never anything to tell.
    if (undelivered().length > 0 && !updateRunning(paths)) deliverNotices();
  }, options.watchMs ?? 5000);
  watch.unref();

  return {
    state,
    async check(language?: ClientLanguage) {
      await refresh();
      return state(language);
    },
    async request(conversation) {
      await refresh();
      if (!check) {
        throw clientError(
          `Cannot update: ${unavailable ?? "the check failed"}`,
          `无法更新：${unavailable ? localizeUpdateReason(unavailable, "zh-CN") : "检查更新失败"}`,
        );
      }
      if (check.behind === 0) return { upToDate: true, commit: check.from };
      if (unavailable) throw clientError(`Cannot update: ${unavailable}`, `无法更新：${localizeUpdateReason(unavailable, "zh-CN")}`);
      refuseWhileSwitching();
      const { from, to, source, behind, commits } = check;
      const sliced = commits.slice(0, 10);
      const requestId = randomUUID();
      const request: UpdateRequestView = { request: requestId, from, to, source, behind, commits: sliced };
      const subject = sliced[0]?.subject?.trim().slice(0, 120) || undefined;
      const card: PendingUpdateCard = { request: requestId, from, to, source, behind, ...(subject ? { subject } : {}) };
      commitsByRequest.set(requestId, sliced);
      attention.open({
        id: requestId,
        conversationId: conversation,
        kind: "update",
        expiresAt: now() + REQUEST_TTL_MS,
        payload: card,
      });
      return request;
    },
    pending(request) {
      const row = attention.findOpenUpdate(request);
      if (!row) return undefined;
      const card = row.payload as PendingUpdateCard;
      return {
        request: card.request,
        from: card.from,
        to: card.to,
        source: card.source ?? "",
        behind: card.behind,
        commits: commitsByRequest.get(request) ?? [],
      };
    },
    start(input) {
      refuseWhileSwitching();
      if (input.by !== undefined && nextClockTime(input.by) === undefined) {
        throw clientError("Enter a 24-hour time, such as 03:00", "请输入 24 小时制时间，例如 03:00");
      }
      const blocked = serviceUnavailable();
      if (blocked) throw clientError(`Cannot update: ${blocked}`, `无法更新：${localizeUpdateReason(blocked, "zh-CN")}`);
      let to: string;
      let requester: string;
      let resolvedRequestId: string | undefined;
      if (input.request !== undefined) {
        const row = attention.findOpenUpdate(input.request);
        if (!row) {
          attention.expireDue();
          throw clientError("This update request has expired. Ask again to start a new one.", "这次更新请求已过期，请重新发起");
        }
        if (attention.claimedBy(input.request)) {
          throw clientError("Another device is already submitting a response to this card.", "另一台设备正在提交这张卡片的回复");
        }
        const card = row.payload as PendingUpdateCard;
        resolvedRequestId = row.id;
        to = card.to;
        requester = `agent:${row.conversationId}`;
      } else {
        // Only the commit the owner was shown: a newer push needs a new look.
        if (!check || !input.to || input.to !== check.to || check.behind === 0) {
          throw clientError("Please check for updates again first", "请先重新检查更新");
        }
        to = check.to;
        requester = "app";
      }
      const run = newRunId(new Date(now()));
      // The app's copy updates from the app on this Mac, run from that copy; both only to the release shown.
      const from = app();
      const target = from ? ["--app", from, "--ref", to] : ["--ref", to];
      launch(
        ["--id", run, ...target, "--requester", requester, ...(input.force ? ["--force"] : []), ...(input.by ? ["--by", input.by] : [])],
        from ? appRunner(from) : undefined,
      );
      if (resolvedRequestId) {
        attention.resolve(resolvedRequestId, "answered", "update");
      } else {
        attention.retireAllUpdates("settings");
      }
      return { run };
    },
    deliverNotices,
    dispose: () => {
      clearInterval(watch);
      offAttentionResolved();
      commitsByRequest.clear();
    },
  };
}

let active: UpdateService | undefined;

/** The running server's update service, for the agent dialog (`request_update`). */
export const updateService = (): UpdateService | undefined => active;
export const setUpdateService = (service: UpdateService | undefined): void => {
  active = service;
};
