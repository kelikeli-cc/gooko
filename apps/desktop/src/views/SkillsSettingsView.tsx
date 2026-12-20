// Settings -> Skills: a card grid and a SKILL.md drop importer, across assistant, shared, project and built-in
// agentskills.io scopes.

import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { AlertDialog, Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { TextArea } from "@/components/ui/TextArea";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { IconBook, IconCode, IconFolder1, IconGlobe, IconMagnifyingGlass, IconPlusLarge, IconSparkle, IconTrashCan } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors } from "@/theme/tokens.stylex";
import { type GookoClient, type ProjectInfo, type SkillDetail, type SkillInfo, type SkillScope, useClient } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { shortHome } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon, type IconComponent } from "../icon.tsx";
import { SkillsSkeleton } from "./settings/PageSkeletons.tsx";
import { errorText, settingsKeys } from "./settings/queries.ts";
import { SettingsPageHeader } from "./settings/SettingsHeader.tsx";
import { SkillFileDrop, SkillGrid, type SkillTag, SkillTile, type SkillTone } from "./settings/SkillGrid.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import { sharedScopeOffered } from "./settings/settingsRules.ts";
import { useHasOtherPeople } from "./settings/useHasOtherPeople.ts";

type ScopeFilter = "all" | SkillScope;
type EditableScope = Exclude<SkillScope, "builtin">;

function skillVisual(scope: SkillScope): { icon: IconComponent; tone: SkillTone } {
  switch (scope) {
    case "assistant":
      return { icon: IconSparkle, tone: "purple" };
    case "shared":
      return { icon: IconGlobe, tone: "blue" };
    case "project":
      return { icon: IconCode, tone: "green" };
    case "builtin":
      return { icon: IconBook, tone: "orange" };
  }
}

