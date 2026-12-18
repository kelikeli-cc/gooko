// Isolated start.sh runner controller and drawer: keeps 2s/5s status polling out of Changes/Branch tabs.

import * as stylex from "@stylexjs/stylex";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCrossMedium, IconPlay, IconSquareArrowTopRight, IconStop } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { type ConversationInfo, type GookoClient, type SessionRunnerState, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { sessionStyles } from "./session.styles.ts";
import { rewriteRunnerUrl } from "./sessionPrompts.ts";
import { TerminalLog } from "./TerminalLog.tsx";

export interface SessionRunnerDrawerProps {
  client: GookoClient;
  conversationId: string;
  setup: ConversationInfo["setup"];
  initialRunner?: SessionRunnerState;
  hasStartScript: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRunningChange: (running: boolean) => void;
}

export const SessionRunnerDrawer = memo(function SessionRunnerDrawer({
  client,
  conversationId,
  setup,
  initialRunner,
  hasStartScript,
  open,
  onOpenChange,
  onRunningChange,
}: SessionRunnerDrawerProps) {
  const t = useT();
  const isLocal = useClient(client, () => client.isLocal);
  const serverHost = useClient(client, () => client.serverHost);
  const [runner, setRunner] = useState<SessionRunnerState | undefined>(initialRunner);
  const [runnerBusy, setRunnerBusy] = useState(false);
  const runnerBusyRef = useRef(false);
  const runnerSeqRef = useRef(0);
  const runnerActedRef = useRef(false);
  const activeIdRef = useRef(conversationId);
  useLayoutEffect(() => {
    activeIdRef.current = conversationId;
  }, [conversationId]);

  // Seed runner state from session_info initially, without letting a stale poll overwrite explicit start/stop.
  useEffect(() => {
    if (!initialRunner && !hasStartScript) return;
    if (!runnerActedRef.current && !runnerBusyRef.current) {
      setRunner(initialRunner);
    }
  }, [initialRunner, hasStartScript]);

  const runnerRunning = runner?.status === "running";
  useEffect(() => {
    onRunningChange(runnerRunning);
  }, [runnerRunning, onRunningChange]);

  // Sequential poll while start.sh is running (2s when drawer open, 5s when collapsed); pauses while hidden or busy.
  useEffect(() => {
    if (runner?.status !== "running") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const delay = open ? 2000 : 5000;
    const schedule = () => {
      if (cancelled || document.visibilityState === "hidden") return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, delay);
    };
    const poll = () => {
      if (cancelled || document.visibilityState === "hidden") return;
      if (runnerBusyRef.current) {
        schedule();
        return;
      }
      const seq = ++runnerSeqRef.current;
      void client
        .request<{ runner: SessionRunnerState }>("session_run_script", { conversation: conversationId, action: "status" })
        .then((res) => {
          if (!cancelled && activeIdRef.current === conversationId && !runnerBusyRef.current && seq === runnerSeqRef.current) {
            setRunner((prev) => {
              const next = res.runner;
              if (
                prev &&
                prev.status === next.status &&
                prev.exitCode === next.exitCode &&
                prev.log === next.log &&
                prev.urls.length === next.urls.length &&
                prev.urls.every((u, i) => u === next.urls[i])
              ) {
                return prev;
              }
              return next;
            });
          }
        })
        .catch(() => undefined)
        .finally(schedule);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
      } else {
        poll();
      }
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [client, conversationId, open, runner?.status]);

  // Fetch latest runner status immediately when opening the runner drawer.
  useEffect(() => {
    if (!open || !hasStartScript || setup !== "ready" || runnerBusyRef.current) return;
    const seq = ++runnerSeqRef.current;
    void client
      .request<{ runner: SessionRunnerState }>("session_run_script", { conversation: conversationId, action: "status" })
      .then((res) => {
        if (activeIdRef.current === conversationId && !runnerBusyRef.current && seq === runnerSeqRef.current) {
          setRunner(res.runner);
        }
      })
      .catch(() => undefined);
  }, [client, conversationId, setup, open, hasStartScript]);

  const runScriptAction = async (action: "start" | "stop") => {
    if (runnerBusyRef.current) return;
    const targetId = conversationId;
    runnerBusyRef.current = true;
    runnerActedRef.current = true;
    setRunnerBusy(true);
    runnerSeqRef.current += 1;
    try {
      const res = await client.request<{ runner: SessionRunnerState }>("session_run_script", { conversation: targetId, action });
      if (activeIdRef.current !== targetId) return;
      runnerSeqRef.current += 1;
      setRunner(res.runner);
      if (action === "start") onOpenChange(true);
    } catch (reason) {
      if (activeIdRef.current === targetId) {
        toast.error(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      runnerBusyRef.current = false;
      setRunnerBusy(false);
    }
  };

  if (!hasStartScript || !open) return null;

  return (
    <div {...stylex.props(sessionStyles.runnerDrawer)}>
      <div {...stylex.props(sessionStyles.runnerDrawerHead)}>
        <span {...stylex.props(sessionStyles.runnerDrawerTitle)}>{t("session.startScriptTitle")}</span>
        {runner && (
          <StatusText tone={runnerRunning ? "ok" : runner.status === "exited" && runner.exitCode !== 0 ? "danger" : "muted"} dot={runnerRunning}>
            {runnerRunning
              ? t("session.runnerRunning")
              : runner.status === "stopped"
                ? t("session.runnerStopped")
                : runner.status === "exited"
                  ? t("session.runnerExited", { code: runner.exitCode ?? 0 })
                  : t("session.runnerIdle")}
          </StatusText>
        )}
        <div {...stylex.props(sessionStyles.runnerDrawerBtns)}>
          {runnerRunning ? (
            <Button size="sm" variant="secondary" loading={runnerBusy} icon={<Icon icon={IconStop} size={12} />} onClick={() => void runScriptAction("stop")}>
              {t("nav.stop")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              loading={runnerBusy}
              disabled={setup !== "ready"}
              icon={<Icon icon={IconPlay} size={12} />}
              onClick={() => void runScriptAction("start")}
            >
              {t("session.runnerStart")}
            </Button>
          )}
          <Tooltip content={t("common.close")} side="bottom">
            <IconButton icon={IconCrossMedium} size="sm" label={t("common.close")} title="" onClick={() => onOpenChange(false)} />
          </Tooltip>
        </div>
      </div>
      {(runner?.urls.length ?? 0) > 0 && (
        <div {...stylex.props(sessionStyles.runnerControls)}>
          {runner!.urls.map((rawUrl) => {
            const href = rewriteRunnerUrl(rawUrl, isLocal, serverHost);
            return (
              <a key={rawUrl} {...stylex.props(sessionStyles.runnerUrl)} href={href} target="_blank" rel="noreferrer" title={href}>
                <span {...stylex.props(sharedStyles.mono, sessionStyles.runnerUrlText)}>{href.replace(/^https?:\/\//, "")}</span>
                <Icon icon={IconSquareArrowTopRight} size={11} className={stylex.props(sessionStyles.runnerUrlIcon).className} />
              </a>
            );
          })}
        </div>
      )}
      {runner?.log && <TerminalLog filename="start.sh" code={runner.log} maxHeight="min(240px, 32vh)" />}
    </div>
  );
});
