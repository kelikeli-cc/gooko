// Conversation top bar: title, project/branch breadcrumbs, live PR/changes pills, contextual next action, and open-in menu.

import * as stylex from "@stylexjs/stylex";
import { memo, type ReactNode, type Ref, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  IconArrowCornerUpLeft,
  IconCheckmark1,
  IconCodeBrackets,
  IconConsole,
  IconDotGrid1x3Horizontal,
  IconFinder,
  IconMagnifyingGlass,
  IconSettingsGear2,
  IconSidebarSimpleRightWide,
  IconSquareBehindSquare1,
  IconTextEdit,
} from "@/icons/central";
import { colors, controlHeight, fontSize, layout, lineHeight, motion, radii, typography } from "@/theme/tokens.stylex";
import { isLongTermId, isMainId } from "../../../../../src/shared/conversation-ids.ts";
import type { SessionInfo } from "../../../../../src/shared/rpc-results.ts";
import { type AssistantInfo, type ConnectionStatus, type ConversationInfo, type GookoClient, useClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { AssistantAvatar, SpecialistAvatar } from "../../components/StatusMark.tsx";
import { connectionStatusKey, connectionTone } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { SettingsSection } from "../Sidebar.tsx";
import { buildSshCommand, type SessionDetailsTab } from "../session/sessionInfo.ts";
import { runStep, STEP_LABEL, stepsLeft } from "../session/sessionSteps.ts";
import { shellStyles } from "../shell.styles.ts";
import { useTaskListName, useTaskText } from "../tasks/taskText.ts";
import { HeaderJobsPill } from "./HeaderJobsPill.tsx";
import { HeaderPrPill } from "./HeaderPrPill.tsx";
import { type OpenInRow, openInRows, rememberedOpenInApps, rememberOpenInApps, sameOpenInApps } from "./openInMenu.ts";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const pillStyles = stylex.create({
  headPill: {
    height: controlHeight.sm,
    paddingBlock: 0,
    paddingInline: 8,
    gap: 4,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: colors.line,
      ":hover": colors.lineStrong,
    },
    backgroundColor: {
      default: colors.panel,
      ":hover": colors.hover,
    },
    color: {
      default: colors.ink,
      ":hover": colors.strong,
    },
    fontFamily: typography.mono,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    display: "inline-flex",
    alignItems: "center",
    WebkitAppRegion: "no-drag",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: motion.fast,
    transitionTimingFunction: "ease",
  },
  headPillCount: {
    color: colors.muted,
    paddingLeft: 4,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
  },
  diffAdd: {
    color: colors.ok,
  },
  diffDel: {
    color: colors.danger,
  },
  // What stands before the title while the sidebar is folded makes its room as the page glides, so the title never jumps,
  // and moves with it, at its side.
  reveal: {
    flexShrink: 0,
    display: "inline-grid",
    gridTemplateColumns: "1fr",
    transitionProperty: { default: "grid-template-columns, margin-right, opacity", [REDUCED_MOTION]: "none" },
    transitionDuration: motion.panel,
    transitionTimingFunction: layout.ease,
  },
  revealGone: { gridTemplateColumns: "0fr", marginRight: -8, opacity: 0 },
  revealInner: { display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, minWidth: 0 },
  // Words open away from the title, clear of the button; a picture stays whole and only fades.
  revealWords: { overflow: "hidden" },
  projectCrumb: {
    flexShrink: 0,
    maxWidth: 132,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    fontWeight: 500,
    color: colors.muted,
  },
  projectSlash: {
    flexShrink: 0,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.faint,
  },
  titleText: {
    flexGrow: 0,
    flexShrink: 1,
    minWidth: 0,
  },
  actionContext: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    marginRight: 6,
    flexShrink: 0,
  },
  actionAwaited: {
    visibility: "hidden",
  },
  actionTools: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
});

