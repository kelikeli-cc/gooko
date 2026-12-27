// Settings router shell: delegates each section to its focused component and isolates live presence subscriptions.
import * as stylex from "@stylexjs/stylex";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef } from "react";
import { Button } from "@/components/ui/Button";
import { sharedStyles } from "@/theme/shared.styles";
import { type AssistantInfo, type ConnectionStatus, type GookoClient, type ProjectInfo, useClient } from "../client.ts";
import { useT } from "../i18n.ts";
import type { ModelChoices } from "../models.ts";
import { projectSectionId, type SettingsSection } from "./Sidebar.tsx";
import { AboutSettingsSection } from "./settings/AboutSettingsSection.tsx";
import { DevicesSettingsSection } from "./settings/DevicesSettingsSection.tsx";
import { GeneralSettingsSection } from "./settings/GeneralSettingsSection.tsx";
import { MembersSettingsSection } from "./settings/MembersSettingsSection.tsx";
import { ModelsSettingsSection } from "./settings/ModelsSettingsSection.tsx";
import { NotificationsSettingsSection } from "./settings/NotificationsSettingsSection.tsx";
import { AssistantsSkeleton, ProjectDetailSkeleton, RoutinesSkeleton, SkillsSkeleton } from "./settings/PageSkeletons.tsx";
import { PersonalizationSettingsSection } from "./settings/PersonalizationSettingsSection.tsx";
import { ProjectsSettingsSection } from "./settings/ProjectsSettingsSection.tsx";
import { prefetchSettings } from "./settings/queries.ts";
import { PageSkeleton } from "./settings/SettingsSkeletons.tsx";
import { settingsStyles } from "./settings/settings.styles.ts";
import { UsageSettingsSection } from "./settings/UsageSettingsSection.tsx";
import { useSettingsSnapshot } from "./settings/useSettingsSnapshot.ts";

const AssistantsSettingsView = lazy(() => import("./AssistantsSettingsView.tsx").then((m) => ({ default: m.AssistantsSettingsView })));
const AutomationSettingsView = lazy(() => import("./AutomationSettingsView.tsx").then((m) => ({ default: m.AutomationSettingsView })));
const McpSettingsView = lazy(() => import("./McpSettingsView.tsx").then((m) => ({ default: m.McpSettingsView })));
const ProjectSettingsView = lazy(() => import("./ProjectSettingsView.tsx").then((m) => ({ default: m.ProjectSettingsView })));
const RoutinesSettingsView = lazy(() => import("./RoutinesSettingsView.tsx").then((m) => ({ default: m.RoutinesSettingsView })));
const SecretsSettingsView = lazy(() => import("./SecretsSettingsView.tsx").then((m) => ({ default: m.SecretsSettingsView })));
const SkillsSettingsView = lazy(() => import("./SkillsSettingsView.tsx").then((m) => ({ default: m.SkillsSettingsView })));

