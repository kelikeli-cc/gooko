// A new assistant: name, look, what it is good at and personality. Changed later in the panel beside its chat
// (assistant/AssistantPanel.tsx); its model is chosen in the chat.
import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TextArea } from "@/components/ui/TextArea";
import { TextField } from "@/components/ui/TextField";
import { sharedStyles } from "@/theme/shared.styles";
import type { AssistantColor } from "../../../../src/shared/assistant-color.ts";
import type { AssistantInfo, GookoClient } from "../client.ts";
import { type AvatarDraft, avatarForSave } from "../components/AvatarPicker.tsx";
import { useT } from "../i18n.ts";
import { homeIdOf } from "../navigation.ts";
import { AssistantLookPicker } from "./AssistantLookPicker.tsx";

export interface AssistantDialogProps {
  client: GookoClient;
  onClose: () => void;
  onCreated: (assistant: AssistantInfo) => void;
}

export function AssistantDialog({ client, onClose, onCreated }: AssistantDialogProps) {
  const t = useT();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [avatar, setAvatar] = useState<AvatarDraft>();
  const [color, setColor] = useState<AssistantColor>();
  const [soul, setSoul] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const trimmedName = name.trim();
    if (!trimmedName || saving) return;
    setError("");
    setSaving(true);
    try {
      const res = await client.request("assistants.save", {
        name: trimmedName,
        description: description.trim(),
        // It has no conversation yet: its picture goes up with its person's Gooko's uploads.
        ...(avatar ? { avatar: await avatarForSave(client, homeIdOf(client.conversations), avatar) } : {}),
        ...(color ? { color } : {}),
        soul,
      });
      onCreated(res.assistant);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  const isDirty = Boolean(name || description || avatar || color || soul);

  const onFormKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
      e.preventDefault();
      void save();
    }
  };

  return (
    <Dialog
      error={error}
      open
      closeOnBackdrop={!isDirty}
      onOpenChange={(open) => !open && !saving && onClose()}
      title={t("assistants.addTitle")}
      size="lg"
      closeLabel={t("common.close")}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={!name.trim()} loading={saving} onClick={() => void save()}>
            {t("settings.save")}
          </Button>
        </>
      }
    >
      <form {...stylex.props(sharedStyles.form)} onSubmit={(e) => e.preventDefault()} onKeyDown={onFormKeyDown}>
        <div {...stylex.props(styles.formRow)}>
          <AssistantLookPicker
            client={client}
            owner="assistant"
            name={name.trim()}
            seed={name.trim().toLowerCase() || "new"}
            current={undefined}
            value={avatar}
            onChange={setAvatar}
            conversationId={undefined}
            color={color}
            onColorChange={setColor}
          />
          <TextField
            id="asst-name"
            label={t("assistants.name")}
            xstyle={styles.formFieldGrow}
            data-autofocus=""
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("assistants.namePlaceholder")}
          />
        </div>

        <TextField
          id="asst-desc"
          label={t("assistants.description")}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t("assistants.descriptionPlaceholder")}
        />

        <TextArea
          id="asst-soul"
          label={t("assistants.soul")}
          hint={t("assistants.soulHint")}
          minRows={6}
          maxRows={14}
          value={soul}
          onChange={(e) => setSoul(e.target.value)}
          onSubmitShortcut={() => void save()}
          placeholder={t("assistants.soulPlaceholder")}
        />
      </form>
    </Dialog>
  );
}

const styles = stylex.create({
  formRow: {
    display: "flex",
    alignItems: "flex-end",
    gap: 12,
    flexWrap: "wrap",
  },
  formFieldGrow: {
    flex: 1,
    minWidth: 200,
  },
});
