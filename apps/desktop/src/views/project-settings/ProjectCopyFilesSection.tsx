// A source folder's "copy ignored files" card with a debounced live match preview, for ProjectSettingsView.

import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { TextArea } from "@/components/ui/TextArea";
import { IconExclamationTriangle } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, fontSize, lineHeight, radii, shadows } from "@/theme/tokens.stylex";
import { settingsStyles } from "@/views/settings/settings.styles";
import type { CopyFilesPreview, GookoClient, ProjectFolderDetail } from "../../client.ts";
import { formatBytes } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { projectSettingsStyles } from "./project-settings.styles.ts";

function parsePatterns(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export interface ProjectCopyFilesSectionProps {
  client: GookoClient;
  projectId: string;
  folder: ProjectFolderDetail;
  patchProject: (patch: Record<string, unknown>, onErr?: (msg: string) => void) => Promise<boolean>;
}

export function ProjectCopyFilesSection({ client, projectId, folder, patchProject }: ProjectCopyFilesSectionProps) {
  const t = useT();
  const detail = { id: `${projectId}:${folder.path}`, copyFiles: folder.copyFiles, git: folder.git };
  const [copyFilesText, setCopyFilesText] = useState(() => detail.copyFiles.join("\n"));
  const [copyPreview, setCopyPreview] = useState<CopyFilesPreview>();
  const [copyPreviewLoading, setCopyPreviewLoading] = useState(false);
  const [copyPreviewError, setCopyPreviewError] = useState("");
  const [copyFilesError, setCopyFilesError] = useState("");
  const [savingCopyFiles, setSavingCopyFiles] = useState(false);

  const prevRef = useRef({ id: detail.id, copyFiles: detail.copyFiles });
  const submittedRef = useRef<string | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const prev = prevRef.current;
    const sameProject = prev.id === detail.id;
    const nextSig = JSON.stringify(detail.copyFiles);
    const sub = submittedRef.current;

    if (!sameProject) {
      submittedRef.current = undefined;
      setCopyFilesError("");
      setCopyFilesText(detail.copyFiles.join("\n"));
    } else {
      const prevSig = JSON.stringify(prev.copyFiles);
      setCopyFilesText((cur) => {
        const curSig = JSON.stringify(parsePatterns(cur));
        if (curSig === prevSig || (sub !== undefined && curSig === sub)) {
          return detail.copyFiles.join("\n");
        }
        return cur;
      });
      if (sub !== undefined && sub === nextSig) submittedRef.current = undefined;
    }
    prevRef.current = { id: detail.id, copyFiles: detail.copyFiles };
  }, [detail.id, detail.copyFiles]);

  const parsedCopyPatterns = useMemo(() => parsePatterns(copyFilesText), [copyFilesText]);
  const copyFilesDirty = useMemo(() => JSON.stringify(parsedCopyPatterns) !== JSON.stringify(detail.copyFiles), [detail.copyFiles, parsedCopyPatterns]);

  useEffect(() => {
    if (!detail.git) {
      setCopyPreview(undefined);
      setCopyPreviewError("");
      setCopyPreviewLoading(false);
      return;
    }
    let live = true;
    setCopyPreviewLoading(true);
    setCopyPreviewError("");
    const timer = setTimeout(() => {
      client
        // No rules: the server previews the folder's .worktreeinclude instead.
        .request("projects.copyFiles.preview", {
          id: projectId,
          repo: folder.path,
          ...(parsedCopyPatterns.length ? { patterns: parsedCopyPatterns } : {}),
        })
        .then((res) => {
          if (live) setCopyPreview(res);
        })
        .catch((reason) => {
          if (live) {
            setCopyPreview(undefined);
            setCopyPreviewError(reason instanceof Error ? reason.message : String(reason));
          }
        })
        .finally(() => {
          if (live) setCopyPreviewLoading(false);
        });
    }, 320);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, projectId, folder.path, detail.git, parsedCopyPatterns]);

  const saveCopyFiles = async () => {
    if (!copyFilesDirty || savingCopyFiles) return;
    setCopyFilesError("");
    setSavingCopyFiles(true);
    const sig = JSON.stringify(parsedCopyPatterns);
    submittedRef.current = sig;
    const ok = await patchProject({ folder: folder.path, copyFiles: parsedCopyPatterns }, setCopyFilesError);
    if (!ok && submittedRef.current === sig) submittedRef.current = undefined;
    if (mountedRef.current) setSavingCopyFiles(false);
  };

  return (
    <section {...stylex.props(settingsStyles.card, projectSettingsStyles.scriptCard)} aria-label={t("project.copyFiles")}>
      <span {...stylex.props(settingsStyles.label)}>
        <b {...stylex.props(settingsStyles.labelTitle)}>{t("project.copyFiles")}</b>
        <small {...stylex.props(settingsStyles.labelDesc)}>{t("project.copyFilesSub")}</small>
      </span>
      <TextArea
        aria-label={t("project.copyFiles")}
        inputXstyle={sharedStyles.mono}
        minRows={3}
        maxRows={8}
        value={copyFilesText}
        placeholder={".env.local\napps/*/.env\n*.secret.json"}
        onChange={(e) => setCopyFilesText(e.target.value)}
        onSubmitShortcut={() => void saveCopyFiles()}
      />
      {(parsedCopyPatterns.length > 0 || copyPreview?.source === "worktreeinclude") && (
        <div {...stylex.props(styles.preview)} aria-live="polite">
          {copyPreviewLoading ? (
            <span {...stylex.props(styles.previewMeta)}>{t("project.copyFilesPreviewLoading")}</span>
          ) : copyPreviewError ? (
            <span {...stylex.props(styles.previewMeta, settingsStyles.errorText)}>{copyPreviewError}</span>
          ) : copyPreview?.overLimit ? (
            <div {...stylex.props(projectSettingsStyles.warnBanner)} role="alert">
              <Icon icon={IconExclamationTriangle} className={stylex.props(projectSettingsStyles.warnBannerIcon).className} />
              <span>{copyPreview.overLimit}</span>
            </div>
          ) : copyPreview && copyPreview.totalFiles > 0 ? (
            <>
              <div {...stylex.props(styles.previewMeta)}>
                {t(copyPreview.source === "worktreeinclude" ? "project.copyFilesIncludeSummary" : "project.copyFilesMatchSummary", {
                  count: copyPreview.totalFiles,
                  size: formatBytes(copyPreview.totalBytes),
                })}
              </div>
              <ScrollArea maxHeight={156} fade>
                <ul {...stylex.props(styles.previewList)}>
                  {copyPreview.files.map((f) => (
                    <li key={f.path} {...stylex.props(styles.previewListItem)}>
                      <span {...stylex.props(styles.previewListPath, sharedStyles.mono)}>{f.path}</span>
                      <small {...stylex.props(styles.previewListSize, sharedStyles.mono)}>{formatBytes(f.size)}</small>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            </>
          ) : (
            <span {...stylex.props(styles.previewMeta)}>{t("project.copyFilesNoMatch")}</span>
          )}
        </div>
      )}
      <div {...stylex.props(projectSettingsStyles.scriptFoot)}>
        <span {...stylex.props(projectSettingsStyles.footStatus)}>
          {copyFilesError ? (
            <span {...stylex.props(settingsStyles.errorText)}>{copyFilesError}</span>
          ) : copyFilesDirty ? (
            t("project.unsavedShortcut")
          ) : (
            t("project.copyFilesHint")
          )}
        </span>
        <span {...stylex.props(settingsStyles.control)}>
          {copyFilesDirty && (
            <Button
              size="sm"
              variant="secondary"
              disabled={savingCopyFiles}
              onClick={() => {
                setCopyFilesText(detail.copyFiles.join("\n"));
                setCopyFilesError("");
                setCopyPreviewError("");
              }}
            >
              {t("project.reset")}
            </Button>
          )}
          <Button size="sm" loading={savingCopyFiles} disabled={!copyFilesDirty} onClick={() => void saveCopyFiles()}>
            {t("settings.save")}
          </Button>
        </span>
      </div>
    </section>
  );
}

const styles = stylex.create({
  preview: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    paddingBlock: 10,
    paddingInline: 12,
    borderRadius: radii.sm,
    backgroundColor: colors.tray,
    boxShadow: shadows.hairlineInset,
  },
  previewMeta: {
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.muted,
  },
  previewList: {
    listStyle: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
  previewListItem: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    fontSize: fontSize.small,
    lineHeight: lineHeight.small,
    color: colors.ink,
  },
  previewListPath: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  previewListSize: {
    flexShrink: 0,
    color: colors.muted,
  },
});
