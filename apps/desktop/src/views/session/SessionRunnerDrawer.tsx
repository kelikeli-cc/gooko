// Isolated start.sh runner controller and drawer: keeps 2s/5s status polling out of Changes/Branch tabs.

import * as stylex from "@stylexjs/stylex";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useEffect } from "react";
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
import { rewriteRunnerUrl } from "./sessionInfo.ts";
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
  const queryClient = useQueryClient();
  const queryKey = ["session-runner", conversationId];
  const ask = async (action: "status" | "start" | "stop") =>
    (await client.request<{ runner: SessionRunnerState }>("session_run_script", { conversation: conversationId, action })).runner;

  const script = useMutation({
    mutationFn: (action: "start" | "stop") => ask(action),
    // A status asked for before this must not land after its answer.
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onSuccess: (next, action) => {
      queryClient.setQueryData(queryKey, next);
      if (action === "start") onOpenChange(true);
    },
    onError: (reason) => toast.error(reason.message),
  });

  // Asked when the drawer opens and while start.sh runs (every 2 s open, 5 s closed; not while the window is hidden).
  const { data: runner } = useQuery({
    queryKey,
    queryFn: () => ask("status"),
    enabled: ({ state }) => !script.isPending && (state.data?.status === "running" || (open && hasStartScript && setup === "ready")),
    refetchInterval: ({ state }) => (state.data?.status === "running" ? (open ? 2000 : 5000) : false),
    refetchOnWindowFocus: true,
    gcTime: 5 * 60_000,
  });

  // Until the person starts or stops it here, what session_info says is as good as a status.
  const untouched = script.isIdle;
  useEffect(() => {
    if (initialRunner && untouched) queryClient.setQueryData(["session-runner", conversationId], initialRunner);
  }, [initialRunner, untouched, queryClient, conversationId]);

  const runnerRunning = runner?.status === "running";
  useEffect(() => {
    onRunningChange(runnerRunning);
  }, [runnerRunning, onRunningChange]);

  if (!hasStartScript || !open) return null;

  return (
    <div {...stylex.props(sessionStyles.runnerDrawer)}>
      <div {...stylex.props(sessionStyles.runnerDrawerHead)}>
        <span {...stylex.props(sessionStyles.runnerDrawerTitle)}>{t("session.startScriptTitle")}</span>
        {runner && (
          <StatusText tone={runnerRunning ? "ok" : runner.status === "exited" && runner.exitCode !== 0 ? "warn" : "muted"} dot={runnerRunning}>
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
            <Button size="sm" variant="secondary" loading={script.isPending} icon={<Icon icon={IconStop} size={12} />} onClick={() => script.mutate("stop")}>
              {t("nav.stop")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              loading={script.isPending}
              disabled={setup !== "ready"}
              icon={<Icon icon={IconPlay} size={12} />}
              onClick={() => script.mutate("start")}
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
                <Icon icon={IconSquareArrowTopRight} size={12} className={stylex.props(sessionStyles.runnerUrlIcon).className} />
              </a>
            );
          })}
        </div>
      )}
      {runner?.log && <TerminalLog filename="start.sh" code={runner.log} maxHeight="min(240px, 32vh)" />}
    </div>
  );
});
