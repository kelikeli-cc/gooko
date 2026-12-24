// Create or edit a specialist assistant: name, avatar, description, SOUL.md persona, optional model and thinking level, and delete.
import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { AlertDialog, Dialog } from "@/components/ui/Dialog";
import { Select } from "@/components/ui/Select";
import { TextArea } from "@/components/ui/TextArea";
import { TextField } from "@/components/ui/TextField";
import { sharedStyles } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import type { AssistantInfo, GookoClient } from "../client.ts";
import { type AvatarDraft, avatarForSave, sameAvatar } from "../components/AvatarPicker.tsx";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { useT } from "../i18n.ts";
import { assistantThinkingOptions, type ModelChoices, thinkingFor } from "../models.ts";
import { homeIdOf } from "../navigation.ts";
import { AssistantLookPicker } from "./AssistantLookPicker.tsx";

export interface AssistantDialogProps {
  client: GookoClient;
  models: ModelChoices;
  editing?: AssistantInfo | null;
  onClose: () => void;
  onSaved: (assistant: AssistantInfo, created: boolean) => void;
  /** With the deleted assistant's conversation id. */
  onDeleted?: (conversationId: string) => void;
}

export function AssistantDialog({ client, models, editing, onClose, onSaved, onDeleted }: AssistantDialogProps) {
  const t = useT();
  const own = useGookoIdentity();
  const isEdit = Boolean(editing);
  const canDelete = Boolean(editing);
  const [name, setName] = useState(editing?.name ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [avatar, setAvatar] = useState<AvatarDraft>(editing?.avatar);
  const [color, setColor] = useState(editing?.color);
  const [soul, setSoul] = useState(editing?.soul ?? "");
  const [model, setModel] = useState(editing?.model ?? "");
  const [thinking, setThinking] = useState(editing?.thinking ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // What it uses without a model of its own: Models → Assistants, else the default model.
  const defaultModelId = models.assistantFallback ?? models.fallback;
  const defaultModelName = useMemo(() => {
    const found = models.models.find((m) => m.id === defaultModelId);
    return found?.name ?? defaultModelId?.split("/").pop();
  }, [models.models, defaultModelId]);

  const modelOptions = useMemo(
    () => [
      { value: "", label: defaultModelName ? t("assistants.modelDefaultNamed", { model: defaultModelName }) : t("assistants.modelDefault") },
      ...models.models.map((m) => ({ value: m.id, label: m.name, icon: m.icon })),
      ...(model && !models.models.some((m) => m.id === model) ? [{ value: model, label: model }] : []),
    ],
    [models.models, model, defaultModelName, t],
  );

  const modelOf = (own: string) => models.models.find((m) => m.id === (own || defaultModelId));
  const thinkingLevels = assistantThinkingOptions(modelOf(model), thinking, models.assistantThinking, t);
  const chooseModel = (next: string) => {
    setModel(next);
    // A level the new model does not take goes back to the default.
    setThinking(thinkingFor(modelOf(next), thinking));
  };

  const save = async () => {
    const trimmedName = name.trim();
    if (!trimmedName || saving || deleting) return;
    setError("");
    setSaving(true);
    try {
      // A new assistant has no conversation yet: its picture goes up with its person's Gooko's uploads.
      const avatarChanged = !sameAvatar(avatar, editing?.avatar);
      const uploadTo = editing?.conversationId ?? homeIdOf(client.conversations);
      const res = await client.request<{ assistant: AssistantInfo }>("save_assistant", {
        ...(editing ? { id: editing.id } : {}),
        name: trimmedName,
        description: description.trim(),
        ...(avatarChanged ? { avatar: await avatarForSave(client, uploadTo, avatar) } : {}),
        ...(color !== editing?.color ? { color: color ?? null } : {}),
        soul,
        model,
        thinking,
      });
      onSaved(res.assistant, !isEdit);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!editing || !canDelete || saving || deleting) return;
    setError("");
    setDeleting(true);
    try {
      await client.request("delete_assistant", { id: editing.id });
      setConfirmDelete(false);
      onDeleted?.(editing.conversationId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const busy = saving || deleting;
  const isDirty =
    name !== (editing?.name ?? "") ||
    description !== (editing?.description ?? "") ||
    !sameAvatar(avatar, editing?.avatar) ||
    color !== editing?.color ||
    soul !== (editing?.soul ?? "") ||
    model !== (editing?.model ?? "") ||
    thinking !== (editing?.thinking ?? "");

  const onFormKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault();
      void save();
    }
  };

  return (
    <>
      <Dialog
        error={error}
        open
        closeOnBackdrop={!isDirty}
        onOpenChange={(open) => !open && !busy && onClose()}
        title={editing ? t("assistants.editTitle", { name: editing.name }) : t("assistants.addTitle")}
        size="lg"
        closeLabel={t("common.close")}
        footer={
          <div {...stylex.props(styles.footer)}>
            <div {...stylex.props(styles.footerGroup)}>
              {canDelete && (
                <Button variant="destructive" disabled={busy} onClick={() => setConfirmDelete(true)}>
                  {t("assistants.delete")}
                </Button>
              )}
            </div>
            <div {...stylex.props(styles.footerGroup)}>
              <Button variant="secondary" disabled={busy} onClick={onClose}>
                {t("common.cancel")}
              </Button>
              <Button variant="primary" disabled={!name.trim() || deleting} loading={saving} onClick={() => void save()}>
                {t("settings.save")}
              </Button>
            </div>
          </div>
        }
      >
        <form {...stylex.props(sharedStyles.form)} onSubmit={(e) => e.preventDefault()} onKeyDown={onFormKeyDown}>
          <div {...stylex.props(styles.formRow)}>
            <AssistantLookPicker
              client={client}
              name={name.trim()}
              seed={editing?.id ?? (name.trim().toLowerCase() || "new")}
              current={editing?.avatar}
              value={avatar}
              onChange={setAvatar}
              conversationId={editing?.conversationId}
              color={color}
              onColorChange={setColor}
            />
            <div {...stylex.props(styles.formField, styles.formFieldGrow)}>
              <label {...stylex.props(styles.fieldLabel)} htmlFor="asst-name">
                {t("assistants.name")}
              </label>
              <TextField
                id="asst-name"
                data-autofocus={!isEdit ? "" : undefined}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("assistants.namePlaceholder")}
              />
            </div>
          </div>

          <div {...stylex.props(styles.formRow)}>
            <div {...stylex.props(styles.formField, styles.formFieldGrow)}>
              <span {...stylex.props(styles.fieldLabel)}>{t("assistants.model")}</span>
              <Select aria-label={t("assistants.model")} value={model} options={modelOptions} onChange={chooseModel} />
            </div>
            {thinkingLevels.length > 0 && (
              <div {...stylex.props(styles.formField, styles.formFieldGrow)}>
                <span {...stylex.props(styles.fieldLabel)}>{t("settings.defaultThinking")}</span>
                <Select aria-label={t("settings.defaultThinking")} value={thinking} options={thinkingLevels} onChange={setThinking} />
              </div>
            )}
          </div>

          <div {...stylex.props(styles.formField)}>
            <label {...stylex.props(styles.fieldLabel)} htmlFor="asst-desc">
              {t("assistants.description")}
            </label>
            <TextField
              id="asst-desc"
              data-autofocus={isEdit ? "" : undefined}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("assistants.descriptionPlaceholder")}
            />
          </div>

          <div {...stylex.props(styles.formField)}>
            <label {...stylex.props(styles.fieldLabel)} htmlFor="asst-soul">
              {t("assistants.soul")}
            </label>
            <TextArea
              id="asst-soul"
              minRows={6}
              maxRows={14}
              value={soul}
              onChange={(e) => setSoul(e.target.value)}
              onSubmitShortcut={() => void save()}
              placeholder={t("assistants.soulPlaceholder")}
            />
            <small {...stylex.props(styles.fieldHint)}>{t("assistants.soulHint")}</small>
          </div>
        </form>
      </Dialog>
      {editing && (
        <AlertDialog
          open={confirmDelete}
          onOpenChange={(open) => !open && !deleting && setConfirmDelete(false)}
          danger
          title={t("assistants.deleteTitle", { name: editing.name })}
          description={t("assistants.deleteBody", { name: own.name })}
          confirmLabel={t("assistants.deleteConfirm")}
          cancelLabel={t("common.cancel")}
          onConfirm={remove}
        />
      )}
    </>
  );
}

const styles = stylex.create({
  footer: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    width: "100%",
  },
  footerGroup: {
    display: "inline-flex",
    alignItems: "center",
    gap: 8,
  },
  formRow: {
    display: "flex",
    alignItems: "flex-end",
    gap: 14,
    flexWrap: "wrap",
  },
  formField: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    minWidth: 0,
  },
  formFieldGrow: {
    flex: 1,
    minWidth: 200,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: 500,
    color: colors.strong,
  },
  fieldHint: {
    fontSize: 12,
    lineHeight: "17px",
    color: colors.muted,
  },
});
