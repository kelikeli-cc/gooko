// Shared Smart Archive Dialog with live pre-check (PR state, dirty files, processes left running, runner status, branch deletion).
// Used by both ConversationPage header/PR card and Sidebar right-click context menu.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Dialog } from "@/components/ui/Dialog";
import { Spinner } from "@/components/ui/Spinner";
import { sharedStyles } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import type { GookoClient, SessionArchivePreview } from "../client.ts";
import { useT } from "../i18n.ts";

export interface ArchiveSessionDialogProps {
  client: GookoClient;
  conversationId: string | null;
  onClose: () => void;
  onArchived: (conversationId: string, kept?: string) => void;
  /** The session is archived because its task is removed: the task goes with it, in one request. */
  removeTask?: string;
}

export function ArchiveSessionDialog({ client, conversationId, onClose, onArchived, removeTask }: ArchiveSessionDialogProps) {
  const t = useT();
  const [preview, setPreview] = useState<SessionArchivePreview>();
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [deleteLocalBranch, setDeleteLocalBranch] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const reqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const seq = ++reqRef.current;
    if (!conversationId) {
      setPreview(undefined);
      setPreviewLoading(false);
      setPreviewError("");
      setDeleteLocalBranch(false);
      return;
    }
    setPreviewError("");
    setPreview(undefined);
    setPreviewLoading(true);
    setDeleteLocalBranch(false);
    void client
      .request<SessionArchivePreview>("session_archive_preview", { conversation: conversationId })
      .then((res) => {
        if (!mountedRef.current || seq !== reqRef.current) return;
        setPreview(res);
        setDeleteLocalBranch(Boolean(res.prState === "MERGED" && res.canDeleteBranch));
      })
      .catch((reason) => {
        if (!mountedRef.current || seq !== reqRef.current) return;
        setPreviewError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (mountedRef.current && seq === reqRef.current) setPreviewLoading(false);
      });
  }, [client, conversationId]);

  const confirmArchive = async () => {
    if (!conversationId || archiving || previewLoading) return;
    const targetId = conversationId;
    setArchiving(true);
    setArchiveError("");
    try {
      if (removeTask) {
        const answer = await client.request<{ note?: string }>("task_archive", { id: removeTask, deleteBranch: deleteLocalBranch }, undefined, 150_000);
        if (!mountedRef.current) return;
        onClose();
        onArchived(targetId, answer.note);
        return;
      }
      const answer = await client.request<{ note: string; kept: boolean; scriptFailed?: boolean }>(
        "archive_session",
        { conversation: targetId, deleteBranch: deleteLocalBranch },
        undefined,
        150_000,
      );
      if (!mountedRef.current) return;
      onClose();
      onArchived(targetId, answer.kept || answer.scriptFailed ? answer.note : undefined);
    } catch (reason) {
      if (mountedRef.current) setArchiveError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current) setArchiving(false);
    }
  };

  const prStateLabel = (state: string) => {
    if (state === "MERGED") return t("session.prMerged");
    if (state === "OPEN") return t("session.prOpen");
    if (state === "CLOSED") return t("session.prClosed");
    return state;
  };

  // What archiving will do, in one quiet line; what keeps the worktree, in one line of its own.
  const facts = preview
    ? [
        preview.prState ? t("session.archivePr", { state: prStateLabel(preview.prState) }) : undefined,
        preview.worktree && preview.dirty === 0 ? t("session.archiveClean") : undefined,
        preview.runnerRunning ? t("session.runnerStopOnArchive") : undefined,
      ].filter((fact): fact is string => Boolean(fact))
    : [];
  const keptBecause = preview
    ? [
        preview.dirty > 0 ? t("session.archiveDirty", { count: preview.dirty }) : undefined,
        preview.runningProcesses > 0 ? t("session.archiveProcs", { count: preview.runningProcesses }) : undefined,
        preview.usedBy ? t("session.archiveUsed", { who: preview.usedBy }) : undefined,
      ].filter((reason): reason is string => Boolean(reason))
    : [];

  if (!conversationId) return null;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !archiving && onClose()}
      title={removeTask ? t("tasks.removeTitle") : t("session.archiveTitle")}
      description={removeTask ? t("tasks.removeBody") : t("session.archiveBody")}
      size="sm"
      closeLabel={t("common.close")}
      error={archiveError}
      footer={
        <>
          <Button variant="secondary" disabled={archiving} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="destructive" loading={archiving} disabled={previewLoading} onClick={() => void confirmArchive()}>
            {removeTask ? t("tasks.remove") : t("session.archive")}
          </Button>
        </>
      }
    >
      <div {...stylex.props(styles.body)}>
        {previewLoading ? (
          <div {...stylex.props(styles.checks)} role="status">
            <Spinner size={14} />
            <span {...stylex.props(sharedStyles.note)}>{t("session.archiveChecking")}</span>
          </div>
        ) : previewError ? (
          <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{t("session.archivePreviewFailed", { error: previewError })}</p>
        ) : preview ? (
          <>
            {facts.length > 0 && <p {...stylex.props(styles.facts)}>{facts.join(" · ")}</p>}
            {keptBecause.length > 0 && (
              <p {...stylex.props(styles.facts, styles.kept)}>{t("session.archiveKept", { reasons: keptBecause.join(t("session.archiveKeptJoin")) })}</p>
            )}
            {preview.worktree && preview.branch && (
              <Checkbox
                checked={deleteLocalBranch}
                disabled={!preview.canDeleteBranch}
                onCheckedChange={(next) => setDeleteLocalBranch(next)}
                label={t("session.archiveDeleteBranch", { branch: preview.branch })}
              />
            )}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

const styles = stylex.create({
  body: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
  checks: {
    display: "flex",
    gap: 6,
    alignItems: "center",
  },
  facts: {
    margin: 0,
    fontSize: 13,
    lineHeight: 1.5,
    color: colors.muted,
  },
  kept: {
    color: colors.warn,
  },
});
