// Renames a task, which is its conversation too; Gooko's and the assistants' names live in their own settings.
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TextField } from "@/components/ui/TextField";
import type { GookoClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { queryClient } from "../../queryClient.ts";

export function RenameTaskDialog({
  client,
  task,
  onClose,
}: {
  readonly client: GookoClient;
  /** The task renamed, as it is called now; none closes the dialog. */
  readonly task?: { readonly id: string; readonly title: string };
  readonly onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (task) setName(task.title);
    setError("");
  }, [task]);

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!task || !name.trim() || busy) return;
    if (name.trim() === task.title) return onClose();
    setBusy(true);
    setError("");
    try {
      await client.renameTask(task.id, name.trim());
      // An older finished one is only on the pages the Done list asked for.
      void queryClient.invalidateQueries({ queryKey: ["task-history"] });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={Boolean(task)}
      onOpenChange={(open) => !open && onClose()}
      title={t("tasks.renameTitle")}
      size="sm"
      error={error}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button loading={busy} disabled={!name.trim()} onClick={() => void save()}>
            {t("settings.save")}
          </Button>
        </>
      }
    >
      <form onSubmit={(event) => void save(event)}>
        <TextField aria-label={t("tasks.renameTitle")} value={name} maxLength={80} autoFocus onChange={(event) => setName(event.target.value)} />
      </form>
    </Dialog>
  );
}