function HeaderReveal({ shown, words, children }: { shown: boolean; words?: boolean; children: ReactNode }) {
  return (
    <span {...stylex.props(pillStyles.reveal, !shown && pillStyles.revealGone)} aria-hidden={!shown || undefined}>
      <span {...stylex.props(pillStyles.revealInner, words && pillStyles.revealWords)}>{children}</span>
    </span>
  );
}

export interface ConversationHeaderProps {
  client: GookoClient;
  status?: ConnectionStatus;
  info?: ConversationInfo;
  id: string;
  /** What to call it until the server said what it is. */
  title?: string;
  /** A task's conversation with its folder in place. */
  session: boolean;
  readOnly: boolean;
  specialist?: AssistantInfo;
  projectTitle: string;
  sessionInfo?: SessionInfo;
  /** The selected workspace changed and its info has not arrived yet: links to its PR would point at the old one. */
  sessionInfoStale?: boolean;
  /** True when viewing the primary workspace (safe to hydrate PR pill instantly from `info.pr`). */
  isPrimaryWorkspace?: boolean;
  running: boolean;
  actionBusy: boolean;
  merging: boolean;
  collapsed: boolean;
  details: boolean;
  history: boolean;
  detailsToggleRef?: Ref<HTMLButtonElement>;
  onToggleDetails: () => void;
  onToggleHistory: () => void;
  onOpenDetailsOn: (tab: SessionDetailsTab) => void;
  onSendPrompt: (text: string) => void;
  onOpenMerge: () => void;
  onDone: () => void;
  onReopen: () => void;
  onRename: (id: string, title: string) => void;
  onOpenSettings?: (section: SettingsSection) => void;
}

