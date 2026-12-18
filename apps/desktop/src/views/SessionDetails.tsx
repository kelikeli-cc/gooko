// Two-tab session workspace panel shell (Changes + Branch) with isolated start.sh runner drawer.

import * as stylex from "@stylexjs/stylex";
import { Activity, memo, type Ref, useCallback, useLayoutEffect, useMemo, useRef, useState, ViewTransition } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowRotateClockwise, IconCrossMedium, IconPlay } from "@/icons/central";
import type { ConversationInfo, GookoClient } from "../client.ts";
import { useT } from "../i18n.ts";
import type { ModelChoices } from "../models.ts";
import { SessionBranchTab } from "./session/SessionBranchTab.tsx";
import { SessionChangesTab } from "./session/SessionChangesTab.tsx";
import { SessionRunnerDrawer } from "./session/SessionRunnerDrawer.tsx";
import { sessionStyles } from "./session/session.styles.ts";
import type { SessionDetailsTab, SessionInfoData } from "./session/sessionPrompts.ts";

export type { SessionDetailsTab, SessionInfoData };

export interface SessionDetailsProps {
  client: GookoClient;
  info: ConversationInfo;
  running: boolean;
  actionBusy?: boolean;
  models: ModelChoices;
  data?: SessionInfoData;
  refreshTick: number;
  loading: boolean;
  failed: boolean;
  tab: SessionDetailsTab;
  workspace?: string;
  onSelectWorkspace?: (workspace: string) => void;
  onTabChange: (tab: SessionDetailsTab) => void;
  onRefresh: () => void;
  onSendPrompt: (text: string) => void;
  onOpenMerge: () => void;
  onOpenArchive: () => void;
  onClose?: () => void;
  closeButtonRef?: Ref<HTMLButtonElement>;
}

