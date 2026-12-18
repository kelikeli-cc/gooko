// Merge PR modal dialog with merge method, remote branch cleanup, and optional post-merge archive.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Dialog } from "@/components/ui/Dialog";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { toast } from "@/components/ui/Toaster";
import { sharedStyles } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import type { GookoClient, PrInfo } from "../../client.ts";
import { useT } from "../../i18n.ts";

export interface MergePrDialogProps {
  client: GookoClient;
  conversationId: string;
  workspace?: string;
  pr: PrInfo;
  onClose: () => void;
  onMerged: () => void;
  onArchived: (conversationId: string, kept?: string) => void;
  onMergingChange: (merging: boolean) => void;
}

export function MergePrDialog({ client, conversationId, workspace, pr, onClose, onMerged, onArchived, onMergingChange }: MergePrDialogProps) {
  const t = useT();
  // A session that is a task is put away by finishing the task: the checkbox says that.
  const isTask = client.tasks.some((item) => item.sessionId === conversationId && item.attention !== "done");
  const [mergeMethod, setMergeMethod] = useState<"squash" | "merge" | "rebase">("squash");
  const [mergeDeleteRemote, setMergeDeleteRemote] = useState(true);
  const [mergeAndArchive, setMergeAndArchive] = useState(false);
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState("");
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onMergingChange(false);
    };
  }, [onMergingChange]);

  const confirmMergePr = async () => {
    if (merging) return;
    const targetId = conversationId;
    setMerging(true);
    setError("");
    onMergingChange(true);
    try {
      await client.request(
        "session_merge_pr",
        { conversation: targetId, ...(workspace ? { workspace } : {}), method: mergeMethod, deleteBranch: mergeDeleteRemote },
        undefined,
        90_000,
      );
      toast.success(t("session.mergeSuccess"));
      if (mergeAndArchive) {
        try {
          // A session that is a task's stays: the task is done, and the server puts its session away once its pull
          // request is merged.
          const task = client.tasks.find((item) => item.sessionId === targetId && item.attention !== "done");
          if (task) await client.request("task_done", { id: task.id });
          else {
            const archived = await client.request<{ note: string; kept: boolean; scriptFailed?: boolean }>(
              "archive_session",
              { conversation: targetId, deleteBranch: true },
              undefined,
              150_000,
            );
            if (mountedRef.current) onClose();
            // Invoke workspace-level onArchived unconditionally: listChanged() may already have unmounted this page.
            onArchived(targetId, archived.kept || archived.scriptFailed ? archived.note : undefined);
            return;
          }
        } catch (archiveErr) {
          toast.error(archiveErr instanceof Error ? archiveErr.message : String(archiveErr));
        }
      }
      if (mountedRef.current) {
        onClose();
        onMerged();
      }
    } catch (reason) {
      if (mountedRef.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      onMergingChange(false);
      if (mountedRef.current) setMerging(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !merging && onClose()}
      title={t("session.mergePrTitle", { number: pr.number })}
      description={pr.title || pr.url}
      size="sm"
      closeLabel={t("common.close")}
      error={error}
      footer={
        <>
          <Button variant="secondary" disabled={merging} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={merging} disabled={pr.state !== "OPEN" || pr.mergeable === "CONFLICTING"} onClick={() => void confirmMergePr()}>
            {t("session.mergeConfirm")}
          </Button>
        </>
      }
    >
      <div {...stylex.props(styles.body)}>
        {pr.checks && (pr.checks.failed > 0 || pr.checks.pending > 0) && (
          <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>
            {pr.checks.failed > 0
              ? t("session.mergeChecksFailedWarn", { count: pr.checks.failed })
              : t("session.mergeChecksPendingWarn", { count: pr.checks.pending })}
          </p>
        )}
        {pr.mergeable === "CONFLICTING" && <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{t("session.mergeConflictWarn")}</p>}
        <div {...stylex.props(styles.field)}>
          <span {...stylex.props(styles.fieldLabel)}>{t("session.mergeMethod")}</span>
          <SegmentedControl<"squash" | "merge" | "rebase">
            variant="tray"
            size="sm"
            aria-label={t("session.mergeMethod")}
            value={mergeMethod}
            onChange={setMergeMethod}
            disabled={merging}
            options={[
              { value: "squash", label: "Squash" },
              { value: "merge", label: "Merge" },
              { value: "rebase", label: "Rebase" },
            ]}
          />
        </div>
        <Checkbox
          checked={mergeDeleteRemote}
          disabled={merging}
          onCheckedChange={(next) => setMergeDeleteRemote(next)}
          label={t("session.mergeDeleteRemote")}
        />
        <Checkbox
          checked={mergeAndArchive}
          disabled={merging}
          onCheckedChange={(next) => setMergeAndArchive(next)}
          label={isTask ? t("tasks.mergeAndDone") : t("session.mergeAndArchive")}
        />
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
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    minWidth: 0,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.strong,
  },
});
