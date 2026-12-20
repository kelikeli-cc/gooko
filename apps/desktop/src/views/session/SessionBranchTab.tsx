// Branch tab inside SessionDetails: PR delivery summary card, CommitTrail, workspace metadata, extra dirs, and prepare.log.

import * as stylex from "@stylexjs/stylex";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/Card";
import { IconButton } from "@/components/ui/IconButton";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import {
  IconArrowRotateClockwise,
  IconBranch,
  IconCheckCircle2,
  IconChevronDownMedium,
  IconClock,
  IconCommits,
  IconExclamationTriangle,
  IconFileText,
  IconFolderOpen,
  IconPullRequest,
  IconSquareArrowTopRight,
} from "@/icons/central";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { sharedStyles } from "@/theme/shared.styles";
import { type ConversationInfo, type GookoClient, useClient } from "../../client.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { shortHome } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { ModelChoices } from "../../models.ts";
import { CommitTrail } from "./CommitTrail.tsx";
import { sessionStyles } from "./session.styles.ts";
import { showsPorts } from "./sessionPorts.ts";
import {
  buildFixCiPrompt,
  buildPrPrompt,
  buildResolveConflictsPrompt,
  buildReviewFeedbackPrompt,
  buildSshCommand,
  type SessionInfoData,
} from "./sessionPrompts.ts";
import { TerminalLog } from "./TerminalLog.tsx";

export interface SessionBranchTabProps {
  client: GookoClient;
  info: ConversationInfo;
  workspace?: string;
  controlsDisabled: boolean;
  models: ModelChoices;
  data?: SessionInfoData;
  loading: boolean;
  failed: boolean;
  onSelectWorkspace?: (workspace: string) => void;
  onRefresh: () => void;
  onSendPrompt: (text: string) => void;
  onOpenMerge: () => void;
  onOpenArchive: () => void;
}

