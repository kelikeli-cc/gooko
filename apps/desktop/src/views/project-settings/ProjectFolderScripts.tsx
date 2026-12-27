// Per-folder worktree preparation in ProjectSettingsView: pick a git source folder, then edit the ignored files copied
// into its new worktrees and its setup and archive scripts (or reuse another folder's script file).
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import { SettingsSectionHeader } from "@/views/settings/SettingsHeader";
import type { GookoClient, ProjectDetail, ProjectFolderDetail } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { ProjectCopyFilesSection } from "./ProjectCopyFilesSection.tsx";
import { ProjectScriptCard } from "./ProjectScriptCard.tsx";

export interface ProjectFolderScriptsProps {
  client: GookoClient;
  detail: ProjectDetail;
  patchProject: (patch: Record<string, unknown>, onErr?: (msg: string) => void, quiet?: boolean) => Promise<boolean>;
}

export function ProjectFolderScripts({ client, detail, patchProject }: ProjectFolderScriptsProps) {
  const t = useT();
  const gitFolders = detail.folders.filter((f) => f.git);
  const [selected, setSelected] = useState<string | undefined>(gitFolders[0]?.path);
  const folder = gitFolders.find((f) => f.path === selected) ?? gitFolders[0];
  if (!folder) return null;

  /** "Use <folder>'s script" while `target` has none and another folder of the project does. */
  const reuseAction = (target: ProjectFolderDetail, kind: "setup" | "archive") => {
    const source = gitFolders.find((f) => f.path !== target.path && (kind === "setup" ? f.setupFile : f.archiveFile));
    if (!source) return undefined;
    return (
      <Button size="sm" variant="secondary" onClick={() => void patchProject({ folder: target.path, [`${kind}From`]: source.path }, undefined, true)}>
        {t("project.scriptReuse", { folder: source.name })}
      </Button>
    );
  };

  return (
    <>
      <SettingsSectionHeader title={t("project.sectionScripts")} description={t("project.sectionScriptsSub")} />
      {gitFolders.length > 1 && (
        <div {...stylex.props(styles.picker)}>
          <SegmentedControl<string>
            variant="tray"
            size="sm"
            aria-label={t("project.sourceFolders")}
            value={folder.path}
            onChange={setSelected}
            options={gitFolders.map((f) => ({ value: f.path, label: f.primary ? t("project.primaryNamed", { name: f.name }) : f.name }))}
          />
          <span {...stylex.props(styles.varHint)}>
            {t("project.folderVar")} <code {...stylex.props(sharedStyles.mono)}>{`$GOOKO_DIR_${folder.key}`}</code>
          </span>
        </div>
      )}

      {/* Every folder stays mounted (only the selected one shows), so switching keeps unsaved drafts. */}
      {gitFolders.map((f) => (
        <div key={f.path} aria-hidden={f.path !== folder.path} {...stylex.props(f.path === folder.path ? styles.panel : styles.panelHidden)}>
          <ProjectCopyFilesSection client={client} projectId={detail.id} folder={f} patchProject={patchProject} />

          <ProjectScriptCard
            scope={`${detail.id}:${f.path}`}
            patchKey="setupScript"
            patchExtra={{ folder: f.path }}
            script={f.scripts.setup}
            title={t("project.setup")}
            subtitle={t("project.setupSub")}
            idleHint={t("project.scriptClearHint")}
            // biome-ignore lint/plugin: shell script example placeholder
            placeholder={"#!/bin/bash\npnpm install --frozen-lockfile"}
            emptyAction={reuseAction(f, "setup")}
            patchProject={patchProject}
          />

          <ProjectScriptCard
            scope={`${detail.id}:${f.path}`}
            patchKey="archiveScript"
            patchExtra={{ folder: f.path }}
            script={f.scripts.archive}
            title={t("project.archiveScript")}
            subtitle={t("project.archiveScriptSub")}
            idleHint={t("project.archiveScriptHint")}
            placeholder={`#!/bin/bash\n# ${t("project.archiveScriptPlaceholder")}`}
            minRows={4}
            emptyAction={reuseAction(f, "archive")}
            patchProject={patchProject}
          />
        </div>
      ))}
    </>
  );
}

const styles = stylex.create({
  picker: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 12,
    marginTop: 4,
    marginBottom: 12,
  },
  varHint: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  panel: {
    display: "contents",
  },
  panelHidden: {
    display: "none",
  },
});
