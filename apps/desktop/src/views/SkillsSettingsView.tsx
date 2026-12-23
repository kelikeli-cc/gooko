// Settings -> Skills: every skill the person can use, grouped by who it is for (their own, a project's, everyone's, or
// Gooko's), with a dialog to add, change or delete one.

import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { IconBook, IconCode, IconGlobe, IconMagnifyingGlass, IconPlusLarge, IconSparkle } from "@/icons/central";
import { type GookoClient, type ProjectInfo, type SkillDetail, type SkillInfo, type SkillScope, useClient } from "../client.ts";
import { useGookoIdentity } from "../components/GookoIdentity.tsx";
import { useT } from "../i18n.ts";
import { Icon, type IconComponent } from "../icon.tsx";
import { SkillsSkeleton } from "./settings/PageSkeletons.tsx";
import { errorText, settingsKeys } from "./settings/queries.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";
import { type EditableScope, SkillEditorDialog } from "./settings/SkillEditorDialog.tsx";
import { SkillGrid, type SkillTag, SkillTile } from "./settings/SkillGrid.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import { useHasOtherPeople } from "./settings/useHasOtherPeople.ts";

type ScopeFilter = "all" | SkillScope;

/** The order the groups stand in; the filter follows it. */
const SCOPES = ["assistant", "project", "shared", "builtin"] as const satisfies readonly SkillScope[];
const SCOPE_ICON: Record<SkillScope, IconComponent> = { assistant: IconSparkle, project: IconCode, shared: IconGlobe, builtin: IconBook };
const SCOPE_LABEL = {
  assistant: "skills.scopeAssistant",
  project: "skills.scopeProject",
  shared: "skills.scopeShared",
  builtin: "skills.scopeBuiltin",
} as const;
const DELETE_BODY = { assistant: "skills.deleteBodyAssistant", project: "skills.deleteBodyProject", shared: "skills.deleteBodyShared" } as const;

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
  const [editor, setEditor] = useState<{ readonly skill?: SkillDetail; readonly scope: EditableScope }>();
  const [deleting, setDeleting] = useState<SkillInfo>();
  // Shared skills are everyone's to use and the owner's to change (docs/multi-user.md §0).
  const member = useClient(client, () => client.selfInfo?.user.role === "member");
  // Alone on the host, a skill for everyone is just one more of their own: "Shared" is offered only with others around.
  const hasOthers = useHasOtherPeople(client);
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

  const search = query.trim().toLowerCase();
  const groups = useMemo(() => {
    const found = (skills ?? []).filter((s) => !search || [s.name, s.description, s.sourceLabel ?? ""].some((text) => text.toLowerCase().includes(search)));
    return SCOPES.filter((scope) => filter === "all" || filter === scope)
      .map((scope) => ({ scope, items: found.filter((s) => s.scope === scope) }))
      .filter((group) => group.items.length > 0 || (group.scope === "assistant" && !search));
  }, [skills, filter, search]);

  const groupDescription = (scope: SkillScope, empty: boolean): string => {
    switch (scope) {
      case "assistant":
        return empty ? t("skills.emptyHint", { name: own.name }) : t("skills.subAssistant");
      case "project":
        return t("skills.subProject");
      case "shared":
        return t(member ? "skills.subShared" : "skills.subSharedOwner");
      case "builtin":
        return t("skills.subBuiltin");
    }
  };

  const tagsOf = (item: SkillInfo): SkillTag[] => {
    const tags: SkillTag[] = [];
    if (item.problem) tags.push({ label: t("skills.problem"), tone: "warning" });
    if (item.scope === "project") tags.push({ label: item.sourceLabel ?? item.project ?? t("skills.scopeProject") });
    if (item.disableModelInvocation) tags.push({ label: t("skills.manualOnly") });
    if (item.hasScripts) tags.push({ label: t("skills.hasScripts") });
    if (item.hasReferences) tags.push({ label: t("skills.hasReferences") });
    const winner = item.shadowedBy && skills?.find((s) => s.id === item.shadowedBy);
    if (winner) tags.push({ label: t("skills.shadowed"), title: t("skills.shadowedTip", { scope: t(SCOPE_LABEL[winner.scope]) }) });
    return tags;
  };

  const openCreate = () => {
    inspectSeqRef.current += 1;
    setEditor({ scope: filter === "shared" && !member && hasOthers ? "shared" : filter === "project" && projects.length > 0 ? "project" : "assistant" });
  };

  const openInspect = async (item: SkillInfo) => {
    const seq = ++inspectSeqRef.current;
    try {
      const { skill } = await client.request<{ skill: SkillDetail }>("get_skill", { id: item.id });
      if (!mountedRef.current || seq !== inspectSeqRef.current) return;
      setEditor({ skill, scope: skill.scope === "builtin" ? "assistant" : skill.scope });
    } catch (reason) {
      if (mountedRef.current && seq === inspectSeqRef.current) toast.error(errorText(reason));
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
      if (mountedRef.current) toast.error(errorText(reason));
    } finally {
      await fetchSkills().catch(() => undefined);
      togglingIdsRef.current.delete(item.id);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    await client.request("delete_skill", { id: deleting.id });
    setDeleting(undefined);
    setEditor(undefined);
    await fetchSkills();
  };

  return (
    <>
      <SettingsPageHeader
        title={t("skills.title")}
        description={t("skills.sub")}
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
              ...SCOPES.map((scope) => ({ value: scope, label: t(SCOPE_LABEL[scope]), count: scopeCounts[scope] })),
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
      ) : groups.length === 0 ? (
        <EmptyState
          bare
          icon={IconBook}
          title={search ? t("skills.noMatch", { query: query.trim() }) : t("skills.empty")}
          xstyle={settingsStyles.empty}
          action={
            <Button size="sm" variant="secondary" onClick={() => (search ? setQuery("") : setFilter("all"))}>
              {search ? t("common.clear") : t("skills.showAll")}
            </Button>
          }
        />
      ) : (
        groups.map(({ scope, items }, index) => (
          <section key={scope} aria-label={t(SCOPE_LABEL[scope])}>
            <SettingsSectionHeader first={index === 0} title={t(SCOPE_LABEL[scope])} description={groupDescription(scope, items.length === 0)} />
            {items.length > 0 && (
              <SkillGrid label={t(SCOPE_LABEL[scope])}>
                {items.map((item) => (
                  <SkillTile
                    key={item.id}
                    name={item.name}
                    description={
                      item.problem ? t(item.problem === "unreadable" ? "skills.problemUnreadable" : "skills.problemNoDescription") : item.description
                    }
                    icon={SCOPE_ICON[scope]}
                    tags={tagsOf(item)}
                    enabled={item.problem ? undefined : item.enabled}
                    fresh={freshName === item.name}
                    onOpen={() => void openInspect(item)}
                    onToggle={(on) => void toggleSkill(item, on)}
                  />
                ))}
              </SkillGrid>
            )}
          </section>
        ))
      )}

      {editor && (
        <SkillEditorDialog
          client={client}
          projects={projects}
          skill={editor.skill}
          initialScope={editor.scope}
          member={member}
          hasOthers={hasOthers}
          onClose={() => setEditor(undefined)}
          onSaved={async (name) => {
            await fetchSkills();
            if (!mountedRef.current) return;
            if (!editor.skill) setFreshName(name);
            setEditor(undefined);
          }}
          onDelete={() => setDeleting(editor.skill)}
        />
      )}

      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title={t("skills.deleteTitle", { name: deleting?.name ?? "" })}
        description={deleting && deleting.scope !== "builtin" ? t(DELETE_BODY[deleting.scope]) : undefined}
        cancelLabel={t("common.cancel")}
        confirmLabel={t("skills.delete")}
        danger
        onConfirm={confirmDelete}
      />
    </>
  );
}
