// Adding or updating a saved secret (Settings → 密钥). Conversations ask for theirs themselves
// (request_secret, answered in the conversation's secret card).

import * as stylex from "@stylexjs/stylex";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TextField } from "@/components/ui/TextField";
import type { GookoClient, SecretsSnapshot } from "../../client.ts";
import { useT } from "../../i18n.ts";

export interface SecretInjectDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly client: GookoClient;
  /** Prefilled key name when updating an existing saved secret. */
  readonly initialName?: string;
  readonly initialLabel?: string;
  readonly lockName?: boolean;
  readonly onSaved?: (snapshot: SecretsSnapshot) => void;
}

export function SecretInjectDialog({ open, onOpenChange, client, initialName, initialLabel, lockName = false, onSaved }: SecretInjectDialogProps) {
  const t = useT();
  const [name, setName] = useState(initialName ?? "");
  const [label, setLabel] = useState(initialLabel ?? "");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!open) {
      setValue("");
      setError(undefined);
      return;
    }
    setName(initialName ?? "");
    setLabel(initialLabel ?? "");
    setValue("");
    setError(undefined);
  }, [open, initialName, initialLabel]);

  const handleSubmit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    const cleanName = name.trim();
    if (!cleanName) {
      setError(t("secrets.nameRequired"));
      return;
    }
    if (!value.trim()) {
      setError(t("secrets.valueRequired"));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const res = await client.submitSecret({
        name: cleanName,
        value,
        scope: "permanent",
        label: lockName ? label.trim() : label.trim() || undefined,
      });
      setValue("");
      onSaved?.(res.snapshot);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={lockName ? t("secrets.updateTitle") : t("secrets.addTitle")}
      description={t("secrets.neverInChatHint")}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={busy} disabled={!name.trim() || !value.trim()} onClick={() => void handleSubmit()}>
            {t("settings.save")}
          </Button>
        </>
      }
    >
      <form {...stylex.props(styles.body)} onSubmit={(e) => void handleSubmit(e)}>
        <TextField
          label={t("secrets.nameLabel")}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (error) setError(undefined);
          }}
          placeholder="API_KEY"
          disabled={busy || lockName}
          autoComplete="off"
          spellCheck={false}
          hint={t("secrets.nameHint")}
        />

        <TextField
          label={t("secrets.valueLabel")}
          type="password"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (error) setError(undefined);
          }}
          placeholder={t("secrets.valuePlaceholder")}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
          error={error}
        />

        <TextField
          label={t("secrets.labelField")}
          optional
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder={t("secrets.labelPlaceholder")}
          disabled={busy}
        />
      </form>
    </Dialog>
  );
}

const styles = stylex.create({
  body: {
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
});
