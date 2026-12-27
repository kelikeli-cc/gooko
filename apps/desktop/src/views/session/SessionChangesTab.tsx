// Changes tab inside SessionDetails: working/branch diff scope switch, collapsible file tree, and inline DiffViewer.

import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChevronDownMedium, IconChevronTopMedium, IconExclamationTriangle, IconFileText, IconFolder1, IconFolderOpen } from "@/icons/central";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { sharedStyles } from "@/theme/shared.styles";
import type { ConversationInfo, GookoClient, SessionDiffFile, SessionDiffResponse } from "../../client.ts";
import { CopyButton } from "../../components/CopyButton.tsx";
import { DiffViewer } from "../../components/DiffViewer.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { FileTree, type TreeNode } from "./FileTree.tsx";
import { sessionStyles } from "./session.styles.ts";
import { fileTone } from "./sessionInfo.ts";

type DiffScope = "working" | "branch";

interface DirBuilder {
  name: string;
  path: string;
  dirs: Map<string, DirBuilder>;
  files: SessionDiffFile[];
}

function countFiles(dir: DirBuilder): number {
  let total = dir.files.length;
  for (const child of dir.dirs.values()) total += countFiles(child);
  return total;
}

/** Build the FileTree nodes with single-child folder chain collapsing (e.g. apps/desktop/src). */
function buildDiffFileTree(files: readonly SessionDiffFile[]): { nodes: TreeNode[]; folderIds: string[] } {
  const root: DirBuilder = { name: "", path: "", dirs: new Map(), files: [] };

  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    if (parts.length <= 1) {
      root.files.push(file);
      continue;
    }
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      let next = cur.dirs.get(seg);
      if (!next) {
        next = { name: seg, path: cur.path ? `${cur.path}/${seg}` : seg, dirs: new Map(), files: [] };
        cur.dirs.set(seg, next);
      }
      cur = next;
    }
    cur.files.push(file);
  }

  const folderIds: string[] = [];

  const toNodes = (dir: DirBuilder): TreeNode[] => {
    const dirEntries = [...dir.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    const fileEntries = [...dir.files].sort((a, b) => a.path.localeCompare(b.path));
    const out: TreeNode[] = [];

    for (let d of dirEntries) {
      let label = d.name;
      while (d.files.length === 0 && d.dirs.size === 1) {
        const only = d.dirs.values().next().value!;
        label = `${label}/${only.name}`;
        d = only;
      }
      const id = `dir:${d.path}`;
      folderIds.push(id);
      const total = countFiles(d);
      out.push({
        id,
        label,
        icon: <Icon icon={IconFolder1} />,
        openIcon: <Icon icon={IconFolderOpen} />,
        meta: total > 1 ? String(total) : undefined,
        children: toNodes(d),
      });
    }

    for (const file of fileEntries) {
      const name = file.path.replace(/\/+$/, "").split("/").pop() || file.path;
      const tone = fileTone(file.status);
      const toneStyle =
        tone === "add"
          ? sessionStyles.toneSuccess
          : tone === "del"
            ? sessionStyles.toneDanger
            : tone === "rename"
              ? sessionStyles.toneAccent
              : sessionStyles.toneWarning;
      out.push({
        id: file.path,
        label: name,
        icon: (
          <span {...stylex.props(sessionStyles.diffTreeStatus, toneStyle)} data-tone={tone}>
            {file.status}
          </span>
        ),
        meta:
          file.added > 0 || file.removed > 0 ? (
            <span {...stylex.props(sharedStyles.mono, sessionStyles.fileStat)}>
              {file.added > 0 && <span {...stylex.props(sessionStyles.diffTotalsAdd)}>+{file.added}</span>}
              {file.removed > 0 && <span {...stylex.props(sessionStyles.diffTotalsDel)}>-{file.removed}</span>}
            </span>
          ) : undefined,
      });
    }

    return out;
  };

  return { nodes: toNodes(root), folderIds };
}

export interface SessionChangesTabProps {
  client: GookoClient;
  conversationId: string;
  workspace?: string;
  setup: ConversationInfo["setup"];
  base?: string;
  dirty?: number;
  ahead?: number;
  /** Whether `base` and the counts were told yet. */
  infoKnown: boolean;
  refreshTick: number;
  loading: boolean;
}

