// Renames a session (Codex lets a thread be renamed too); Gooko's and the assistants' names live in their own settings.
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TextField } from "@/components/ui/TextField";
import type { ConversationInfo, GookoClient } from "../client.ts";
import { useT } from "../i18n.ts";

export function RenameSessionDialog({
  client,
  session,
  onClose,
}: {
  readonly client: GookoClient;
  readonly session?: ConversationInfo;
  readonly onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setName(session?.title ?? "");
    setError("");
  }, [session]);

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!session || !name.trim() || busy) return;
    if (name.trim() === session.title) return onClose();
    setBusy(true);
    setError("");
    try {
      await client.request("rename_session", { conversation: session.id, title: name });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const isTask = Boolean(session && client.tasks.some((item) => item.sessionId === session.id));
  const titleKey = isTask ? "tasks.renameTitle" : "session.renameTitle";

  return (
    <Dialog
      open={Boolean(session)}
      onOpenChange={(open) => !open && onClose()}
      title={t(titleKey)}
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
        <TextField aria-label={t(titleKey)} value={name} maxLength={80} autoFocus onChange={(event) => setName(event.target.value)} />
      </form>
    </Dialog>
  );
}