export function SettingsPage({
  client,
  status,
  section,
  projects,
  assistants,
  models,
  onSelectSection,
  onOpenConversation,
  onAddAssistant,
  onEditAssistant,
  onAddProject,
  onSaved,
}: {
  client: GookoClient;
  status: ConnectionStatus;
  section: SettingsSection;
  projects: readonly ProjectInfo[];
  assistants: readonly AssistantInfo[];
  models: ModelChoices;
  onSelectSection: (section: SettingsSection) => void;
  onOpenConversation: (id: string) => void;
  onAddAssistant: () => void;
  onEditAssistant: (id: string) => void;
  onAddProject: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const isOwner = useClient(client, () => client.selfInfo?.user.role === "owner");
  const bodyRef = useRef<HTMLDivElement>(null);
  const controller = useSettingsSnapshot(client, section, onSaved);
  const { snapshot, loading, error, retry } = controller;
  const settings = snapshot?.settings;
  const activeProjectId = projectSectionId(section);

  const queryClient = useQueryClient();
  useEffect(() => {
    prefetchSettings(queryClient, client);
  }, [queryClient, client]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: section resets scroll position when switching settings categories
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [section]);

  const loadError = !loading && !settings && error && (
    <section {...stylex.props(settingsStyles.card)}>
      <div {...stylex.props(settingsStyles.row)}>
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
          <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{error}</small>
        </span>
        <Button size="sm" variant="secondary" onClick={retry}>
          {t("settings.retry")}
        </Button>
      </div>
    </section>
  );

  return (
    <div {...stylex.props(settingsStyles.settings)}>
      <div ref={bodyRef} {...stylex.props(settingsStyles.body)}>
        <div {...stylex.props(settingsStyles.inner)}>
          {section === "assistants" && (
            <Suspense fallback={<AssistantsSkeleton label={t("chat.loading")} />}>
              <AssistantsSettingsView
                client={client}
                assistants={assistants}
                models={models}
                onAddAssistant={onAddAssistant}
                onOpenConversation={onOpenConversation}
                onEditAssistant={onEditAssistant}
                onOpenModels={() => onSelectSection("models")}
              />
            </Suspense>
          )}

          {section === "routines" && (
            <Suspense fallback={<RoutinesSkeleton label={t("chat.loading")} withHead />}>
              <RoutinesSettingsView
                client={client}
                controller={controller}
                projects={projects}
                assistants={assistants}
                models={models}
                onOpenRun={onOpenConversation}
              />
            </Suspense>
          )}

          {section === "skills" && (
            <Suspense fallback={<SkillsSkeleton label={t("chat.loading")} gridLabel={t("skills.listSection")} withHead />}>
              <SkillsSettingsView client={client} projects={projects} />
            </Suspense>
          )}

          {section === "mcp" && (
            <Suspense fallback={<PageSkeleton label={t("chat.loading")} variant="list" rows={3} showSubtitle />}>
              <McpSettingsView client={client} />
            </Suspense>
          )}

          {section === "secrets" && (
            <Suspense fallback={<PageSkeleton label={t("chat.loading")} variant="list" rows={2} showSubtitle />}>
              <SecretsSettingsView client={client} />
            </Suspense>
          )}

          {section === "automation" && (
            <Suspense fallback={<PageSkeleton label={t("chat.loading")} variant="toggle" rows={2} showSubtitle />}>
              <AutomationSettingsView client={client} />
            </Suspense>
          )}

          {/* The members page is the owner's: anyone else landing there gets the preferences. */}
          {(section === "general" || (section === "members" && !isOwner)) && <GeneralSettingsSection client={client} />}

          {section === "personalization" && <PersonalizationSettingsSection client={client} controller={controller} loadError={loadError} />}

          {section === "notifications" && <NotificationsSettingsSection client={client} controller={controller} loadError={loadError} />}

          {section === "models" && <ModelsSettingsSection client={client} controller={controller} loadError={loadError} />}

          {section === "projects" && (
            <ProjectsSettingsSection
              client={client}
              projects={projects}
              controller={controller}
              loadError={loadError}
              onSelectSection={onSelectSection}
              onAddProject={onAddProject}
            />
          )}

          {activeProjectId && (
            <Suspense fallback={<ProjectDetailSkeleton label={t("chat.loading")} />}>
              <ProjectSettingsView
                key={section}
                client={client}
                projectId={activeProjectId}
                onRemoved={() => onSelectSection("projects")}
                onBack={() => onSelectSection("projects")}
              />
            </Suspense>
          )}

          {section === "usage" && <UsageSettingsSection controller={controller} loadError={loadError} />}

          {section === "members" && isOwner && <MembersSettingsSection client={client} />}
          {section === "devices" && <DevicesSettingsSection client={client} status={status} controller={controller} loadError={loadError} />}
          {section === "about" && <AboutSettingsSection client={client} />}

          {settings && error && (
            <p role="alert" {...stylex.props(sharedStyles.note, sharedStyles.noteError, settingsStyles.bottomError)}>
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
