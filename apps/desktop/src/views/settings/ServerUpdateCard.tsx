// Server version & self-update row inside Settings → Updates & about: the release the paired server runs (a commit, or the
// version+build for a server from the app or its own package), how far it is behind (its tracked branch, or the app on its
// Mac), and an Update button that starts the server's own updater after a confirmation.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { AlertDialog } from "@/components/ui/Dialog";
import { toast } from "@/components/ui/Toaster";
import { IconArrowRotateClockwise } from "@/icons/central";
import { typography } from "@/theme/tokens.stylex";
import type { GookoClient } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { type t as translate, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { errorText, settingsKeys } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { serverUpdateCardVisible, serverVersionHeadline } from "./settingsRules.ts";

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
  /** How the server was installed; missing from servers before it: a checkout. */
  readonly mode?: "app" | "standalone" | "source";
  readonly check?: { readonly from: string; readonly to: string; readonly source: string; readonly behind: number };
  readonly unavailable?: string;
  readonly run?: ServerUpdateRun;
}

/** A commit shortened; an app release (`0.2.0+120`) whole. */
const short = (release: string | undefined) => (release && /^[0-9a-f]{40}$/.test(release) ? release.slice(0, 9) : (release ?? ""));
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

/** The one line under the version: a run in progress, how the last one ended, or how far behind the server is. */
export function serverUpdateSubtitle(
  state: ServerUpdateState,
  t: typeof translate,
  clock: (at: number) => string,
  /** The server's computer, when it is not this one. */
  elsewhere?: string,
): { readonly text: string; readonly error?: boolean } {
  const { run, check } = state;
  if (run?.status === "running") {
    if (run.step === "wait_idle" && run.waiting?.length) {
      const items = run.waiting.join(t("common.listJoin"));
      return { text: run.deadline ? t("serverUpdate.waitingForBy", { items, time: clock(run.deadline) }) : t("serverUpdate.waitingFor", { items }) };
    }
    const key = STEP_KEYS[run.step as keyof typeof STEP_KEYS] ?? "serverUpdate.step.preflight";
    return { text: t("serverUpdate.updating", { step: t(key) }) };
  }
  // The outcome of the last run stays until the server is on another commit than that run left it on.
  const settled = run?.status === "succeeded" ? run.to : run?.from;
  if (run && settled && settled === state.commit) {
    if (run.status === "succeeded" && (!check || check.behind === 0)) return { text: t("serverUpdate.succeeded", { commit: short(run.to) }) };
    if (run.status === "rolled_back") return { text: t("serverUpdate.rolledBack", { commit: short(run.from), error: run.error ?? "" }), error: true };
    if (run.status === "failed") return { text: t("serverUpdate.failed", { error: run.error ?? "" }), error: true };
  }
  if (run?.status === "superseded") return { text: t("serverUpdate.superseded") };
  if (run?.status === "rollback_failed" || run?.status === "interrupted") return { text: t("serverUpdate.needsHost", { error: run.error ?? "" }), error: true };
  if (state.unavailable) return { text: t("serverUpdate.unavailable", { reason: state.unavailable }), error: true };
  if (!check) return { text: t("serverUpdate.checking") };
  if (check.behind === 0) return { text: t("serverUpdate.upToDate") };
  // The app's copy: the newer one is in the app on the server's Mac.
  if (state.mode === "app") {
    const release = short(check.to);
    return { text: elsewhere ? t("serverUpdate.behindAppRemote", { release, host: elsewhere }) : t("serverUpdate.behindApp", { release }) };
  }
  if (state.mode === "standalone") return { text: t("serverUpdate.behindRelease", { release: short(check.to) }) };
  return { text: t("serverUpdate.behind", { count: check.behind }) };
}

export function ServerUpdateCard({ client }: { client: GookoClient }) {
  const t = useT();
  const clock = useClock();
  const queryClient = useQueryClient();
  const { isLocal, host } = useHostPlace(client);
  const title = isLocal ? t("serverUpdate.sectionTitle") : t("about.serverUpdateOn", { host });
  const [starting, setStarting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [byDeadline, setByDeadline] = useState(true);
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
    refetchInterval: (query) => (query.state.data?.run?.status === "running" || starting ? 2000 : false),
  });
  const state = stateQuery.data;
  const running = state?.run?.status === "running" || starting;
  // A server too old to answer leaves the card out; until it answers, the card's shape stands in.
  const unanswered = stateQuery.isError && !state;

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

  const start = async () => {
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

  if (!state && unanswered) return null;
  // This Mac's server, installed by the app, may well need no card: wait for its answer rather than flash a skeleton.
  if (!state && isLocal) return null;
  if (!state)
    return (
      <>
        <SettingsSectionHeader title={title} />
        <CardSkeleton rows={1} variant="toggle" label={t("chat.loading")} />
      </>
    );
  // The app keeps a server it installed here in step: the card is for when it is not (or could not).
  if (!running && !serverUpdateCardVisible(state, isLocal)) return null;
  const subtitle = serverUpdateSubtitle(state, t, clock.time, isLocal ? undefined : host);
  const version = serverVersionHeadline(state.commit);
  const behind = state.check?.behind ?? 0;
  // A run still waiting for idle on an older commit gives way to this one (the server keeps its deadline).
  const replacing = state.run?.status === "running" && BEFORE_HOLD.has(state.run.step ?? "") && Boolean(state.check && state.check.to !== state.run.to);
  const busy = running && !replacing;
  const canUpdate = behind > 0 && !state.unavailable && (!running || (replacing && !starting));

  return (
    <>
      <SettingsSectionHeader title={title} />
      <section {...stylex.props(settingsStyles.card)} aria-label={title}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <span {...stylex.props(styles.titleRow)}>
              {/* A commit says nothing as a headline: it goes in the tooltip; an app release (0.2.0+120) stays beside the name. */}
              <b {...stylex.props(settingsStyles.labelTitle)} title={state.commit}>
                {t("serverUpdate.name")}
                {version && <span {...stylex.props(styles.mono)}>{version}</span>}
              </b>
              {canUpdate && serverVersionHeadline(state.check?.to) && <Badge size="sm">{serverVersionHeadline(state.check?.to)}</Badge>}
            </span>
            <small {...stylex.props(settingsStyles.labelDesc, subtitle.error && settingsStyles.errorText)}>{subtitle.text}</small>
          </span>
          <div {...stylex.props(styles.actions)}>
            <Button size="sm" variant="secondary" loading={checking} disabled={busy} onClick={check}>
              {t("update.checkNow")}
            </Button>
            {(canUpdate || running) && (
              <Button size="sm" variant="primary" loading={busy} icon={<Icon icon={IconArrowRotateClockwise} size={13} />} onClick={() => setConfirmOpen(true)}>
                {t("serverUpdate.update")}
              </Button>
            )}
          </div>
        </div>
      </section>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("serverUpdate.confirmTitle", { commit: short(state.check?.to) })}
        description={
          <>
            {state.mode === "app" || state.mode === "standalone"
              ? t("serverUpdate.confirmBodyApp", { current: short(state.commit) })
              : t("serverUpdate.confirmBody", { count: behind, current: short(state.commit) })}
            {replacing && (
              <>
                <br />
                {t("serverUpdate.confirmReplace", { commit: short(state.run?.to) })}
              </>
            )}
          </>
        }
        cancelLabel={t("common.cancel")}
        confirmLabel={t("serverUpdate.update")}
        onConfirm={() => void start()}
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
  mono: {
    fontFamily: typography.mono,
    fontSize: "12px",
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexShrink: 0,
  },
});