export function SkillsSettingsView({ client, projects }: { client: GookoClient; projects: readonly ProjectInfo[] }) {
  const t = useT();
  const own = useGookoIdentity();
  const queryClient = useQueryClient();
  const skillsQuery = useQuery({
    queryKey: settingsKeys.skills,
    queryFn: async () => (await client.request<{ skills: SkillInfo[] }>("list_skills")).skills,
  });
  const skills = skillsQuery.data;
  const loading = skillsQuery.isFetching;
  const error = skillsQuery.isError ? errorText(skillsQuery.error) : "";
  const [filter, setFilter] = useState<ScopeFilter>("all");
  const [query, setQuery] = useState("");
  const [freshName, setFreshName] = useState<string | null>(null);

  // Create / Edit / View dialog
  const [dialogOpen, setDialogOpen] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [editingItem, setEditingItem] = useState<SkillInfo | undefined>();
  const [filePath, setFilePath] = useState("");
  const [scope, setScope] = useState<EditableScope>("assistant");
  // Shared skills are everyone's to use and the owner's to change (docs/multi-user.md §0).
  const member = useClient(client, () => client.selfInfo?.user.role === "member");
  // Alone on the host, a skill for everyone is just one more of their own: "Shared" is offered only with others around.
  const hasOthers = useHasOtherPeople(client);
  const [project, setProject] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [disableModelInvocation, setDisableModelInvocation] = useState(false);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  const [deleting, setDeleting] = useState<SkillInfo | undefined>();
  const mountedRef = useRef(true);
  const inspectSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const { refetch } = skillsQuery;
  const fetchSkills = useCallback(() => refetch({ throwOnError: true }), [refetch]);
  // A switch moved here wins over a list still on its way.
  const setSkills = (update: (prev: SkillInfo[] | undefined) => SkillInfo[] | undefined) => {
    void queryClient.cancelQueries({ queryKey: settingsKeys.skills });
    queryClient.setQueryData(settingsKeys.skills, update);
  };

  useEffect(() => {
    if (!freshName) return;
    const timer = window.setTimeout(() => setFreshName(null), 1300);
    return () => window.clearTimeout(timer);
  }, [freshName]);

  const scopeCounts = useMemo(() => {
    const counts: Record<ScopeFilter, number> = { all: 0, assistant: 0, shared: 0, project: 0, builtin: 0 };
    for (const s of skills ?? []) {
      counts.all += 1;
      counts[s.scope] += 1;
    }
    return counts;
  }, [skills]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (skills ?? []).filter((s) => {
      if (filter !== "all" && s.scope !== filter) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q) || (s.sourceLabel ?? "").toLowerCase().includes(q);
    });
  }, [skills, filter, query]);

  const scopeLabel = useCallback(
    (item: SkillInfo): string => {
      switch (item.scope) {
        case "assistant":
          return t("skills.scopeAssistant");
        case "shared":
          return t("skills.scopeShared");
        case "project":
          return item.sourceLabel ?? item.project ?? t("skills.scopeProject");
        case "builtin":
          return item.sourceLabel ? `${t("skills.scopeBuiltin")} · ${item.sourceLabel}` : t("skills.scopeBuiltin");
      }
    },
    [t],
  );

  const openCreate = () => {
    inspectSeqRef.current += 1;
    setReadOnly(false);
    setEditingItem(undefined);
    setFilePath("");
    setScope(filter === "shared" && !member && hasOthers ? "shared" : filter === "project" && projects.length > 0 ? "project" : "assistant");
    setProject(projects[0]?.id ?? "");
    setName("");
    setDescription("");
    setBody("");
    setDisableModelInvocation(false);
    setFormError("");
    setDialogOpen(true);
  };

  const openInspect = async (item: SkillInfo) => {
    const seq = ++inspectSeqRef.current;
    try {
      const res = await client.request<{ skill: SkillDetail }>("get_skill", { id: item.id });
      if (!mountedRef.current || seq !== inspectSeqRef.current) return;
      const detail = res.skill;
      setReadOnly(!detail.editable);
      setEditingItem(item);
      setFilePath(detail.filePath);
      setScope(detail.scope === "builtin" ? "assistant" : detail.scope);
      setProject(detail.project ?? projects[0]?.id ?? "");
      setName(detail.name);
      setDescription(detail.description);
      setBody(detail.body);
      setDisableModelInvocation(detail.disableModelInvocation);
      setFormError("");
      setDialogOpen(true);
    } catch (reason) {
      if (mountedRef.current && seq === inspectSeqRef.current) {
        toast.error(reason instanceof Error ? reason.message : String(reason));
      }
    }
  };

  const togglingIdsRef = useRef(new Set<string>());
  const toggleSkill = async (item: SkillInfo, enabled: boolean) => {
    if (togglingIdsRef.current.has(item.id)) return;
    togglingIdsRef.current.add(item.id);
    // The switch moves at once and says nothing more; a failure puts the host's state back.
    setSkills((prev) => prev?.map((s) => (s.id === item.id ? { ...s, enabled } : s)));
    try {
      await client.request("toggle_skill", { id: item.id, enabled });
    } catch (reason) {
      setSkills((prev) => prev?.map((s) => (s.id === item.id ? { ...s, enabled: !enabled } : s)));
      if (mountedRef.current) toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      await fetchSkills().catch(() => undefined);
      togglingIdsRef.current.delete(item.id);
    }
  };

  const saveForm = async () => {
    if (saving || readOnly || !name.trim() || !description.trim() || !body.trim()) return;
    setFormError("");
    if (scope === "project" && !project) {
      setFormError(t("skills.projectRequired"));
      return;
    }
    setSaving(true);
    try {
      const savedName = name.trim();
      await client.request("save_skill", {
        scope,
        ...(scope === "project" ? { project } : {}),
        name: savedName,
        description: description.trim(),
        body,
        disableModelInvocation,
        ...(editingItem ? { previousId: editingItem.id } : {}),
      });
      if (!mountedRef.current) return;
      await fetchSkills();
      if (!mountedRef.current) return;
      if (!editingItem) setFreshName(savedName);
      setDialogOpen(false);
    } catch (reason) {
      if (mountedRef.current) setFormError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    const target = deleting;
    await client.request("delete_skill", { id: target.id });
    setDeleting(undefined);
    setDialogOpen(false);
    await fetchSkills();
  };

  const projectOptions = useMemo(
    () =>
      projects.map((p) => ({
        value: p.id,
        label: p.title,
        icon: <Icon icon={IconFolder1} size={14} />,
      })),
    [projects],
  );

  return (
    <>
      <SettingsPageHeader
        title={t("skills.title")}
        action={
          skills && skills.length > 0 ? (
            <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={openCreate}>
              {t("skills.add")}
            </Button>
          ) : undefined
        }
      />

      {skills && skills.length > 0 && (
        <div {...stylex.props(settingsStyles.barHeader, settingsStyles.capBar)}>
          <SegmentedControl<ScopeFilter>
            variant="tray"
            size="sm"
            aria-label={t("skills.filterLabel")}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all" as const, label: t("skills.filterAll"), count: scopeCounts.all },
              { value: "assistant" as const, label: t("skills.scopeAssistant"), count: scopeCounts.assistant },
              { value: "shared" as const, label: t("skills.scopeShared"), count: scopeCounts.shared },
              { value: "project" as const, label: t("skills.scopeProject"), count: scopeCounts.project },
              { value: "builtin" as const, label: t("skills.scopeBuiltin"), count: scopeCounts.builtin },
            ].filter((o) => o.value === "all" || o.value === filter || o.count > 0)}
          />
          <TextField
            xstyle={settingsStyles.search}
            aria-label={t("skills.search")}
            placeholder={t("skills.search")}
            prefix={<Icon icon={IconMagnifyingGlass} size={14} />}
            value={query}
            clearable
            onClear={() => setQuery("")}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}

      {loading && !skills ? (
        <SkillsSkeleton label={t("chat.loading")} gridLabel={t("skills.listSection")} />
      ) : error && !skills ? (
        <section {...stylex.props(settingsStyles.card)}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
              <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{error}</small>
            </span>
            <Button size="sm" variant="secondary" onClick={() => void refetch()}>
              {t("settings.retry")}
            </Button>
          </div>
        </section>
      ) : filtered.length === 0 ? (
        query.trim() ? (
          <EmptyState
            bare
            icon={IconBook}
            title={t("skills.noMatch", { query: query.trim() })}
            xstyle={settingsStyles.empty}
            action={
              <Button size="sm" variant="secondary" onClick={() => setQuery("")}>
                {t("common.clear")}
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={IconBook}
            title={t("skills.empty")}
            text={t("skills.emptyHint", { name: own.name })}
            xstyle={settingsStyles.empty}
            action={
              <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} size={14} />} onClick={openCreate}>
                {t("skills.add")}
              </Button>
            }
          />
        )
      ) : (
        <SkillGrid label={t("skills.listSection")}>
          {filtered.map((item) => {
            const visual = skillVisual(item.scope);
            const tags: SkillTag[] = [{ label: scopeLabel(item) }];
            if (item.disableModelInvocation) tags.push({ label: t("skills.manualOnly") });
            if (item.hasScripts) tags.push({ label: t("skills.hasScripts") });
            if (item.hasReferences) tags.push({ label: t("skills.hasReferences") });
            if (item.shadowedBy) tags.push({ label: t("skills.shadowed"), tone: "warning", title: t("skills.shadowedTip", { by: item.shadowedBy }) });
            return (
              <SkillTile
                key={item.id}
                name={item.name}
                description={item.description}
                icon={visual.icon}
                tone={visual.tone}
                tags={tags}
                enabled={item.enabled}
                fresh={freshName === item.name}
                onOpen={() => void openInspect(item)}
                onToggle={(on) => void toggleSkill(item, on)}
              />
            );
          })}
        </SkillGrid>
      )}

      {dialogOpen && (
        <Dialog
          error={formError}
          open
          closeOnBackdrop={readOnly || !(name.trim() || description.trim() || body.trim())}
          onOpenChange={(open) => !saving && setDialogOpen(open)}
          title={readOnly ? t("skills.viewTitle", { name }) : editingItem ? t("skills.editTitle") : t("skills.addTitle")}
          description={readOnly ? shortHome(filePath) : t("skills.dialogSub")}
          size="lg"
          closeLabel={t("common.close")}
          footer={
            readOnly ? (
              <Button variant="secondary" onClick={() => setDialogOpen(false)}>
                {t("common.close")}
              </Button>
            ) : (
              <div {...stylex.props(styles.dialogFoot)}>
                {editingItem?.editable && (
                  <Button variant="destructive" disabled={saving} icon={<Icon icon={IconTrashCan} size={14} />} onClick={() => setDeleting(editingItem)}>
                    {t("skills.delete")}
                  </Button>
                )}
                <span {...stylex.props(styles.dialogFootRight)}>
                  <Button variant="secondary" disabled={saving} onClick={() => setDialogOpen(false)}>
                    {t("common.cancel")}
                  </Button>
                  <Button variant="primary" loading={saving} disabled={!name.trim() || !description.trim() || !body.trim()} onClick={() => void saveForm()}>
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
                void saveForm();
              }
            }}
          >
            {!readOnly && !editingItem && (
              <SkillFileDrop
                title={t("skills.dropTitle")}
                onFile={(parsed) => {
                  if (parsed.name) setName(parsed.name);
                  if (parsed.description) setDescription(parsed.description);
                  if (parsed.body) setBody(parsed.body);
                }}
              />
            )}

            {!readOnly && (
              <div {...stylex.props(styles.formRow)}>
                <div {...stylex.props(styles.formField, styles.formFieldKind)}>
                  <span {...stylex.props(styles.fieldLabel)}>{t("skills.scope")}</span>
                  <SegmentedControl<EditableScope>
                    variant="tray"
                    size="md"
                    fullWidth
                    aria-label={t("skills.scope")}
                    value={scope}
                    onChange={setScope}
                    options={[
                      { value: "assistant" as const, label: t("skills.scopeAssistant") },
                      { value: "shared" as const, label: t("skills.scopeShared"), disabled: member },
                      { value: "project" as const, label: t("skills.scopeProject"), disabled: projects.length === 0 },
                    ].filter((o) => o.value !== "shared" || sharedScopeOffered(hasOthers, scope))}
                  />
                </div>
                {scope === "project" && (
                  <div {...stylex.props(styles.formField, styles.formFieldGrow)}>
                    <span {...stylex.props(styles.fieldLabel)}>{t("skills.project")}</span>
                    <Select aria-label={t("skills.project")} value={project} options={projectOptions} onChange={setProject} />
                  </div>
                )}
              </div>
            )}

            <div {...stylex.props(styles.formField)}>
              <label {...stylex.props(styles.fieldLabel)} htmlFor="sk-name">
                {t("skills.name")}
              </label>
              <TextField
                id="sk-name"
                data-autofocus={!readOnly ? "" : undefined}
                inputXstyle={sharedStyles.mono}
                value={name}
                disabled={readOnly}
                spellCheck={false}
                onChange={(e) => setName(e.target.value)}
                placeholder="weekly-release-check"
              />
              {!readOnly && <small {...stylex.props(styles.fieldHint)}>{t("skills.nameHint")}</small>}
            </div>

            <div {...stylex.props(styles.formField)}>
              <label {...stylex.props(styles.fieldLabel)} htmlFor="sk-desc">
                {t("skills.description")}
              </label>
              <TextField
                id="sk-desc"
                value={description}
                disabled={readOnly}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("skills.descriptionPlaceholder")}
              />
              {!readOnly && <small {...stylex.props(styles.fieldHint)}>{t("skills.descriptionHint")}</small>}
            </div>

            {!readOnly && (
              <div {...stylex.props(settingsStyles.capToggleRow)}>
                <Switch
                  xstyle={settingsStyles.fullWidth}
                  placement="end"
                  label={t("skills.manualOnlyLabel")}
                  description={t("skills.manualOnlyHint")}
                  checked={disableModelInvocation}
                  onCheckedChange={(next) => setDisableModelInvocation(next)}
                />
              </div>
            )}

            <div {...stylex.props(styles.formField)}>
              <label {...stylex.props(styles.fieldLabel)} htmlFor="sk-body">
                {t("skills.body")}
              </label>
              <TextArea
                id="sk-body"
                inputXstyle={sharedStyles.mono}
                minRows={8}
                maxRows={16}
                value={body}
                disabled={readOnly}
                onChange={(e) => setBody(e.target.value)}
                onSubmitShortcut={() => void saveForm()}
                placeholder={t("skills.bodyPlaceholder")}
              />
            </div>
          </form>
        </Dialog>
      )}

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title={t("skills.deleteTitle", { name: deleting?.name ?? "" })}
        description={t("skills.deleteBody")}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("skills.delete")}
        danger
        onConfirm={confirmDelete}
      />
    </>
  );
}

const styles = stylex.create({
  dialogFoot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    width: "100%",
  },
  dialogFootRight: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginLeft: "auto",
  },
  formRow: {
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
    flexWrap: "wrap",
  },
  formField: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    minWidth: 0,
  },
  formFieldKind: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 300,
  },
  formFieldGrow: {
    flex: 1,
    minWidth: 200,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.strong,
  },
  fieldHint: {
    fontSize: 12,
    lineHeight: "17px",
    color: colors.muted,
  },
});