export const ConversationHeader = memo(function ConversationHeader({
  client,
  status,
  info,
  id,
  title,
  session,
  readOnly,
  specialist,
  projectTitle,
  sessionInfo,
  sessionInfoStale,
  isPrimaryWorkspace = true,
  running,
  actionBusy,
  merging,
  collapsed,
  details,
  history,
  detailsToggleRef,
  onToggleDetails,
  onToggleHistory,
  onOpenDetailsOn,
  onSendPrompt,
  onOpenMerge,
  onDone,
  onReopen,
  onRename,
  onOpenSettings,
}: ConversationHeaderProps) {
  const t = useT();
  const own = useGookoIdentity();
  const isLocal = useClient(client, () => client.isLocal);
  const assistants = useClient(client, () => client.assistants);
  const homeId = useClient(client, () => client.conversations.find((c) => c.kind === "main")?.id ?? "");
  const openTask = useClient(client, () => client.tasks.find((task) => task.id === id && task.attention !== "done"));
  const finished = Boolean(info?.doneAt) && !running;
  const serverHost = useClient(client, () => client.serverHost);
  const listName = useTaskListName(assistants, homeId);
  const { label: taskLabel, rowLine: taskLine } = useTaskText(listName);

  // From the menu, where nothing changes, a toast says it was copied.
  const copyText = useCallback(
    async (val: string) => {
      try {
        await navigator.clipboard.writeText(val);
        toast.success(t("session.copied"));
      } catch {}
    },
    [t],
  );

  const activeCwd = sessionInfo?.cwd || info?.cwd;
  const activeBranch = sessionInfo?.git?.branch ?? sessionInfo?.branch ?? info?.branch;

  // The apps this Mac has: asked when the header shows a local folder and again each time the menu opens.
  const [openInApps, setOpenInApps] = useState(rememberedOpenInApps);
  const canOpenLocally = isLocal && Boolean(activeCwd);
  const refreshOpenInApps = useCallback(() => {
    void client.openInApps().then((apps) => {
      rememberOpenInApps(apps);
      setOpenInApps((shown) => (sameOpenInApps(shown, apps) ? shown : apps));
    });
  }, [client]);
  useEffect(() => {
    if (canOpenLocally) refreshOpenInApps();
  }, [canOpenLocally, refreshOpenInApps]);

  // What "···" offers for the task's folder: the apps to open it in, on the Mac that has it, and what can be copied.
  const folderItems = useMemo<DropdownMenuItem[]>(() => {
    if (!activeCwd) return [];
    const cwd = activeCwd;
    const sshCmd = serverHost ? buildSshCommand(serverHost, cwd) : undefined;
    const rows = openInRows({ isLocal, apps: openInApps, ssh: Boolean(sshCmd), branch: Boolean(activeBranch) });
    const item = (row: OpenInRow): DropdownMenuItem => {
      if (row.kind === "app") {
        const { key, name, kind } = row.app;
        return {
          label: key === "terminal" ? t("session.openTerminal") : name,
          // No icon of each app's own: a terminal's or an editor's.
          icon: <Icon icon={kind === "terminal" ? IconConsole : IconCodeBrackets} />,
          onSelect: () => {
            void client.openInApp(cwd, key).then((ok) => {
              if (!ok) toast.error(t("session.openAppFailed", { app: name }));
            });
          },
        };
      }
      if (row.kind === "reveal") {
        return {
          label: t("media.revealInFinder"),
          icon: <Icon icon={IconFinder} />,
          divider: row.divider,
          onSelect: () => {
            void client.revealInFinder(cwd).then((ok) => {
              if (!ok) toast.error(t("media.openInAppFailed"));
            });
          },
        };
      }
      if (row.kind === "copySsh") {
        return { label: t("session.copySsh"), icon: <Icon icon={IconConsole} />, onSelect: () => void copyText(sshCmd ?? "") };
      }
      const [label, text] = row.kind === "copyPath" ? [t("session.copyPath"), cwd] : [t("session.copyBranch"), activeBranch ?? ""];
      return { label, icon: <Icon icon={IconSquareBehindSquare1} />, onSelect: () => void copyText(text) };
    };
    const opens = rows.filter((row) => row.kind === "app" || row.kind === "reveal").map(item);
    const copies = rows.filter((row) => row.kind !== "app" && row.kind !== "reveal").map(item);
    const all = opens.length > 0 ? [{ label: t("session.openIn"), icon: <Icon icon={IconConsole} />, items: opens }, ...copies] : copies;
    return all.map((entry, i) => (i === 0 ? { ...entry, divider: true } : entry));
  }, [client, activeCwd, activeBranch, isLocal, serverHost, openInApps, t, copyText]);

  const git = sessionInfo?.git;
  const livePr = sessionInfoStale ? undefined : git?.pr;
  const summaryPr = !sessionInfoStale && isPrimaryWorkspace ? info?.pr : undefined;
  const pr = livePr ?? summaryPr;
  const tone = livePr?.tone ?? summaryPr?.tone;

  const pageTitleText = info?.title ?? title ?? "";
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [titleTruncated, setTitleTruncated] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure title overflow when text or header chrome changes
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    const update = () => setTitleTruncated(el.scrollWidth > el.clientWidth + 1);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pageTitleText, collapsed, finished]);

  // Nothing while it runs: what comes next is known once it stops.
  const ready = session && info?.setup === "ready" && !running && !sessionInfoStale;
  const next = ready ? stepsLeft(sessionInfo, finished).find((step) => step.kind === sessionInfo?.next) : undefined;

  // Until the server's first answer about this session, the room of the button it is likely to bring.
  const awaited = ready && !sessionInfo && !finished && !readOnly ? (info?.pr ? STEP_LABEL.merge : STEP_LABEL.open_pr) : undefined;

  const [jobsOpenState, setJobsOpenState] = useState<{ readonly id?: string; readonly open: boolean }>({ open: false });
  const jobsOpen = jobsOpenState.id === info?.id && jobsOpenState.open;
  const handleJobsOpenChange = useCallback((open: boolean) => setJobsOpenState({ id: info?.id, open }), [info?.id]);

  const offlineBadge =
    collapsed && status && status !== "connected" ? (
      <button type="button" {...stylex.props(shellStyles.noDrag, shellStyles.badgeButton)} onClick={() => onOpenSettings?.("devices")}>
        <Badge size="sm" tone={connectionTone(status)} dot>
          {t(connectionStatusKey(status))}
        </Badge>
      </button>
    ) : null;

  const historyButton = (
    <Tooltip content={t("history.title")} shortcut="⌘F" side="bottom">
      <IconButton icon={IconMagnifyingGlass} label={t("history.title")} title="" pressed={history} onClick={onToggleHistory} />
    </Tooltip>
  );

  const detailsButton = (
    <Tooltip content={t("session.details")} shortcut="⌘\\" side="bottom">
      <IconButton ref={detailsToggleRef} icon={IconSidebarSimpleRightWide} label={t("session.details")} title="" pressed={details} onClick={onToggleDetails} />
    </Tooltip>
  );

  if (isLongTermId(id) && !readOnly) {
    const assistantName = specialist?.name ?? (isMainId(id) ? own.name : pageTitleText);
    return (
      <header data-drag-region="" {...stylex.props(shellStyles.pageHead, collapsed && shellStyles.pageHeadCollapsed)}>
        {offlineBadge}
        <div {...stylex.props(shellStyles.pageTitle)}>
          <HeaderReveal shown={collapsed}>
            {specialist ? <SpecialistAvatar id={specialist.id} name={specialist.name} avatar={specialist.avatar} size={20} /> : <AssistantAvatar size={20} />}
          </HeaderReveal>
          <Tooltip content={specialist?.description} side="bottom">
            {/* A part that drags the window gets no hover. */}
            <h1
              {...stylex.props(shellStyles.pageTitleHeading, Boolean(specialist?.description) && shellStyles.noDrag)}
              aria-description={specialist?.description}
            >
              {assistantName}
            </h1>
          </Tooltip>
        </div>
        <div {...stylex.props(shellStyles.pageActions)}>
          {info && <HeaderJobsPill key={info.id} client={client} conversationId={info.id} count={info.runningJobs ?? 0} pendingCount={info.pendingJobs ?? 0} />}
          {historyButton}
          {detailsButton}
        </div>
      </header>
    );
  }

  const prBranch = livePr?.headRef ?? activeBranch;
  const prBase = livePr?.baseRef ?? sessionInfo?.base;
  const dirtyCount = git?.dirty ?? 0;
  const runningJobs = info?.runningJobs ?? 0;
  const pendingJobs = info?.pendingJobs ?? 0;
  const hasContextActions = dirtyCount > 0 || runningJobs > 0 || pendingJobs > 0 || jobsOpen || Boolean(next);

  const pausedReason = openTask && openTask.attention === "parked" ? openTask : undefined;
  const doneDisabled = Boolean(running || merging || info?.setup === "preparing");

  return (
    <header data-drag-region="" {...stylex.props(shellStyles.pageHead, collapsed && shellStyles.pageHeadCollapsed)}>
      {offlineBadge}
      <div {...stylex.props(shellStyles.pageTitle)}>
        {projectTitle && info && (
          <HeaderReveal words shown={collapsed || readOnly || finished}>
            <span {...stylex.props(pillStyles.projectCrumb)} title={projectTitle}>
              {projectTitle}
            </span>
            <span {...stylex.props(pillStyles.projectSlash)} aria-hidden="true">
              /
            </span>
          </HeaderReveal>
        )}
        <Tooltip content={pageTitleText} side="bottom" align="start" delay={350} disabled={!titleTruncated}>
          <h1 ref={titleRef} {...stylex.props(shellStyles.pageTitleHeading, pillStyles.titleText)}>
            {pageTitleText}
          </h1>
        </Tooltip>
        {finished && (
          <Badge size="sm" tone="neutral">
            {t("tasks.reason.done")}
          </Badge>
        )}
        {pausedReason && (
          <Tooltip content={taskLine(pausedReason)} side="bottom" disabled={taskLine(pausedReason) === taskLabel(pausedReason)}>
            <span>
              <Badge size="sm" tone="neutral">
                {taskLabel(pausedReason)}
              </Badge>
            </span>
          </Tooltip>
        )}
        {pr && tone && !readOnly && <HeaderPrPill pr={pr} livePr={livePr} tone={tone} branch={prBranch} base={prBase} />}
      </div>
      {readOnly && <div {...stylex.props(shellStyles.pageActions)}>{historyButton}</div>}
      {info && !readOnly && (
        <div {...stylex.props(shellStyles.pageActions)}>
          {hasContextActions && (
            <div {...stylex.props(pillStyles.actionContext)}>
              {info && (
                <HeaderJobsPill
                  key={info.id}
                  client={client}
                  conversationId={info.id}
                  count={runningJobs}
                  pendingCount={pendingJobs}
                  onOpenChange={handleJobsOpenChange}
                />
              )}
              {dirtyCount > 0 && (
                <Tooltip content={t("session.uncommittedChanges", { count: dirtyCount })} side="bottom">
                  <button type="button" {...stylex.props(pillStyles.headPill)} onClick={() => onOpenDetailsOn("changes")}>
                    <span {...stylex.props(pillStyles.diffAdd)}>+{git?.insertions ?? 0}</span>
                    <span {...stylex.props(pillStyles.diffDel)}>-{git?.deletions ?? 0}</span>
                    <span {...stylex.props(pillStyles.headPillCount)}>{dirtyCount}</span>
                  </button>
                </Tooltip>
              )}
              {next && (
                <Tooltip content={next.note ?? ""} side="bottom" disabled={!next.note}>
                  <Button
                    size="sm"
                    variant={next.kind === "merge" ? "primary" : "secondary"}
                    icon={next.kind === "finish" ? <Icon icon={IconCheckmark1} /> : undefined}
                    loading={actionBusy}
                    disabled={actionBusy}
                    onClick={() => runStep(next, { onSendPrompt, onOpenMerge, onDone })}
                  >
                    {t(STEP_LABEL[next.kind])}
                  </Button>
                </Tooltip>
              )}
            </div>
          )}
          {!hasContextActions && awaited && (
            <span aria-hidden="true" {...stylex.props(pillStyles.actionContext, pillStyles.actionAwaited)}>
              <Button size="sm" variant="secondary" disabled tabIndex={-1}>
                {t(awaited)}
              </Button>
            </span>
          )}
          <div {...stylex.props(pillStyles.actionTools)}>
            {historyButton}
            <DropdownMenu
              aria-label={t("session.more")}
              align="end"
              onOpenChange={(open) => {
                if (open && canOpenLocally) refreshOpenInApps();
              }}
              items={[
                { label: t("tasks.rename"), icon: <Icon icon={IconTextEdit} />, onSelect: () => onRename(id, pageTitleText) },
                ...(info.project && onOpenSettings
                  ? [
                      {
                        label: t("new.projectSettings"),
                        icon: <Icon icon={IconSettingsGear2} />,
                        onSelect: () => onOpenSettings(`project:${info.project}`),
                      },
                    ]
                  : []),
                ...(session ? folderItems : []),
                finished
                  ? { label: t("tasks.reopen"), icon: <Icon icon={IconArrowCornerUpLeft} />, divider: true, onSelect: onReopen }
                  : { label: t("tasks.markDone"), icon: <Icon icon={IconCheckmark1} />, divider: true, disabled: doneDisabled, onSelect: onDone },
              ]}
              trigger={({ triggerProps }) => (
                <Tooltip content={t("session.more")} side="bottom">
                  <IconButton icon={IconDotGrid1x3Horizontal} label={t("session.more")} title="" {...triggerProps} />
                </Tooltip>
              )}
            />
            {session && detailsButton}
          </div>
        </div>
      )}
    </header>
  );
});
