// Dedicated per-project settings orchestrator: serialized saves, section composition, agent instructions, and danger zone.

import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useRef, useState } from "react";
import { Breadcrumb } from "@/components/ui/Breadcrumb";
import { Button } from "@/components/ui/Button";
import { AlertDialog } from "@/components/ui/Dialog";
import { TextArea } from "@/components/ui/TextArea";
import { toast } from "@/components/ui/Toaster";
import { IconTrashCan } from "@/icons/central";
import { typography } from "@/theme/tokens.stylex";
import { settingsStyles } from "@/views/settings/settings.styles";
import { type GookoClient, type ProjectDetail, useClient } from "../client.ts";
import { shortHome } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { ProjectBasicGitSection } from "./project-settings/ProjectBasicGitSection.tsx";
import { ProjectEnvSection } from "./project-settings/ProjectEnvSection.tsx";
import { ProjectFolderScripts } from "./project-settings/ProjectFolderScripts.tsx";
import { ProjectScriptCard } from "./project-settings/ProjectScriptCard.tsx";
import { ProjectSecretsSection } from "./project-settings/ProjectSecretsSection.tsx";
import { ProjectDetailSkeleton } from "./settings/PageSkeletons.tsx";
import { SettingsFold } from "./settings/SettingsFold.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./settings/SettingsHeader.tsx";

