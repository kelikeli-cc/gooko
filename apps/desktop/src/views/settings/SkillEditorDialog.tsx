// One skill, to add, change or (a built-in one, or a shared one for a member) read: who it is for, its name, when it is
// used, and what it says.
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { TextArea } from "@/components/ui/TextArea";
import { TextField } from "@/components/ui/TextField";
import { IconFolder1, IconTrashCan } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import type { GookoClient, ProjectInfo, SkillDetail, SkillScope } from "../../client.ts";
import { shortHome } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { errorText } from "./queries.ts";
import { SkillFileDrop } from "./SkillGrid.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { sharedScopeOffered } from "./settingsRules.ts";

export type EditableScope = Exclude<SkillScope, "builtin">;

const SCOPE_HINT = {
  assistant: "skills.hintAssistant",
  shared: "skills.hintShared",
  project: "skills.hintProject",
} as const;

export function SkillEditorDialog({
  client,
  projects,
  skill,
  initialScope,
  member,
  hasOthers,
  onClose,
  onSaved,
  onDelete,
}: {
  client: GookoClient;
  projects: readonly ProjectInfo[];
  /** The skill to change; a new one when there is none. */
  skill?: SkillDetail;
  initialScope: EditableScope;
  member: boolean;
  hasOthers: boolean;
  onClose: () => void;
  onSaved: (name: string) => Promise<void>;
  onDelete: () => void;
}) {
  const t = useT();
  const id = useId();
  const readOnly = skill !== undefined && !skill.editable;
  const [scope, setScope] = useState<EditableScope>(initialScope);
  const [project, setProject] = useState(skill?.project ?? projects[0]?.id ?? "");
  const [name, setName] = useState(skill?.name ?? "");
  const [description, setDescription] = useState(skill?.description ?? "");
  const [body, setBody] = useState(skill?.body ?? "");
  const [manualOnly, setManualOnly] = useState(skill?.disableModelInvocation ?? false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const complete = Boolean(name.trim() && description.trim() && body.trim());
  const changed =
    name !== (skill?.name ?? "") ||
    description !== (skill?.description ?? "") ||
    body !== (skill?.body ?? "") ||
    manualOnly !== (skill?.disableModelInvocation ?? false) ||
    scope !== initialScope;

  const save = async () => {
    if (saving || readOnly || !complete) return;
    if (scope === "project" && !project) {
      setError(t("skills.projectRequired"));
      return;
    }
    setError("");
    setSaving(true);
    try {
      await client.request("save_skill", {
        scope,
        ...(scope === "project" ? { project } : {}),
        name: name.trim(),
        description: description.trim(),
        body,
        disableModelInvocation: manualOnly,
        ...(skill ? { previousId: skill.id } : {}),
      });
      if (mounted.current) await onSaved(name.trim());
    } catch (reason) {
      if (mounted.current) setError(errorText(reason));
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const projectOptions = useMemo(() => projects.map((p) => ({ value: p.id, label: p.title, icon: <Icon icon={IconFolder1} size={14} /> })), [projects]);

  return (
    <Dialog
      error={error}
      open
      closeOnBackdrop={!changed}
      onOpenChange={(open) => !open && !saving && onClose()}
      title={readOnly ? t("skills.viewTitle", { name }) : skill ? t("skills.editTitle") : t("skills.addTitle")}
      description={skill ? shortHome(skill.filePath) : t("skills.dialogSub")}
      size="lg"
      closeLabel={t("common.close")}
      footer={
        readOnly ? (
          <Button variant="secondary" onClick={onClose}>
            {t("common.close")}
          </Button>
        ) : (
          <div {...stylex.props(styles.foot)}>
            {skill && (
              <Button variant="destructive" disabled={saving} icon={<Icon icon={IconTrashCan} size={14} />} onClick={onDelete}>
                {t("skills.delete")}
              </Button>
            )}
            <span {...stylex.props(styles.footEnd)}>
              <Button variant="secondary" disabled={saving} onClick={onClose}>
                {t("common.cancel")}
              </Button>
              <Button variant="primary" loading={saving} disabled={!complete} onClick={() => void save()}>
                {t("settings.save")}
              </Button>
            </span>
          </div>
        )
      }
    >
      <form
        {...stylex.props(sharedStyles.form)}
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
            e.preventDefault();
            void save();
          }
        }}
      >
        {skill?.problem && (
          <p role="status" {...stylex.props(settingsStyles.noteBox, styles.note)}>
            {t(skill.problem === "unreadable" ? "skills.problemUnreadable" : "skills.problemNoDescription")}
          </p>
        )}
        {!skill && (
          <SkillFileDrop
            title={t("skills.dropTitle")}
            onFile={(file) => {
              if (file.name) setName(file.name);
              if (file.description) setDescription(file.description);
              if (file.body) setBody(file.body);
              setManualOnly(file.disableModelInvocation);
            }}
          />
        )}

        {!readOnly && (
          <div {...stylex.props(styles.row)}>
            <div {...stylex.props(styles.field, styles.scope)}>
              <span {...stylex.props(styles.label)}>{t("skills.scope")}</span>
              <SegmentedControl<EditableScope>
                variant="tray"
                size="md"
                fullWidth
                aria-label={t("skills.scope")}
                value={scope}
                onChange={setScope}
                options={[
                  { value: "assistant" as const, label: t("skills.scopeAssistant") },
                  { value: "project" as const, label: t("skills.scopeProject"), disabled: projects.length === 0 },
                  { value: "shared" as const, label: t("skills.scopeShared") },
                ].filter((o) => o.value !== "shared" || (!member && sharedScopeOffered(hasOthers, initialScope)))}
              />
              <small {...stylex.props(styles.hint)}>{t(SCOPE_HINT[scope])}</small>
            </div>
            {scope === "project" && (
              <div {...stylex.props(styles.field, styles.project)}>
                <span {...stylex.props(styles.label)}>{t("skills.project")}</span>
                <Select aria-label={t("skills.project")} value={project} options={projectOptions} onChange={setProject} />
              </div>
            )}
          </div>
        )}

        <div {...stylex.props(styles.field)}>
          <label {...stylex.props(styles.label)} htmlFor={`${id}-name`}>
            {t("skills.name")}
          </label>
          <TextField
            id={`${id}-name`}
            data-autofocus={!readOnly ? "" : undefined}
            inputXstyle={sharedStyles.mono}
            value={name}
            disabled={readOnly}
            spellCheck={false}
            onChange={(e) => setName(e.target.value)}
            placeholder="weekly-release-check"
          />
          {!readOnly && <small {...stylex.props(styles.hint)}>{t("skills.nameHint")}</small>}
        </div>

        <div {...stylex.props(styles.field)}>
          <label {...stylex.props(styles.label)} htmlFor={`${id}-description`}>
            {t("skills.description")}
          </label>
          <TextField
            id={`${id}-description`}
            value={description}
            disabled={readOnly}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("skills.descriptionPlaceholder")}
          />
          {!readOnly && <small {...stylex.props(styles.hint)}>{t("skills.descriptionHint")}</small>}
        </div>

        {!readOnly && (
          <div {...stylex.props(settingsStyles.capToggleRow)}>
            <Switch
              xstyle={settingsStyles.fullWidth}
              placement="end"
              label={t("skills.manualOnlyLabel")}
              description={t("skills.manualOnlyHint")}
              checked={manualOnly}
              onCheckedChange={setManualOnly}
            />
          </div>
        )}

        <div {...stylex.props(styles.field)}>
          <label {...stylex.props(styles.label)} htmlFor={`${id}-body`}>
            {t("skills.body")}
          </label>
          <TextArea
            id={`${id}-body`}
            inputXstyle={sharedStyles.mono}
            minRows={8}
            maxRows={16}
            value={body}
            disabled={readOnly}
            onChange={(e) => setBody(e.target.value)}
            onSubmitShortcut={() => void save()}
            placeholder={t("skills.bodyPlaceholder")}
          />
        </div>
      </form>
    </Dialog>
  );
}

const styles = stylex.create({
  note: {
    marginTop: 0,
  },
  foot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    width: "100%",
  },
  footEnd: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginLeft: "auto",
  },
  row: {
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
    flexWrap: "wrap",
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    minWidth: 0,
  },
  scope: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 300,
  },
  project: {
    flex: 1,
    minWidth: 200,
  },
  label: {
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.strong,
  },
  hint: {
    fontSize: 12,
    lineHeight: "17px",
    color: colors.muted,
  },
});