export const SessionDetails = memo(function SessionDetails({
  client,
  info,
  running,
  actionBusy = false,
  models,
  data,
  refreshTick,
  loading,
  failed,
  tab,
  workspace,
  onSelectWorkspace,
  onTabChange,
  onRefresh,
  onSendPrompt,
  onOpenMerge,
  onOpenArchive,
  onClose,
  closeButtonRef,
}: SessionDetailsProps) {
  const t = useT();
  const git = data?.git;
  const controlsDisabled = running || actionBusy;
  const [runnerOpen, setRunnerOpen] = useState(false);
  const [runnerRunning, setRunnerRunning] = useState(data?.runner?.status === "running");
  const [wsEpoch, setWsEpoch] = useState(0);
  const handleSelectWorkspace = useCallback(
    (next: string) => {
      setWsEpoch((v) => v + 1);
      onSelectWorkspace?.(next);
    },
    [onSelectWorkspace],
  );
  const localCloseRef = useRef<HTMLButtonElement | null>(null);
  const attachCloseRef = useCallback(
    (node: HTMLButtonElement | null) => {
      localCloseRef.current = node;
      if (typeof closeButtonRef === "function") closeButtonRef(node);
      else if (closeButtonRef && "current" in closeButtonRef) closeButtonRef.current = node;
    },
    [closeButtonRef],
  );
  // Move focus into the floating drawer close button even when SessionDetails finishes lazy-loading after open.
  useLayoutEffect(() => {
    if (onClose) localCloseRef.current?.focus({ preventScroll: true });
  }, [onClose]);

  const gitWorkspaces = useMemo(() => (data?.workspaces ?? []).filter((w) => w.git), [data?.workspaces]);
  const activeWsPath = workspace ?? data?.activeWorkspace ?? data?.cwd ?? info.cwd;
  const workspaceOptions = useMemo(
    () =>
      gitWorkspaces.map((w) => ({
        value: w.path,
        label: w.name,
      })),
    [gitWorkspaces],
  );

  const tabOptions = useMemo(
    () => [
      { value: "changes" as const, label: t("session.tabChanges"), count: (git?.dirty ?? 0) > 0 ? git?.dirty : undefined },
      { value: "branch" as const, label: t("session.tabBranch"), count: (git?.commits?.length ?? 0) > 0 ? git?.commits?.length : undefined },
    ],
    [t, git?.dirty, git?.commits?.length],
  );

  return (
    <aside {...stylex.props(sessionStyles.details)} aria-label={t("session.details")}>
      {gitWorkspaces.length > 1 && onSelectWorkspace && (
        <div {...stylex.props(sessionStyles.wsBar)}>
          <SegmentedControl<string>
            variant="tray"
            size="sm"
            aria-label={t("session.workspaces")}
            value={activeWsPath}
            onChange={handleSelectWorkspace}
            options={workspaceOptions}
            xstyle={sessionStyles.wsBarSegmented}
          />
        </div>
      )}
      <div {...stylex.props(sessionStyles.top)}>
        <SegmentedControl<SessionDetailsTab>
          variant="underline"
          kind="tabs"
          size="sm"
          aria-label={t("session.details")}
          value={tab}
          onChange={onTabChange}
          options={tabOptions}
          xstyle={sessionStyles.topTabs}
        />
        <div {...stylex.props(sessionStyles.topActions)}>
          {data?.hasStartScript && (
            <Tooltip content={runnerRunning ? t("session.runnerRunning") : t("session.startScriptTitle")} side="bottom">
              <IconButton
                icon={runnerRunning ? <span {...stylex.props(sessionStyles.runnerToggleDot)} aria-hidden="true" /> : IconPlay}
                size="sm"
                label={t("session.startScriptTitle")}
                title=""
                aria-expanded={runnerOpen}
                xstyle={[sessionStyles.runnerToggle, runnerOpen && sessionStyles.runnerToggleExpanded, runnerRunning && sessionStyles.runnerToggleRunning]}
                data-running={runnerRunning || undefined}
                onClick={() => setRunnerOpen((v) => !v)}
              />
            </Tooltip>
          )}
          <Tooltip content={t("session.refresh")} side="left">
            <IconButton
              icon={loading ? <Spinner size={12} /> : IconArrowRotateClockwise}
              size="sm"
              label={t("session.refresh")}
              title=""
              onClick={onRefresh}
              disabled={loading}
            />
          </Tooltip>
          {onClose && (
            <Tooltip content={t("common.close")} shortcut="Esc" side="left">
              <IconButton ref={attachCloseRef} icon={IconCrossMedium} size="sm" label={t("common.close")} title="" onClick={onClose} />
            </Tooltip>
          )}
        </div>
      </div>

      <SessionRunnerDrawer
        client={client}
        conversationId={info.id}
        setup={info.setup}
        initialRunner={data?.runner}
        hasStartScript={Boolean(data?.hasStartScript)}
        open={runnerOpen}
        onOpenChange={setRunnerOpen}
        onRunningChange={setRunnerRunning}
      />

      <Activity mode={tab === "changes" ? "visible" : "hidden"}>
        <ViewTransition default="none" enter={{ "tab-switch": "vt-fade", default: "none" }} exit={{ "tab-switch": "vt-fade", default: "none" }}>
          <ScrollArea fade fill xstyle={sessionStyles.scrollArea}>
            <div {...stylex.props(sessionStyles.scrollInner)}>
              <SessionChangesTab
                key={`${info.id}:${wsEpoch}`}
                client={client}
                conversationId={info.id}
                workspace={activeWsPath}
                setup={info.setup}
                base={data?.base}
                dirty={git?.dirty}
                ahead={git?.ahead}
                refreshTick={refreshTick}
                loading={loading}
              />
            </div>
          </ScrollArea>
        </ViewTransition>
      </Activity>
      <Activity mode={tab === "branch" ? "visible" : "hidden"}>
        <ViewTransition default="none" enter={{ "tab-switch": "vt-fade", default: "none" }} exit={{ "tab-switch": "vt-fade", default: "none" }}>
          <ScrollArea fade fill xstyle={sessionStyles.scrollArea}>
            <div {...stylex.props(sessionStyles.scrollInner)}>
              <SessionBranchTab
                client={client}
                info={info}
                workspace={activeWsPath}
                controlsDisabled={controlsDisabled}
                models={models}
                data={data}
                loading={loading}
                failed={failed}
                onSelectWorkspace={onSelectWorkspace ? handleSelectWorkspace : undefined}
                onRefresh={onRefresh}
                onSendPrompt={onSendPrompt}
                onOpenMerge={onOpenMerge}
                onOpenArchive={onOpenArchive}
              />
            </div>
          </ScrollArea>
        </ViewTransition>
      </Activity>
    </aside>
  );
});
