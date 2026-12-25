// The server's row in the Updates card of Settings → Updates & about: the release the paired server runs (a commit, or the
// version+build for a server from the app or its own package), how far it is behind (its tracked branch, or the app on its
// Mac), and an Update button that starts the server's own updater after a confirmation.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { AlertDialog } from "@/components/ui/Dialog";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { toast } from "@/components/ui/Toaster";
import { IconArrowRotateClockwise } from "@/icons/central";
import type { GookoClient } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { type t as translate, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { errorText, settingsKeys } from "./queries.ts";
import { settingsStyles } from "./settings.styles.ts";
import { serverUpdateCardVisible, versionLabel, versionTooltip } from "./settingsRules.ts";

interface ServerUpdateRun {
  readonly id: string;
  readonly status: "running" | "up_to_date" | "succeeded" | "failed" | "rolled_back" | "rollback_failed" | "interrupted" | "superseded";
  readonly step?: string;
  readonly from?: string;
  readonly to?: string;
  readonly error?: string;
  readonly waiting?: readonly string[];
  /** Until when it waits for idle before restarting anyway (epoch ms). */
  readonly deadline?: number;
}

export interface ServerUpdateState {
  readonly commit?: string;
  /** Its version, also for a commit; missing from servers before it. */
  readonly version?: string;
  /** How the server was installed; missing from servers before it: a checkout. */
  readonly mode?: "app" | "standalone" | "source";
  readonly check?: { readonly from: string; readonly to: string; readonly toVersion?: string; readonly source: string; readonly behind: number };
  readonly unavailable?: string;
  readonly run?: ServerUpdateRun;
}

/** A release by its version (its build too, beside another build of it), a commit shortened. */
const short = (release: string | undefined, beside?: string) => versionLabel(release, beside) ?? release?.slice(0, 9) ?? "";
/** Waits for idle until this time of the server's day at the latest, then restarts anyway (`update --by`). */
const DEFAULT_BY = "03:00";
/** Before the hold nothing has changed yet: a newer update can take the waiting one's place. */
const BEFORE_HOLD = new Set(["preflight", "worktree", "install", "check", "verify", "copy", "smoke", "wait_idle"]);

const STEP_KEYS = {
  preflight: "serverUpdate.step.preflight",
  worktree: "serverUpdate.step.worktree",
  install: "serverUpdate.step.install",
  check: "serverUpdate.step.check",
  verify: "serverUpdate.step.verify",
  copy: "serverUpdate.step.copy",
  smoke: "serverUpdate.step.smoke",
  wait_idle: "serverUpdate.step.waitIdle",
  backup: "serverUpdate.step.backup",
  switch: "serverUpdate.step.switch",
  restart: "serverUpdate.step.restart",
  health: "serverUpdate.step.health",
  rollback: "serverUpdate.step.rollback",
  rollback_health: "serverUpdate.step.rollbackHealth",
} as const;

/**
 * The line under the title: a run in progress, how the last one ended, or how far behind the server is. `version` is
 * the one it runs, for beside the title, when the line does not name it.
 */
export function serverUpdateSubtitle(
  state: ServerUpdateState,
  t: typeof translate,
  clock: (at: number) => string,
  /** The server's computer, when it is not this one. */
  elsewhere?: string,
): { readonly text: string; readonly version?: string | undefined; readonly error?: boolean } {
  const { run, check } = state;
  const version = versionLabel(state.commit) ?? versionLabel(state.version);
  // The branch has moved on, but nothing the server runs has changed.
  const passedBy = check?.behind === 0 && check.from !== check.to;
  if (run?.status === "running") {
    if (run.step === "wait_idle" && run.waiting?.length) {
      const items = run.waiting.join(t("common.listJoin"));
      return {
        text: run.deadline ? t("serverUpdate.waitingForBy", { items, time: clock(run.deadline) }) : t("serverUpdate.waitingFor", { items }),
        version,
      };
    }
    const key = STEP_KEYS[run.step as keyof typeof STEP_KEYS] ?? "serverUpdate.step.preflight";
    return { text: t("serverUpdate.updating", { step: t(key) }), version };
  }
  // The outcome of the last run stays until the server is on another commit than that run left it on.
  const settled = run?.status === "succeeded" ? run.to : run?.from;
  if (run && settled && settled === state.commit) {
    if (run.status === "succeeded" && (!check || check.behind === 0) && !passedBy)
      return { text: t("serverUpdate.succeeded", { commit: version ?? short(run.to) }) };
    if (run.status === "rolled_back") return { text: t("serverUpdate.rolledBack", { commit: short(run.from), error: run.error ?? "" }), error: true };
    if (run.status === "failed") return { text: t("serverUpdate.failed", { error: run.error ?? "" }), version, error: true };
  }
  if (run?.status === "superseded") return { text: t("serverUpdate.superseded"), version };
  if (run?.status === "rollback_failed" || run?.status === "interrupted")
    return { text: t("serverUpdate.needsHost", { error: run.error ?? "" }), version, error: true };
  if (state.unavailable) return { text: t("serverUpdate.unavailable", { reason: state.unavailable }), version, error: true };
  if (!check) return { text: t("serverUpdate.checking"), version };
  if (check.behind === 0) return { text: t(passedBy ? "serverUpdate.noChange" : "serverUpdate.upToDate"), version };
  const versions = { from: short(check.from, check.to), to: short(check.to, check.from) };
  // The app's copy: the newer one is in the app on the server's Mac.
  if (state.mode === "app")
    return { text: elsewhere ? t("serverUpdate.behindAppRemote", { ...versions, host: elsewhere }) : t("serverUpdate.behindApp", versions) };
  if (state.mode === "standalone") return { text: t("update.versionArrow", versions) };
  const next = versionLabel(check.toVersion);
  if (version && next && next !== version) return { text: t("serverUpdate.behindVersions", { from: version, to: next, count: check.behind }) };
  return { text: t("serverUpdate.behind", { count: check.behind }), version };
}

/** The server's update for the row, and whether there is a row at all: the card has none of its own to show without it. */
export function useServerUpdate(client: GookoClient, enabled: boolean) {
  const queryClient = useQueryClient();
  const { isLocal } = useHostPlace(client);
  const [starting, setStarting] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const request = useCallback(
    (op: "state" | "check") => client.request<ServerUpdateState>("server_update", { op }, undefined, op === "check" ? 60_000 : 10_000),
    [client],
  );
  const setState = useCallback(
    (next: ServerUpdateState) => {
      queryClient.setQueryData(settingsKeys.serverUpdate, next);
      void queryClient.cancelQueries({ queryKey: settingsKeys.serverUpdate });
    },
    [queryClient],
  );

  // During a run the server restarts: requests fail for a moment, then answer from the new process.
  const stateQuery = useQuery({
    queryKey: settingsKeys.serverUpdate,
    queryFn: () => request("state"),
    enabled,
    refetchInterval: (query) => (query.state.data?.run?.status === "running" || starting ? 2000 : false),
  });
  const state = stateQuery.data;
  const running = state?.run?.status === "running" || starting;

  // Checking asks the server to look upstream (slow); the page does it once on opening, quietly, and on the button.
  const checkMutation = useMutation({ mutationFn: (_how: { manual: boolean }) => request("check"), onSuccess: setState });
  const checking = checkMutation.isPending && checkMutation.variables.manual;
  const check = () => checkMutation.mutate({ manual: true }, { onError: (error) => toast.error(errorText(error)) });
  const checkedRef = useRef(false);
  const answered = stateQuery.isFetchedAfterMount && stateQuery.isSuccess;
  const { mutate: runCheck } = checkMutation;
  useEffect(() => {
    if (!answered || checkedRef.current) return;
    checkedRef.current = true;
    runCheck({ manual: false });
  }, [answered, runCheck]);

  const start = async (byDeadline: boolean) => {
    const to = state?.check?.to;
    if (!to) return;
    setStarting(true);
    try {
      setState(await client.request<ServerUpdateState>("server_update", { op: "start", to, ...(byDeadline ? { by: DEFAULT_BY } : {}) }));
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      // The report appears a moment after the updater starts; keep polling until then.
      setTimeout(() => mounted.current && setStarting(false), 6000);
    }
  };

  // The app keeps a server it installed here in step: the row is for when it is not (or could not). Until the server
  // answers, a skeleton stands in, but not for this Mac's, which may well need no row, nor for one too old to answer.
  const shown = enabled && (state ? running || serverUpdateCardVisible(state, isLocal) : !isLocal && !stateQuery.isError);
  return { state, shown, running, starting, checking, check, start };
}

export function ServerUpdateRow({
  client,
  update,
  divided,
}: {
  client: GookoClient;
  update: ReturnType<typeof useServerUpdate>;
  /** The app's row stands before it. */
  divided: boolean;
}) {
  const t = useT();
  const clock = useClock();
  const { isLocal, host } = useHostPlace(client);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [byDeadline, setByDeadline] = useState(true);
  const { state, running, starting, checking, check, start } = update;
  const title = isLocal ? t("update.server") : t("update.serverOn", { host });

  if (!state)
    return (
      <Loading label={t("chat.loading")} xstyle={divided && settingsStyles.rowDivider}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <Skeleton width={136} height={12} line />
            <Skeleton width={176} height={10} line />
          </span>
          <Skeleton width={72} height={24} radius={6} />
        </div>
      </Loading>
    );
  const subtitle = serverUpdateSubtitle(state, t, clock.time, isLocal ? undefined : host);
  const behind = state.check?.behind ?? 0;
  // A run still waiting for idle on an older commit gives way to this one (the server keeps its deadline).
  const replacing = state.run?.status === "running" && BEFORE_HOLD.has(state.run.step ?? "") && Boolean(state.check && state.check.to !== state.run.to);
  const busy = running && !replacing;
  // Two versions are named by them; two commits of one version by the commits.
  const [current, target] = [versionLabel(state.version), versionLabel(state.check?.toVersion)];
  const byVersion = Boolean(current && target && current !== target);
  const canUpdate = behind > 0 && !state.unavailable && (!running || (replacing && !starting));

  return (
    <>
      <div {...stylex.props(settingsStyles.row, divided && settingsStyles.rowDivider)}>
        <span {...stylex.props(settingsStyles.label)}>
          {/* A commit says nothing to a person: it is only in the tooltip. */}
          <b {...stylex.props(settingsStyles.labelTitle)} title={versionTooltip(state.commit)}>
            {title}
            {subtitle.version && <span {...stylex.props(settingsStyles.labelVersion)}>{subtitle.version}</span>}
          </b>
          <small {...stylex.props(settingsStyles.labelDesc, subtitle.error && settingsStyles.errorText)}>{subtitle.text}</small>
        </span>
        <div {...stylex.props(styles.actions)}>
          <Button size="sm" variant="secondary" loading={checking} disabled={busy} onClick={check}>
            {t("update.checkNow")}
          </Button>
          {(canUpdate || running) && (
            <Button size="sm" variant="primary" loading={busy} icon={<Icon icon={IconArrowRotateClockwise} />} onClick={() => setConfirmOpen(true)}>
              {t("serverUpdate.update")}
            </Button>
          )}
        </div>
      </div>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("serverUpdate.confirmTitle", { commit: (byVersion && target) || short(state.check?.to, state.commit) })}
        description={
          <>
            {state.mode === "app" || state.mode === "standalone"
              ? t("serverUpdate.confirmBodyApp", { current: short(state.commit, state.check?.to) })
              : t("serverUpdate.confirmBody", { count: behind, current: (byVersion && current) || short(state.commit) })}
            {replacing && (
              <>
                <br />
                {t("serverUpdate.confirmReplace", { commit: short(state.run?.to, state.check?.to) })}
              </>
            )}
          </>
        }
        cancelLabel={t("common.cancel")}
        confirmLabel={t("serverUpdate.update")}
        onConfirm={() => void start(byDeadline)}
      >
        <Checkbox
          checked={byDeadline}
          onCheckedChange={(next) => setByDeadline(next)}
          label={t("serverUpdate.byDeadline", { time: clock.value(DEFAULT_BY) })}
          description={t("serverUpdate.byDeadlineHint")}
        />
      </AlertDialog>
    </>
  );
}

const styles = stylex.create({
  actions: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexShrink: 0,
  },
});
