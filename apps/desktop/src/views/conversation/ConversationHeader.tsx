// Conversation top bar: title, project/branch breadcrumbs, live PR/changes pills, contextual next action, and open-in menu.

import * as stylex from "@stylexjs/stylex";
import { memo, type ReactNode, type Ref, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { DropdownMenu, type DropdownMenuItem } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import {
  IconArrowCornerUpLeft,
  IconArrowRotateClockwise,
  IconBranch,
  IconCheckmark1,
  IconCodeBrackets,
  IconConsole,
  IconDotGrid1x3Horizontal,
  IconFolderOpen,
  IconMagnifyingGlass,
  IconSettingsGear2,
  IconSidebarSimpleLeftWide,
  IconSidebarSimpleRightWide,
  IconSquareBehindSquare1,
  IconTextEdit,
} from "@/icons/central";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import { isLongTermId, isMainId } from "../../../../../src/shared/conversation-ids.ts";
import { type AssistantInfo, type ConnectionStatus, type ConversationInfo, type GookoClient, useClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { AssistantAvatar, SpecialistAvatar } from "../../components/StatusMark.tsx";
import { connectionStatusKey, prTone } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { SettingsSection } from "../Sidebar.tsx";
import {
  buildFixCiPrompt,
  buildPrPrompt,
  buildResolveConflictsPrompt,
  buildReviewFeedbackPrompt,
  buildSshCommand,
  type SessionDetailsTab,
  type SessionInfoData,
} from "../session/sessionPrompts.ts";
import { shellStyles } from "../shell.styles.ts";
import { useTaskListName, useTaskText } from "../tasks/taskText.ts";
import { HeaderJobsPill } from "./HeaderJobsPill.tsx";
import { HeaderPrPill } from "./HeaderPrPill.tsx";
import { openInRows, rememberedOpenInApps, rememberOpenInApps, sameOpenInApps } from "./openInMenu.ts";

const pillStyles = stylex.create({
  headPill: {
    height: 24,
    paddingBlock: 0,
    paddingInline: 8,
    gap: 5,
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
    fontSize: 11.5,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    lineHeight: 1,
    display: "inline-flex",
    alignItems: "center",
    WebkitAppRegion: "no-drag",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: "120ms",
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
  projectCrumb: {
    flexShrink: 0,
    maxWidth: 132,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.muted,
  },
  projectSlash: {
    flexShrink: 0,
    fontSize: 12,
    color: colors.faint,
    marginInline: -2,
  },
  titleText: {
    flexGrow: 0,
    flexShrink: 1,
    minWidth: 0,
  },
  branchPill: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    maxWidth: 136,
    height: 22,
    paddingBlock: 0,
    paddingInline: 6,
    borderRadius: radii.sm,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    fontFamily: typography.mono,
    fontSize: 11.5,
    lineHeight: 1,
    WebkitAppRegion: "no-drag",
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  branchPillText: {
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  branchTip: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
  },
  branchTipName: {
    fontFamily: typography.mono,
    fontSize: 11.5,
    wordBreak: "break-all",
  },
  branchTipHint: {
    opacity: 0.7,
    fontSize: 11,
  },
  actionContext: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  actionDivider: {
    width: 1,
    height: 14,
    marginInline: 6,
    backgroundColor: colors.line,
    flexShrink: 0,
  },
  actionTools: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
});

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
  sessionInfo?: SessionInfoData;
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
  onExpand: () => void;
  onToggleDetails: () => void;
  onToggleHistory: () => void;
  onOpenDetailsOn: (tab: SessionDetailsTab) => void;
  onRefreshSession: () => void;
  onSendPrompt: (text: string) => void;
  onOpenMerge: () => void;
  onDone: () => void;
  onReopen: () => void;
  onRename: (id: string, title: string) => void;
  onOpenSettings?: (section: SettingsSection) => void;
  onEditAssistant?: (id: string) => void;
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
  onExpand,
  onToggleDetails,
  onToggleHistory,
  onOpenDetailsOn,
  onRefreshSession,
  onSendPrompt,
  onOpenMerge,
  onDone,
  onReopen,
  onRename,
  onOpenSettings,
  onEditAssistant,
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

  const branchCopy = useCopyFeedback();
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

  const openInItems = useMemo<DropdownMenuItem[]>(() => {
    if (!activeCwd) return [];
    const cwd = activeCwd;
    const sshCmd = serverHost ? buildSshCommand(serverHost, cwd) : undefined;
    const rows = openInRows({ isLocal, apps: openInApps, ssh: Boolean(sshCmd), branch: Boolean(activeBranch) });
    return rows.map((row): DropdownMenuItem => {
      if (row.kind === "app") {
        const { key, name, kind } = row.app;
        return {
          label: key === "terminal" ? t("session.openTerminal") : name,
          // No icon of each app's own: a terminal's or an editor's.
          icon: <Icon icon={kind === "terminal" ? IconConsole : IconCodeBrackets} size={14} />,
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
          icon: <Icon icon={IconFolderOpen} size={14} />,
          divider: row.divider,
          onSelect: () => {
            void client.revealInFinder(cwd).then((ok) => {
              if (!ok) toast.error(t("media.openInAppFailed"));
            });
          },
        };
      }
      if (row.kind === "copySsh") {
        return { label: t("session.copySsh"), icon: <Icon icon={IconConsole} size={14} />, onSelect: () => void copyText(sshCmd ?? "") };
      }
      const [label, text] = row.kind === "copyPath" ? [t("session.copyPath"), cwd] : [t("session.copyBranch"), activeBranch ?? ""];
      return { label, icon: <Icon icon={IconSquareBehindSquare1} size={14} />, onSelect: () => void copyText(text) };
    });
  }, [client, activeCwd, activeBranch, isLocal, serverHost, openInApps, t, copyText]);

  const git = sessionInfo?.git;
  const livePr = sessionInfoStale ? undefined : git?.pr;
  const summaryPr = !sessionInfoStale && isPrimaryWorkspace ? info?.pr : undefined;
  const pr = livePr ?? summaryPr;
  const prChecks = livePr?.checks ? (livePr.checks.failed > 0 ? "fail" : livePr.checks.pending > 0 ? "pending" : "pass") : summaryPr?.checks;
  const tone = pr ? prTone({ state: pr.state, draft: pr.draft, checks: prChecks }) : undefined;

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

  const nextAction = useMemo<{ label: string; variant: "primary" | "secondary"; icon?: ReactNode; tooltip?: string; onClick: () => void } | undefined>(() => {
    if (!session || info?.setup !== "ready" || running || sessionInfoStale) return undefined;
    if (pr) {
      if (pr.state === "MERGED") {
        if (finished) return undefined;
        return { label: t("tasks.markDone"), variant: "secondary", icon: <Icon icon={IconCheckmark1} size={13} />, onClick: onDone };
      }
      if (livePr && livePr.state === "OPEN") {
        if (livePr.mergeable === "CONFLICTING") {
          return {
            label: t("session.resolveConflicts"),
            variant: "secondary",
            onClick: () => onSendPrompt(buildResolveConflictsPrompt(livePr, sessionInfo?.base, sessionInfo)),
          };
        }
        if ((livePr.checks?.failed ?? 0) > 0) {
          return { label: t("session.fixCi"), variant: "secondary", onClick: () => onSendPrompt(buildFixCiPrompt(livePr, sessionInfo)) };
        }
        if (livePr.reviewDecision === "CHANGES_REQUESTED") {
          return { label: t("session.addressReviews"), variant: "secondary", onClick: () => onSendPrompt(buildReviewFeedbackPrompt(livePr, sessionInfo)) };
        }
        if (!livePr.draft) {
          return { label: t("session.mergePr"), variant: "primary", onClick: onOpenMerge };
        }
      }
      return undefined;
    }
    if (git && sessionInfo?.worktree && ((git.dirty ?? 0) > 0 || (git.ahead ?? 0) > 0)) {
      return { label: t("session.commitAndPr"), variant: "secondary", onClick: () => onSendPrompt(buildPrPrompt(sessionInfo)) };
    }
    if (openTask?.reason === "ready") {
      return {
        label: t("tasks.markDone"),
        variant: "secondary",
        icon: <Icon icon={IconCheckmark1} size={13} />,
        tooltip: openTask.line || undefined,
        onClick: onDone,
      };
    }
    return undefined;
  }, [session, info, running, git, pr, livePr, sessionInfo, sessionInfoStale, t, onDone, onOpenMerge, onSendPrompt, finished, openTask]);

  const [jobsOpenState, setJobsOpenState] = useState<{ readonly id?: string; readonly open: boolean }>({ open: false });
  const jobsOpen = jobsOpenState.id === info?.id && jobsOpenState.open;
  const handleJobsOpenChange = useCallback((open: boolean) => setJobsOpenState({ id: info?.id, open }), [info?.id]);

  const connTone = status === "revoked" || status === "unauthorized" || status === "fingerprint" ? "danger" : "warning";
  const offlineBadge =
    collapsed && status && status !== "connected" ? (
      <button type="button" {...stylex.props(shellStyles.noDrag, shellStyles.badgeButton)} onClick={() => onOpenSettings?.("devices")}>
        <Badge size="sm" tone={connTone} dot>
          {t(connectionStatusKey(status))}
        </Badge>
      </button>
    ) : null;

  const historyButton = (
    <Tooltip content={t("history.title")} shortcut="⌘F" side="bottom">
      <IconButton icon={IconMagnifyingGlass} label={t("history.title")} title="" pressed={history} onClick={onToggleHistory} />
    </Tooltip>
  );

  if (isLongTermId(id) && !readOnly) {
    const assistantName = specialist?.name ?? (isMainId(id) ? own.name : pageTitleText);
    return (
      <header data-drag-region="" {...stylex.props(shellStyles.pageHead, shellStyles.pageHeadAssistant, collapsed && shellStyles.pageHeadAssistantCollapsed)}>
        <div {...stylex.props(shellStyles.pageHeadLeft, collapsed && shellStyles.pageHeadLeftCollapsed)}>
          {collapsed && (
            <>
              <Tooltip content={t("nav.expand")} shortcut="⌘B" side="bottom">
                <IconButton icon={IconSidebarSimpleLeftWide} label={t("nav.expand")} title="" xstyle={shellStyles.noDrag} onClick={onExpand} />
              </Tooltip>
              {offlineBadge}
            </>
          )}
        </div>
        <div {...stylex.props(shellStyles.pageTitle, shellStyles.pageTitleCentered)}>
          {collapsed &&
            (specialist ? <SpecialistAvatar id={specialist.id} name={specialist.name} avatar={specialist.avatar} size={20} /> : <AssistantAvatar size={20} />)}
          <h1 {...stylex.props(shellStyles.pageTitleHeading, shellStyles.pageTitleHeadingCentered)} title={assistantName}>
            {assistantName}
          </h1>
          {specialist?.description && (
            <span {...stylex.props(shellStyles.pageTitleSep)} aria-hidden="true">
              ·
            </span>
          )}
          {specialist?.description && (
            <span {...stylex.props(shellStyles.pageTitleDesc)} title={specialist.description}>
              {specialist.description}
            </span>
          )}
        </div>
        <div {...stylex.props(shellStyles.pageHeadRight)}>
          <div {...stylex.props(shellStyles.pageActions)}>
            {info && (
              <HeaderJobsPill key={info.id} client={client} conversationId={info.id} count={info.runningJobs ?? 0} pendingCount={info.pendingJobs ?? 0} />
            )}
            {historyButton}
            {specialist && onEditAssistant ? (
              <Tooltip content={t("assistants.edit")} side="bottom">
                <IconButton icon={IconSettingsGear2} label={t("assistants.edit")} title="" onClick={() => onEditAssistant(specialist.id)} />
              </Tooltip>
            ) : !specialist && onOpenSettings ? (
              <Tooltip content={t("assistants.settings")} side="bottom">
                <IconButton icon={IconSettingsGear2} label={t("assistants.settings")} title="" onClick={() => onOpenSettings("assistants")} />
              </Tooltip>
            ) : null}
          </div>
        </div>
      </header>
    );
  }

  const showProjectCrumb = Boolean(projectTitle && info && (collapsed || readOnly || finished));
  const prBranch = livePr?.headRef ?? activeBranch;
  const prBase = livePr?.baseRef ?? sessionInfo?.base;
  const dirtyCount = git?.dirty ?? 0;
  const runningJobs = info?.runningJobs ?? 0;
  const pendingJobs = info?.pendingJobs ?? 0;
  const hasContextActions = dirtyCount > 0 || runningJobs > 0 || pendingJobs > 0 || jobsOpen || Boolean(nextAction);

  const pausedReason = openTask && openTask.attention === "parked" ? openTask : undefined;
  const doneDisabled = Boolean(running || merging || info?.setup === "preparing");

  return (
    <header data-drag-region="" {...stylex.props(shellStyles.pageHead, collapsed && shellStyles.pageHeadCollapsed)}>
      {collapsed && (
        <>
          <Tooltip content={t("nav.expand")} shortcut="⌘B" side="bottom">
            <IconButton icon={IconSidebarSimpleLeftWide} label={t("nav.expand")} title="" xstyle={shellStyles.noDrag} onClick={onExpand} />
          </Tooltip>
          {offlineBadge}
        </>
      )}
      <div {...stylex.props(shellStyles.pageTitle)}>
        {showProjectCrumb && (
          <>
            <span {...stylex.props(pillStyles.projectCrumb)} title={projectTitle}>
              {projectTitle}
            </span>
            <span {...stylex.props(pillStyles.projectSlash)} aria-hidden="true">
              /
            </span>
          </>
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
        {!pr && activeBranch && session && (
          <Tooltip
            side="bottom"
            content={
              <span {...stylex.props(pillStyles.branchTip)}>
                <span {...stylex.props(pillStyles.branchTipName)}>{activeBranch}</span>
                <span {...stylex.props(pillStyles.branchTipHint)}>{t("session.copyBranch")}</span>
              </span>
            }
          >
            <button
              type="button"
              {...stylex.props(pillStyles.branchPill)}
              aria-label={`${t("session.copyBranch")}: ${activeBranch}`}
              onClick={() => void branchCopy.copy(activeBranch)}
            >
              <Icon icon={branchCopy.copied ? IconCheckmark1 : IconBranch} size={11} />
              <span {...stylex.props(pillStyles.branchPillText)}>{activeBranch}</span>
            </button>
          </Tooltip>
        )}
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
              {nextAction && (
                <Tooltip content={nextAction.tooltip ?? ""} side="bottom" disabled={!nextAction.tooltip}>
                  <Button size="sm" variant={nextAction.variant} icon={nextAction.icon} loading={actionBusy} disabled={actionBusy} onClick={nextAction.onClick}>
                    {nextAction.label}
                  </Button>
                </Tooltip>
              )}
            </div>
          )}
          {hasContextActions && <span {...stylex.props(pillStyles.actionDivider)} aria-hidden="true" />}
          <div {...stylex.props(pillStyles.actionTools)}>
            {historyButton}
            {session && openInItems.length > 0 && (
              <DropdownMenu
                aria-label={t("session.openIn")}
                align="end"
                items={openInItems}
                onOpenChange={(open) => {
                  if (open && canOpenLocally) refreshOpenInApps();
                }}
                trigger={({ triggerProps }) => (
                  <Tooltip content={t("session.openIn")} side="bottom">
                    <IconButton icon={IconConsole} label={t("session.openIn")} title="" {...triggerProps} />
                  </Tooltip>
                )}
              />
            )}
            {session && (
              <Tooltip content={t("session.details")} shortcut="⌘\\" side="bottom">
                <IconButton
                  ref={detailsToggleRef}
                  icon={IconSidebarSimpleRightWide}
                  label={t("session.details")}
                  title=""
                  pressed={details}
                  onClick={onToggleDetails}
                />
              </Tooltip>
            )}
            <DropdownMenu
              aria-label={t("session.more")}
              align="end"
              items={[
                { label: t("tasks.rename"), icon: <Icon icon={IconTextEdit} size={14} />, onSelect: () => onRename(id, pageTitleText) },
                ...(session ? [{ label: t("session.refresh"), icon: <Icon icon={IconArrowRotateClockwise} size={14} />, onSelect: onRefreshSession }] : []),
                ...(info.project && onOpenSettings
                  ? [
                      {
                        label: t("new.projectSettings"),
                        icon: <Icon icon={IconSettingsGear2} size={14} />,
                        onSelect: () => onOpenSettings(`project:${info.project}`),
                      },
                    ]
                  : []),
                finished
                  ? { label: t("tasks.reopen"), icon: <Icon icon={IconArrowCornerUpLeft} size={14} />, divider: true, onSelect: onReopen }
                  : { label: t("tasks.markDone"), icon: <Icon icon={IconCheckmark1} size={14} />, divider: true, disabled: doneDisabled, onSelect: onDone },
              ]}
              trigger={({ triggerProps }) => (
                <Tooltip content={t("session.more")} side="bottom">
                  <IconButton icon={IconDotGrid1x3Horizontal} label={t("session.more")} title="" {...triggerProps} />
                </Tooltip>
              )}
            />
          </div>
        </div>
      )}
    </header>
  );
});