export const SessionChangesTab = memo(function SessionChangesTab({
  client,
  conversationId,
  workspace,
  setup,
  base,
  dirty,
  ahead,
  infoKnown,
  refreshTick,
  loading,
}: SessionChangesTabProps) {
  const t = useT();
  // Worked out as it is drawn, not after: the panel is made anew for each conversation, and what it corrected in an
  // effect moved every time one was opened.
  // A clean working tree with commits ahead shows the branch, once, unless the person chose.
  const hasOnlyCommits = (dirty ?? 0) === 0 && (ahead ?? 0) > 0 && Boolean(base);
  const [diffScope, setDiffScope] = useState<DiffScope>(hasOnlyCommits ? "branch" : "working");
  const [scopeChosen, setScopeChosen] = useState(false);
  if (hasOnlyCommits && !scopeChosen && diffScope === "working") setDiffScope("branch");

  // The last answer shows while it is asked again, as the session's own facts do (useSessionInfo.ts).
  const queryClient = useQueryClient();
  const lastKey = useCallback((scope: DiffScope) => ["session-diff", conversationId, workspace ?? "", scope], [conversationId, workspace]);
  // By scope, so that an answer for the one just left has no part in the one shown.
  const [diffs, setDiffs] = useState<Partial<Record<DiffScope, SessionDiffResponse>>>(() => ({
    working: queryClient.getQueryData(lastKey("working")),
    branch: queryClient.getQueryData(lastKey("branch")),
  }));
  const [errors, setErrors] = useState<Partial<Record<DiffScope, string>>>({});
  const [picked, setPicked] = useState<Partial<Record<DiffScope, string>>>({});
  const activeDiff = diffs[diffScope];
  const diffError = errors[diffScope] ?? "";
  const selectedFile = picked[diffScope] ?? activeDiff?.selectedFile;
  const pickFile = (path: string) => {
    setPicked((prev) => ({ ...prev, [diffScope]: path }));
    loadDiff(diffScope, path, true);
  };
  const selectedFileRef = useRef(selectedFile);
  useLayoutEffect(() => {
    selectedFileRef.current = selectedFile;
  }, [selectedFile]);
  /** Folders are open until closed, new ones too. */
  const [closedDirs, setClosedDirs] = useState<readonly string[]>([]);
  const diffReqRef = useRef(0);
  const fullRefreshInFlightRef = useRef(false);

  const loadDiff = useCallback(
    (scope: DiffScope, file?: string, fileOnly = false) => {
      if (setup !== "ready") return;
      // Never let a fast fileOnly click suppress an in-flight full refresh (which would leave the file list stale).
      const effectiveFileOnly = fileOnly && !fullRefreshInFlightRef.current;
      const seq = ++diffReqRef.current;
      if (!effectiveFileOnly) fullRefreshInFlightRef.current = true;
      setErrors((prev) => ({ ...prev, [scope]: "" }));
      client
        .request("session_diff", {
          conversation: conversationId,
          ...(workspace ? { workspace } : {}),
          scope,
          ...(file ? { file } : {}),
          ...(effectiveFileOnly ? { fileOnly: true } : {}),
        })
        .then((res) => {
          if (seq !== diffReqRef.current) return;
          if (!effectiveFileOnly) fullRefreshInFlightRef.current = false;
          setDiffs((prev) => ({ ...prev, [scope]: res }));
          queryClient.setQueryData(lastKey(scope), res);
          setPicked((prev) => ({ ...prev, [scope]: res.selectedFile }));
        })
        .catch((reason) => {
          if (seq !== diffReqRef.current) return;
          if (!effectiveFileOnly) fullRefreshInFlightRef.current = false;
          setErrors((prev) => ({ ...prev, [scope]: reason instanceof Error ? reason.message : String(reason) }));
        });
    },
    [client, conversationId, workspace, setup, queryClient, lastKey],
  );

  // Fetch diff whenever Changes tab is visible (React <Activity> suspends this effect while hidden).
  // Including `loading` ensures a failed initial session_info (refreshTick === 0) still triggers diff load once loading settles.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshTick triggers refresh after turns & manual refresh
  useEffect(() => {
    if (setup !== "ready") return;
    if (loading) return;
    loadDiff(diffScope, selectedFileRef.current);
  }, [diffScope, setup, refreshTick, loading, loadDiff]);

  const fileTree = useMemo(() => buildDiffFileTree(activeDiff?.files ?? []), [activeDiff]);
  const expandedDirs = useMemo(() => fileTree.folderIds.filter((id) => !closedDirs.includes(id)), [fileTree, closedDirs]);

  const switchScope = (next: DiffScope) => {
    setScopeChosen(true);
    setDiffScope(next);
    setClosedDirs([]);
  };

  const activePatchMatches = Boolean(activeDiff && selectedFile && activeDiff.selectedFile === selectedFile);

  return (
    <div {...stylex.props(sessionStyles.changesPane)}>
      {base && (
        <div {...stylex.props(sessionStyles.changesHead)}>
          <SegmentedControl<DiffScope>
            variant="tray"
            size="sm"
            aria-label={t("session.diffScope")}
            value={diffScope}
            onChange={switchScope}
            options={[
              { value: "working", label: t("session.diffWorking") },
              { value: "branch", label: t("session.diffBranch") },
            ]}
          />
          {activeDiff && (activeDiff.totalAdded > 0 || activeDiff.totalRemoved > 0) && (
            <span {...stylex.props(sharedStyles.mono, sessionStyles.diffTotals)}>
              <span {...stylex.props(sessionStyles.diffTotalsAdd)}>+{activeDiff.totalAdded}</span>
              <span {...stylex.props(sessionStyles.diffTotalsDel)}>-{activeDiff.totalRemoved}</span>
            </span>
          )}
        </div>
      )}
      {/* The room of the row above, until it is known whether there is a branch to compare with. */}
      {!infoKnown && loading && (
        <div {...stylex.props(sessionStyles.changesHead)} aria-hidden="true">
          <Skeleton width={128} height={24} radius={8} />
        </div>
      )}

      {!activeDiff && !diffError && setup === "ready" ? (
        // A few files, one folder deep, then the start of a diff.
        <Loading label={t("chat.loading")} xstyle={sessionStyles.skeleton}>
          {[
            [0, 92],
            [14, 124],
            [14, 104],
            [0, 80],
          ].map(([indent, w], i) => (
            <span key={i} {...stylex.props(sessionStyles.skeletonTreeRow)} style={{ paddingLeft: indent }}>
              <Skeleton width={12} height={12} radius={3} />
              <Skeleton width={w} height={11} line />
            </span>
          ))}
          <Skeleton width="100%" height={120} radius={8} />
        </Loading>
      ) : diffError && !activeDiff ? (
        <EmptyState
          bare
          xstyle={sessionStyles.changesEmpty}
          icon={IconExclamationTriangle}
          title={t("session.diffLoadFailed")}
          text={diffError}
          action={
            <Button size="sm" variant="secondary" onClick={() => loadDiff(diffScope, selectedFileRef.current)}>
              {t("session.refresh")}
            </Button>
          }
        />
      ) : !activeDiff || activeDiff.files.length === 0 ? (
        <EmptyState
          bare
          xstyle={sessionStyles.changesEmpty}
          icon={IconFileText}
          title={diffScope === "branch" ? t("session.noBranchChanges") : t("session.noChanges")}
          text={diffScope === "working" && (ahead ?? 0) > 0 && base ? t("session.ahead", { count: ahead! }) : undefined}
          action={
            diffScope === "working" && (ahead ?? 0) > 0 && base ? (
              <Button size="sm" variant="secondary" onClick={() => switchScope("branch")}>
                {t("session.diffBranch")}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          {diffError && (
            <div {...stylex.props(sessionStyles.diffInlineError)} role="alert">
              <span {...stylex.props(sharedStyles.note, sharedStyles.noteError, sessionStyles.diffInlineErrorNote)}>{diffError}</span>
              <Button size="sm" variant="ghost" onClick={() => loadDiff(diffScope, selectedFileRef.current)}>
                {t("session.refresh")}
              </Button>
            </div>
          )}
          <Card xstyle={sessionStyles.diffTreeBox}>
            <ScrollArea maxHeight={216} fade aria-label={t("session.tabChanges")}>
              <FileTree
                aria-label={t("session.tabChanges")}
                items={fileTree.nodes}
                expanded={expandedDirs}
                onExpandedChange={(open) => setClosedDirs(fileTree.folderIds.filter((id) => !open.includes(id)))}
                selected={selectedFile ?? null}
                onSelect={(id, node) => {
                  if (node.children) return;
                  pickFile(id);
                }}
              />
            </ScrollArea>
          </Card>
          {selectedFile && (
            <div {...stylex.props(sessionStyles.diffSection)}>
              <div {...stylex.props(rowHoverMarker, sessionStyles.diffSectionHead)}>
                <span {...stylex.props(sharedStyles.mono, sessionStyles.diffSectionPath)} title={selectedFile}>
                  {selectedFile}
                </span>
                {activeDiff.files.length > 1 && (
                  <>
                    <Tooltip content={t("session.prevFile")} side="top">
                      <IconButton
                        icon={IconChevronTopMedium}
                        size="sm"
                        label={t("session.prevFile")}
                        title=""
                        onClick={() => {
                          const idx = activeDiff.files.findIndex((f) => f.path === selectedFile);
                          const prev = activeDiff.files[(idx - 1 + activeDiff.files.length) % activeDiff.files.length]!;
                          pickFile(prev.path);
                        }}
                      />
                    </Tooltip>
                    <Tooltip content={t("session.nextFile")} side="top">
                      <IconButton
                        icon={IconChevronDownMedium}
                        size="sm"
                        label={t("session.nextFile")}
                        title=""
                        onClick={() => {
                          const idx = activeDiff.files.findIndex((f) => f.path === selectedFile);
                          const next = activeDiff.files[(idx + 1) % activeDiff.files.length]!;
                          pickFile(next.path);
                        }}
                      />
                    </Tooltip>
                  </>
                )}
                <CopyButton value={selectedFile} label={t("session.copyPath")} />
              </div>
              {diffError && !activePatchMatches ? (
                <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{diffError}</p>
              ) : (
                <DiffViewer
                  file={selectedFile}
                  patch={activePatchMatches ? activeDiff.patch : undefined}
                  binary={activePatchMatches ? activeDiff.binary : undefined}
                  truncated={activePatchMatches ? activeDiff.truncated : undefined}
                  loading={!activePatchMatches}
                />
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
});