export const SessionBranchTab = memo(function SessionBranchTab({
  client,
  info,
  workspace,
  controlsDisabled,
  data,
  loading,
  failed,
  onSelectWorkspace,
  onRefresh,
  onSendPrompt,
  onOpenMerge,
  onOpenArchive,
}: SessionBranchTabProps) {
  const t = useT();
  // A session that is a task is put away by finishing the task: its button says that.
  const isTask = useClient(client, () => client.tasks.some((task) => task.sessionId === info.id && task.attention !== "done"));
  const isLocal = useClient(client, () => client.isLocal);
  const serverHost = useClient(client, () => client.serverHost);
  const git = data?.git;
  const pr = git?.pr;
  const branch = git?.branch ?? data?.branch ?? undefined;
  const activePath = data?.cwd || info.cwd;

  const [checksOpen, setChecksOpen] = useState(false);
  const [syncingBase, setSyncingBase] = useState(false);
  const [addingRepo, setAddingRepo] = useState<string | null>(null);
  // Local override scoped to the current `data` snapshot; clears automatically on the next fetched session_info.
  const [prFollowOverride, setPrFollowOverride] = useState<{ data: SessionInfoData | undefined; value: boolean } | null>(null);
  const [setupLogOpen, setSetupLogOpen] = useState(info.setup !== "ready");
  const activeIdRef = useRef(info.id);
  useLayoutEffect(() => {
    activeIdRef.current = info.id;
  }, [info.id]);

  const followOn = (prFollowOverride && prFollowOverride.data === data ? prFollowOverride.value : undefined) ?? data?.prFollow ?? false;
  const toggleFollow = async (enabled: boolean) => {
    const targetId = info.id;
    setPrFollowOverride({ data, value: enabled });
    try {
      // The PR shown here: following is chosen one PR at a time.
      await client.request<{ prFollow: boolean }>("session_pr_follow", { conversation: targetId, enabled, ...(pr?.url ? { pr: pr.url } : {}) });
      if (activeIdRef.current === targetId) onRefresh();
    } catch (reason) {
      if (activeIdRef.current === targetId) {
        setPrFollowOverride(null);
        toast.error(reason instanceof Error ? reason.message : String(reason));
      }
    }
  };

  const syncBase = async () => {
    if (syncingBase || controlsDisabled || loading) return;
    const targetId = info.id;
    const syncWorkspace = data?.activeWorkspace ?? workspace;
    setSyncingBase(true);
    try {
      const res = await client.request<{ ok: boolean; summary: string }>(
        "session_sync_base",
        { conversation: targetId, ...(syncWorkspace ? { workspace: syncWorkspace } : {}), mode: "rebase" },
        undefined,
        180_000,
      );
      if (activeIdRef.current !== targetId) return;
      toast.success(res.summary);
      onRefresh();
    } catch (reason) {
      if (activeIdRef.current === targetId) {
        toast.error(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      setSyncingBase(false);
    }
  };

  const addWorktree = async (repo: string, base?: string) => {
    if (addingRepo || info.setup !== "ready") return;
    const targetId = info.id;
    setAddingRepo(repo);
    try {
      const res = await client.request<{ workspace: { path: string; branch?: string; name: string }; setupStarted?: boolean }>(
        "session_add_worktree",
        { conversation: targetId, repo, ...(base ? { base } : {}) },
        undefined,
        180_000,
      );
      if (activeIdRef.current !== targetId) return;
      if (onSelectWorkspace && workspace !== res.workspace.path) {
        onSelectWorkspace(res.workspace.path);
      } else {
        onRefresh();
      }
    } catch (reason) {
      if (activeIdRef.current === targetId) {
        toast.error(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      setAddingRepo(null);
    }
  };

  const prTone = pr ? (pr.draft ? "neutral" : pr.state === "MERGED" ? "purple" : pr.state === "CLOSED" ? "danger" : "success") : "neutral";
  const prStateLabel = pr
    ? pr.draft
      ? t("session.prDraft")
      : pr.state === "MERGED"
        ? t("session.prMerged")
        : pr.state === "CLOSED"
          ? t("session.prClosed")
          : t("session.prOpen")
    : "";

  const trailCommits = git?.commits ?? [];

  const sshCmd = activePath && serverHost ? buildSshCommand(serverHost, activePath) : undefined;
  const canOpenPr = Boolean(data?.worktree && ((git?.dirty ?? 0) > 0 || (git?.ahead ?? 0) > 0));
  const hasPrHealth = Boolean(
    pr &&
      (pr.checks ||
        pr.reviewDecision === "APPROVED" ||
        pr.reviewDecision === "CHANGES_REQUESTED" ||
        pr.mergeable === "CONFLICTING" ||
        (pr.commentCount ?? 0) > 0),
  );
  const canMergePr = Boolean(pr && pr.state === "OPEN" && !pr.draft && pr.mergeable !== "CONFLICTING");
  const hasPrActions = Boolean(
    pr &&
      (canMergePr ||
        pr.state === "MERGED" ||
        (pr.state === "OPEN" && pr.mergeable === "CONFLICTING") ||
        (pr.state === "OPEN" && (pr.checks?.failed ?? 0) > 0) ||
        (pr.state === "OPEN" && (pr.reviewDecision === "CHANGES_REQUESTED" || (pr.commentCount ?? 0) > 0))),
  );

  const availableRepoSet = new Set((data?.availableRepos ?? []).map((r) => r.repo));
  // The session's own worktrees are shown in the workspace switcher, not as extra folders.
  const worktreePaths = new Set((data?.workspaces ?? []).filter((w) => w.worktree).map((w) => w.path));
  const standaloneExtraDirs = (data?.extraDirs ?? []).filter((dir) => !availableRepoSet.has(dir) && !worktreePaths.has(dir));
  const aheadCount = git?.ahead ?? 0;
  const behindCount = git?.behind ?? 0;

  const prToneStyle =
    prTone === "success"
      ? sessionStyles.toneSuccess
      : prTone === "purple"
        ? sessionStyles.tonePurple
        : prTone === "danger"
          ? sessionStyles.toneDanger
          : undefined;
  const checksToneStyle = pr?.checks
    ? pr.checks.failed > 0
      ? sessionStyles.toneDanger
      : pr.checks.pending > 0
        ? sessionStyles.toneWarning
        : sessionStyles.toneSuccess
    : undefined;

  return (
    <>
      {git && (pr || data?.worktree) && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          {pr ? (
            <Card xstyle={[sessionStyles.branchCard, sessionStyles.prCard]}>
              <div {...stylex.props(sessionStyles.prCardMeta)}>
                <span {...stylex.props(sessionStyles.prCardId)} data-tone={prTone}>
                  <Icon icon={IconPullRequest} size={13} className={stylex.props(sessionStyles.prCardIcon, prToneStyle).className} />
                  <span {...stylex.props(sharedStyles.mono)}>#{pr.number}</span>
                  <span {...stylex.props(sessionStyles.prCardSep)} aria-hidden="true">
                    ·
                  </span>
                  <span {...stylex.props(sessionStyles.prCardState, prToneStyle)}>{prStateLabel}</span>
                </span>
                <Tooltip content="GitHub" side="top">
                  <a {...stylex.props(sessionStyles.prCardExt)} href={pr.url} target="_blank" rel="noreferrer" aria-label={`PR #${pr.number}`}>
                    <Icon icon={IconSquareArrowTopRight} size={13} />
                  </a>
                </Tooltip>
              </div>
              {pr.title && (
                <a {...stylex.props(sessionStyles.prCardTitle)} href={pr.url} target="_blank" rel="noreferrer" title={pr.title}>
                  {pr.title}
                </a>
              )}
              {hasPrHealth && (
                <CardContent xstyle={sessionStyles.prCardBody}>
                  <div {...stylex.props(sessionStyles.prHealthRow)}>
                    {pr.checks && (
                      <button
                        type="button"
                        {...stylex.props(sessionStyles.prSignal, sessionStyles.prSignalBtn, checksToneStyle)}
                        data-tone={pr.checks.failed > 0 ? "danger" : pr.checks.pending > 0 ? "warning" : "success"}
                        onClick={() => setChecksOpen((v) => !v)}
                        aria-expanded={checksOpen}
                      >
                        <span
                          {...stylex.props(sessionStyles.prSignalDot, pr.checks.pending > 0 && sessionStyles.prSignalDotLive)}
                          data-live={pr.checks.pending > 0 ? "" : undefined}
                          aria-hidden="true"
                        />
                        <span>
                          {pr.checks.failed > 0
                            ? t("session.checksFailed", { count: pr.checks.failed })
                            : pr.checks.pending > 0
                              ? t("session.checksPending", { count: pr.checks.pending })
                              : t("session.checksPassed", { count: pr.checks.passed })}
                        </span>
                        <Icon
                          icon={IconChevronDownMedium}
                          size={11}
                          className={stylex.props(sessionStyles.prSignalChev, checksOpen && sessionStyles.prSignalChevOpen).className}
                        />
                      </button>
                    )}
                    {pr.reviewDecision === "APPROVED" && (
                      <span {...stylex.props(sessionStyles.prSignal, sessionStyles.toneSuccess)} data-tone="success">
                        {t("session.reviewApproved")}
                      </span>
                    )}
                    {pr.reviewDecision === "CHANGES_REQUESTED" && (
                      <span {...stylex.props(sessionStyles.prSignal, sessionStyles.toneWarning)} data-tone="warning">
                        {t("session.reviewChangesRequested")}
                      </span>
                    )}
                    {pr.mergeable === "CONFLICTING" && (
                      <span {...stylex.props(sessionStyles.prSignal, sessionStyles.toneDanger)} data-tone="danger">
                        {t("session.mergeConflict")}
                      </span>
                    )}
                    {(pr.commentCount ?? 0) > 0 && (
                      <span {...stylex.props(sessionStyles.prSignal)}>{t("session.prComments", { count: pr.commentCount! })}</span>
                    )}
                  </div>
                  {checksOpen && pr.checks && (
                    <ul {...stylex.props(sessionStyles.prChecksList)}>
                      {pr.checks.items.map((chk, idx) => (
                        <li key={`${chk.name}-${idx}`} {...stylex.props(sessionStyles.prChecksItem)} data-status={chk.status}>
                          <Icon
                            icon={chk.status === "pass" ? IconCheckCircle2 : chk.status === "fail" ? IconExclamationTriangle : IconClock}
                            size={13}
                            className={
                              stylex.props(
                                sessionStyles.prChecksIcon,
                                chk.status === "pass" && sessionStyles.toneSuccess,
                                chk.status === "fail" && sessionStyles.toneDanger,
                                chk.status === "pending" && sessionStyles.toneWarning,
                              ).className
                            }
                          />
                          {chk.url ? (
                            <a {...stylex.props(sessionStyles.prChecksLink)} href={chk.url} target="_blank" rel="noreferrer" title={chk.name}>
                              {chk.name}
                            </a>
                          ) : (
                            <span {...stylex.props(sessionStyles.prChecksName)} title={chk.name}>
                              {chk.name}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              )}
              {pr.state === "OPEN" && (
                <div {...stylex.props(sessionStyles.prFollowRow)}>
                  <Switch
                    size="sm"
                    placement="end"
                    label={t("session.prFollow")}
                    description={t("session.prFollowHint")}
                    checked={followOn}
                    disabled={controlsDisabled}
                    onCheckedChange={(next) => void toggleFollow(next)}
                  />
                </div>
              )}
              {hasPrActions && (
                <CardFooter xstyle={sessionStyles.prCardFoot}>
                  {canMergePr && (
                    <Button size="sm" variant="primary" disabled={controlsDisabled} onClick={onOpenMerge}>
                      {t("session.mergePr")}
                    </Button>
                  )}
                  {pr.state === "MERGED" && (
                    <Button size="sm" variant="primary" disabled={controlsDisabled} onClick={onOpenArchive}>
                      {isTask ? t("tasks.markDone") : t("session.archiveMerged")}
                    </Button>
                  )}
                  {pr.state === "OPEN" && pr.mergeable === "CONFLICTING" && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={controlsDisabled}
                      onClick={() => onSendPrompt(buildResolveConflictsPrompt(pr, data?.base, data))}
                    >
                      {t("session.resolveConflicts")}
                    </Button>
                  )}
                  {pr.state === "OPEN" && (pr.checks?.failed ?? 0) > 0 && (
                    <Button size="sm" variant="secondary" disabled={controlsDisabled} onClick={() => onSendPrompt(buildFixCiPrompt(pr, data))}>
                      {t("session.fixCi")}
                    </Button>
                  )}
                  {pr.state === "OPEN" && (pr.reviewDecision === "CHANGES_REQUESTED" || (pr.commentCount ?? 0) > 0) && (
                    <Button size="sm" variant="secondary" disabled={controlsDisabled} onClick={() => onSendPrompt(buildReviewFeedbackPrompt(pr, data))}>
                      {t("session.addressReviews")}
                    </Button>
                  )}
                </CardFooter>
              )}
            </Card>
          ) : (
            <Card xstyle={[sessionStyles.branchCard, sessionStyles.prCard]}>
              <CardHeader
                xstyle={sessionStyles.prCardEmptyHead}
                icon={<Icon icon={IconPullRequest} size={15} />}
                title={<span {...stylex.props(sessionStyles.prCardEmptyTitle)}>{t("session.noPr")}</span>}
                description={
                  aheadCount > 0
                    ? t("session.ahead", { count: aheadCount })
                    : (git.dirty ?? 0) > 0
                      ? t("session.uncommittedChanges", { count: git.dirty! })
                      : undefined
                }
                action={
                  canOpenPr ? (
                    <Button size="sm" variant="secondary" disabled={controlsDisabled} onClick={() => onSendPrompt(buildPrPrompt(data))}>
                      {t("session.commitAndPr")}
                    </Button>
                  ) : undefined
                }
              />
            </Card>
          )}
        </section>
      )}

      {trailCommits.length > 0 && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          <div {...stylex.props(sessionStyles.inspectorLabel)}>
            <Icon icon={IconCommits} size={13} />
            <span>{t("session.tabCommits")}</span>
            <span {...stylex.props(sessionStyles.inspectorCount)}>{trailCommits.length}</span>
          </div>
          <Card xstyle={[sessionStyles.branchCard, sessionStyles.branchCardCommits]}>
            <CommitTrail commits={trailCommits} />
          </Card>
        </section>
      )}

      <section {...stylex.props(sessionStyles.inspectorSection)}>
        <div {...stylex.props(sessionStyles.inspectorLabel)}>
          <Icon icon={IconBranch} size={13} />
          <span>{t("session.workspace")}</span>
        </div>
        {!data && loading ? (
          <Card xstyle={[sessionStyles.branchCard, sessionStyles.branchCardKv]}>
            {/* The rows the card will have: a name on the left, its value on the right. */}
            <Loading label={t("chat.loading")}>
              {[96, 120, 140].map((w, i) => (
                <div key={w} {...stylex.props(sessionStyles.inspectorRow, i > 0 && sessionStyles.inspectorRowBorder)}>
                  <Skeleton width={44} height={10} line />
                  <Skeleton width={w} height={12} line />
                </div>
              ))}
            </Loading>
          </Card>
        ) : (
          <Card xstyle={[sessionStyles.branchCard, sessionStyles.branchCardKv]}>
            {branch && (
              <div {...stylex.props(rowHoverMarker, sessionStyles.inspectorRow)}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.branch")}</span>
                <span {...stylex.props(sessionStyles.inspectorVal)} title={branch}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{branch}</span>
                  <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                    <CopyButton value={branch} label={t("session.copyBranch")} />
                  </span>
                </span>
              </div>
            )}
            {data?.base && (
              <div {...stylex.props(rowHoverMarker, sessionStyles.inspectorRow, Boolean(branch) && sessionStyles.inspectorRowBorder)}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.base")}</span>
                <span {...stylex.props(sessionStyles.inspectorVal)} title={data.base}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{data.base}</span>
                  {(aheadCount > 0 || behindCount > 0) && (
                    <span {...stylex.props(sharedStyles.mono, sessionStyles.kvDelta)}>
                      {aheadCount > 0 && <span title={t("session.ahead", { count: aheadCount })}>↑{aheadCount}</span>}
                      {behindCount > 0 && (
                        <span {...stylex.props(sessionStyles.kvDeltaBehind)} title={t("session.behind", { count: behindCount })}>
                          ↓{behindCount}
                        </span>
                      )}
                    </span>
                  )}
                  {data.worktree && (
                    <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                      <Tooltip content={t("session.syncBase")} side="top">
                        <IconButton
                          icon={<Icon icon={IconArrowRotateClockwise} size={14} className={stylex.props(syncingBase && sessionStyles.spinIcon).className} />}
                          size="sm"
                          label={t("session.syncBase")}
                          title=""
                          disabled={controlsDisabled || syncingBase}
                          onClick={() => void syncBase()}
                        />
                      </Tooltip>
                    </span>
                  )}
                </span>
              </div>
            )}
            <div {...stylex.props(rowHoverMarker, sessionStyles.inspectorRow, Boolean(branch || data?.base) && sessionStyles.inspectorRowBorder)}>
              <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.path")}</span>
              <span {...stylex.props(sessionStyles.inspectorVal)} title={activePath}>
                <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{activePath ? shortHome(activePath) : "—"}</span>
                {activePath && (
                  <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                    {isLocal && (
                      <Tooltip content={t("media.revealInFinder")} side="top">
                        <IconButton
                          icon={IconFolderOpen}
                          size="sm"
                          label={t("media.revealInFinder")}
                          title=""
                          onClick={() => {
                            void client.revealInFinder(activePath).then((ok) => {
                              if (!ok) toast.error(t("media.openInAppFailed"));
                            });
                          }}
                        />
                      </Tooltip>
                    )}
                    <CopyButton value={activePath} label={t("session.copyPath")} />
                  </span>
                )}
              </span>
            </div>
            {data?.port && showsPorts(data) && (
              <div {...stylex.props(rowHoverMarker, sessionStyles.inspectorRow, sessionStyles.inspectorRowBorder)}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.ports")}</span>
                <span {...stylex.props(sessionStyles.inspectorVal)} title={t("session.portsHint")}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>
                    {data.port}–{data.port + (data.portSpan ?? 10) - 1}
                  </span>
                  <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                    <CopyButton value={String(data.port)} label={t("session.copyPort")} />
                  </span>
                </span>
              </div>
            )}
            {!isLocal && sshCmd && (
              <div {...stylex.props(rowHoverMarker, sessionStyles.inspectorRow, sessionStyles.inspectorRowBorder)}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>SSH</span>
                <span {...stylex.props(sessionStyles.inspectorVal)} title={sshCmd}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{serverHost}</span>
                  <span {...stylex.props(sessionStyles.inspectorValIcons)}>
                    <CopyButton value={sshCmd} label={t("session.copySsh")} />
                  </span>
                </span>
              </div>
            )}
            {git?.lastCommit && trailCommits.length === 0 && (
              <div {...stylex.props(sessionStyles.inspectorRow, sessionStyles.inspectorRowTop, sessionStyles.inspectorRowBorder)}>
                <span {...stylex.props(sessionStyles.inspectorKey)}>{t("session.lastCommit")}</span>
                <span {...stylex.props(sessionStyles.inspectorVal, sessionStyles.inspectorValCommit)} title={git.lastCommit}>
                  {git.head && <code {...stylex.props(sessionStyles.commitHashChip)}>{git.head}</code>}
                  <span {...stylex.props(sessionStyles.clamp)}>{git.lastCommit}</span>
                </span>
              </div>
            )}
          </Card>
        )}
        {failed && <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{t("session.loadFailed")}</p>}
      </section>

      {(data?.availableRepos?.length ?? 0) > 0 && info.setup === "ready" && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          <div {...stylex.props(sessionStyles.inspectorLabel)}>
            <Icon icon={IconBranch} size={13} />
            <span>{t("session.otherRepos")}</span>
          </div>
          <Card xstyle={[sessionStyles.branchCard, sessionStyles.branchCardKv]}>
            {data!.availableRepos!.map((item, idx) => (
              <div key={item.repo} {...stylex.props(sessionStyles.inspectorRow, idx > 0 && sessionStyles.inspectorRowBorder)} title={item.repo}>
                <div {...stylex.props(sessionStyles.inspectorRepo)}>
                  <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{item.name}</span>
                  {item.base && <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorRepoBase)}>{item.base}</span>}
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  xstyle={sessionStyles.inspectorRowAction}
                  loading={addingRepo === item.repo}
                  disabled={addingRepo !== null}
                  onClick={() => void addWorktree(item.repo, item.base)}
                >
                  {t("session.addWorktree")}
                </Button>
              </div>
            ))}
          </Card>
        </section>
      )}

      {standaloneExtraDirs.length > 0 && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          <div {...stylex.props(sessionStyles.inspectorLabel)}>
            <Icon icon={IconFolderOpen} size={13} />
            <span>{t("session.extraDirs")}</span>
          </div>
          <Card xstyle={[sessionStyles.branchCard, sessionStyles.branchCardKv]}>
            {standaloneExtraDirs.map((dir, idx) => (
              <div key={dir} {...stylex.props(sessionStyles.inspectorRow, idx > 0 && sessionStyles.inspectorRowBorder)} title={dir}>
                <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorValText)}>{shortHome(dir)}</span>
              </div>
            ))}
          </Card>
        </section>
      )}

      {data?.setupLog && (
        <section {...stylex.props(sessionStyles.inspectorSection)}>
          <Card xstyle={[sessionStyles.branchCard, sessionStyles.branchCardKv]}>
            <button type="button" {...stylex.props(sessionStyles.inspectorDisclosure)} aria-expanded={setupLogOpen} onClick={() => setSetupLogOpen((v) => !v)}>
              <span {...stylex.props(sessionStyles.inspectorDisclosureTitle)}>
                <Icon icon={IconFileText} size={13} />
                <span>{t("session.setupLog")}</span>
                <span {...stylex.props(sharedStyles.mono, sessionStyles.inspectorMuted)}>prepare.log</span>
              </span>
              <Icon
                icon={IconChevronDownMedium}
                size={13}
                className={stylex.props(sessionStyles.inspectorDisclosureChev, setupLogOpen && sessionStyles.inspectorDisclosureChevOpen).className}
              />
            </button>
            {setupLogOpen && (
              <div {...stylex.props(sessionStyles.inspectorDisclosureBody)}>
                <TerminalLog filename="prepare.log" code={data.setupLog} />
              </div>
            )}
          </Card>
        </section>
      )}
    </>
  );
});