export function ProjectSettingsView({
  client,
  projectId,
  onRemoved,
  onBack,
}: {
  client: GookoClient;
  projectId: string;
  onRemoved: () => void;
  /** Back to the list of projects */
  onBack: () => void;
}) {
  const t = useT();
  const [detail, setDetail] = useState<ProjectDetail>();
  const [branches, setBranches] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  const [instructions, setInstructions] = useState("");
  const [instructionsWide, setInstructionsWide] = useState(false);
  const [savingInstructions, setSavingInstructions] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const detailRef = useRef<ProjectDetail | undefined>(undefined);
  detailRef.current = detail;
  const submittedInstructionsRef = useRef<string | undefined>(undefined);
  const mountedRef = useRef(true);
  const reloadSeqRef = useRef(0);
  const patchChainRef = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyDetail = useCallback((next: ProjectDetail, preserveDirty = false) => {
    const prev = detailRef.current;
    const sameProject = Boolean(preserveDirty && prev && prev.id === next.id);
    const sub = submittedInstructionsRef.current;
    setDetail(next);
    setInstructions((cur) => {
      if (!sameProject || cur.trim() === (prev!.instructions ?? "").trim() || (sub !== undefined && cur.trim() === sub)) {
        return next.instructions ?? "";
      }
      return cur;
    });
    if (!sameProject || (sub !== undefined && sub === (next.instructions ?? "").trim())) {
      submittedInstructionsRef.current = undefined;
    }
  }, []);

  const reload = useCallback(async () => {
    const seq = ++reloadSeqRef.current;
    const next = await client.request<ProjectDetail>("get_project", { id: projectId });
    if (mountedRef.current && seq === reloadSeqRef.current) {
      applyDetail(next, true);
    }
    return next;
  }, [client, projectId, applyDetail]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is the retry trigger
  useEffect(() => {
    let live = true;
    const seq = ++reloadSeqRef.current;
    setLoading(true);
    setError("");
    client
      .request<ProjectDetail>("get_project", { id: projectId })
      .then((next) => {
        if (!live || seq !== reloadSeqRef.current) return;
        applyDetail(next, false);
      })
      .catch((reason) => {
        if (live) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, projectId, attempt, applyDetail]);

  const knownProject = useClient(client, () => client.projects.find((p) => p.id === projectId));
  const branchRepo = detail?.path ?? knownProject?.path;
  const branchIsGit = detail ? detail.git : knownProject?.git;

  // Reload primary branch options in parallel with get_project when the project's primary repo is already known.
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is the retry trigger
  useEffect(() => {
    setBranches([]);
    if (!branchIsGit || !branchRepo) return;
    let live = true;
    void client
      .request<{ branches: string[] }>("project_branches", { project: projectId, repo: branchRepo })
      .then((res) => {
        if (live) setBranches(res.branches);
      })
      .catch(() => {
        if (live) setBranches([]);
      });
    return () => {
      live = false;
    };
  }, [client, projectId, branchRepo, branchIsGit, attempt]);

  const patchProject = useCallback(
    // `quiet`: a switch, a menu or a list shows the change itself; a text saved on blur gets a "Saved".
    (patch: Record<string, unknown>, onErr?: (msg: string) => void, quiet = false): Promise<boolean> => {
      const run = async () => {
        try {
          await client.request("save_project", { id: projectId, ...patch });
          if (!mountedRef.current) return true;
          await reload();
          if (mountedRef.current && !quiet) toast.success(t("settings.saved"));
          return true;
        } catch (reason) {
          const message = reason instanceof Error ? reason.message : String(reason);
          if (mountedRef.current) {
            if (onErr) onErr(message);
            else toast.error(message);
          }
          return false;
        }
      };
      const next = patchChainRef.current.then(run, run);
      patchChainRef.current = next.catch(() => false);
      return next;
    },
    [client, projectId, reload, t],
  );

  const instructionsDirty = detail !== undefined && instructions.trim() !== (detail.instructions ?? "").trim();

  const saveInstructions = async () => {
    if (!detail || !instructionsDirty || savingInstructions) return;
    const trimmed = instructions.trim();
    setSavingInstructions(true);
    submittedInstructionsRef.current = trimmed;
    const ok = await patchProject({ instructions: trimmed });
    if (!ok && submittedInstructionsRef.current === trimmed) submittedInstructionsRef.current = undefined;
    if (mountedRef.current) setSavingInstructions(false);
  };

  const remove = async () => {
    await client.request("remove_project", { id: projectId });
    if (mountedRef.current) onRemoved();
  };

  if (loading) {
    return <ProjectDetailSkeleton label={t("chat.loading")} />;
  }

  if (!detail) {
    return (
      <section {...stylex.props(settingsStyles.card)}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.loadFailed")}</b>
            {error && <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{error}</small>}
          </span>
          <Button size="sm" variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
            {t("settings.retry")}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <>
      <Breadcrumb
        aria-label={t("project.breadcrumb")}
        items={[{ label: t("settings.projects"), onClick: onBack }, { label: detail.title }]}
        xstyle={styles.breadcrumb}
      />
      <SettingsPageHeader
        title={detail.title}
        description={
          <>
            {shortHome(detail.path)}
            {detail.folders.length > 1 ? ` · ${t("project.folderCount", { count: detail.folders.length })}` : ""}
          </>
        }
        descriptionXstyle={styles.pathDesc}
      />

      <ProjectBasicGitSection
        client={client}
        detail={detail}
        branches={branches}
        patchProject={patchProject}
        between={
          <>
            <SettingsSectionHeader title={t("project.instructions")} description={t("project.instructionsSub")} />
            <div {...stylex.props(settingsStyles.standaloneField)}>
              <TextArea
                aria-label={t("project.instructions")}
                minRows={4}
                maxRows={14}
                expandable
                expandedRows={16}
                expanded={instructionsWide}
                onExpandedChange={setInstructionsWide}
                value={instructions}
                placeholder={t("project.instructionsPlaceholder")}
                hint={instructionsDirty ? t("settings.contextUnsaved") : t("settings.contextAutoHint")}
                onChange={(e) => setInstructions(e.target.value)}
                onSubmitShortcut={() => void saveInstructions()}
              />
              {instructionsDirty && (
                <div {...stylex.props(settingsStyles.fieldFoot)}>
                  <Button size="sm" variant="secondary" disabled={savingInstructions} onClick={() => setInstructions(detail.instructions ?? "")}>
                    {t("project.reset")}
                  </Button>
                  <Button size="sm" loading={savingInstructions} onClick={() => void saveInstructions()}>
                    {t("settings.save")}
                  </Button>
                </div>
              )}
            </div>
            <ProjectSecretsSection client={client} projectId={projectId} />
          </>
        }
        wrapGit={(git) => (
          <SettingsFold title={t("project.advanced")} desc={detail.hasGit ? t("project.advancedSub") : t("project.advancedSubNoGit")}>
            {git}
            <ProjectEnvSection detail={detail} patchProject={patchProject} />
            {detail.hasGit && <ProjectFolderScripts client={client} detail={detail} patchProject={patchProject} />}
            {detail.git && (
              <>
                <SettingsSectionHeader title={t("project.startScript")} description={t("project.startScriptSub")} />
                <ProjectScriptCard
                  scope={projectId}
                  patchKey="startScript"
                  script={detail.scripts.start}
                  title={t("project.startScript")}
                  bare
                  idleHint={t("project.startScriptHint")}
                  // biome-ignore lint/plugin: shell script example placeholder
                  placeholder={'#!/bin/bash\npnpm dev --port "$GOOKO_PORT"'}
                  minRows={4}
                  patchProject={patchProject}
                />
              </>
            )}
          </SettingsFold>
        )}
      />

      <SettingsSectionHeader title={t("project.remove")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("project.remove")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("project.removeTitle", { project: detail.title })}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("project.removeBody")}</small>
          </span>
          <Button size="sm" variant="secondary" icon={<Icon icon={IconTrashCan} size={14} />} onClick={() => setConfirmRemove(true)}>
            {t("project.remove")}
          </Button>
        </div>
      </section>

      <AlertDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("project.removeTitle", { project: detail.title })}
        description={t("project.removeBody")}
        confirmLabel={t("project.remove")}
        cancelLabel={t("common.cancel")}
        danger
        onConfirm={remove}
      />
    </>
  );
}

const styles = stylex.create({
  breadcrumb: {
    marginBottom: 8,
  },
  pathDesc: {
    fontFamily: typography.mono,
  },
});
