// Basic info, multi-folder Source folders management, and Git/worktree defaults section for ProjectSettingsView.
// The Git part goes where the page puts it (wrapGit): with the other code settings, folded away.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { cardLine } from "@/components/ui/card.styles";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { Select } from "@/components/ui/Select";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import {
  IconCheckmark2,
  IconCircleInfo,
  IconCrossMedium,
  IconFolder1,
  IconFolderAddRight,
  IconMagnifyingGlass,
  IconSquareBehindSquare1,
} from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { SettingsSectionHeader } from "@/views/settings/SettingsHeader";
import { settingsStyles } from "@/views/settings/settings.styles";
import { type GookoClient, type ProjectDetail, type ProjectFolderInfo, useClient } from "../../client.ts";
import { shortHome } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";

export interface ProjectBasicGitSectionProps {
  client: GookoClient;
  detail: ProjectDetail;
  branches: readonly string[];
  patchProject: (patch: Record<string, unknown>, onErr?: (msg: string) => void, quiet?: boolean) => Promise<boolean>;
  /** Shown after the source folders, before the Git part */
  between?: ReactNode;
  /** Places the Git part (defaults to right after the rest) */
  wrapGit?: (git: ReactNode) => ReactNode;
}

function serializeFolders(folders: readonly ProjectFolderInfo[]) {
  return folders.map((f, index) => ({
    path: f.path,
    ...(f.base ? { base: f.base } : {}),
    ...(index > 0 && f.git ? { worktree: f.defaultWorktree } : {}),
  }));
}

export function ProjectBasicGitSection({ client, detail, branches, patchProject, between, wrapGit = (git) => git }: ProjectBasicGitSectionProps) {
  const t = useT();
  const liveWarmReady = useClient(client, () => client.projects.find((p) => p.id === detail.id)?.warmReady);

  const [title, setTitle] = useState(detail.title);
  const [branchPrefix, setBranchPrefix] = useState(detail.branchPrefix);
  const [baseDraft, setBaseDraft] = useState(detail.base ?? "");
  const [addFolderOpen, setAddFolderOpen] = useState(false);
  const [hostFolders, setHostFolders] = useState<{ path: string; name: string; git: boolean }[]>([]);
  const [loadingHostFolders, setLoadingHostFolders] = useState(false);
  const [folderQuery, setFolderQuery] = useState("");
  const [manualFolderPath, setManualFolderPath] = useState("");
  const [folderBusy, setFolderBusy] = useState(false);

  const prevRef = useRef(detail);
  const submittedRef = useRef<{ title?: string; branchPrefix?: string; base?: string }>({});

  useEffect(() => {
    const prev = prevRef.current;
    const sameProject = prev.id === detail.id;
    const samePrimary = sameProject && prev.path === detail.path;
    const sub = submittedRef.current;

    setTitle((cur) => (!sameProject || cur === prev.title || (sub.title !== undefined && cur.trim() === sub.title) ? detail.title : cur));
    setBranchPrefix((cur) =>
      !sameProject || cur === prev.branchPrefix || (sub.branchPrefix !== undefined && cur === sub.branchPrefix) ? detail.branchPrefix : cur,
    );
    setBaseDraft((cur) => (!samePrimary || cur === (prev.base ?? "") || (sub.base !== undefined && cur.trim() === sub.base) ? (detail.base ?? "") : cur));

    if (!sameProject) {
      submittedRef.current = {};
      setAddFolderOpen(false);
    } else {
      if (sub.title !== undefined && detail.title === sub.title) sub.title = undefined;
      if (sub.branchPrefix !== undefined && detail.branchPrefix === sub.branchPrefix) sub.branchPrefix = undefined;
      if (!samePrimary || (sub.base !== undefined && (detail.base ?? "") === sub.base)) sub.base = undefined;
    }
    prevRef.current = detail;
  }, [detail]);

  const [browseError, setBrowseError] = useState("");
  useEffect(() => {
    if (!addFolderOpen || hostFolders.length > 0) return;
    let live = true;
    setLoadingHostFolders(true);
    setBrowseError("");
    client
      .request<{ folders: { path: string; name: string; git: boolean }[] }>("browse")
      .then((res) => live && setHostFolders(res.folders))
      .catch((reason) => {
        if (live) setBrowseError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => live && setLoadingHostFolders(false));
    return () => {
      live = false;
    };
  }, [addFolderOpen, hostFolders.length, client]);

  const existingFolderPaths = useMemo(() => new Set(detail.folders.map((f) => f.path)), [detail.folders]);
  const browseChoices = useMemo(() => {
    const q = folderQuery.trim().toLowerCase();
    return hostFolders.filter((f) => !existingFolderPaths.has(f.path) && (!q || f.name.toLowerCase().includes(q)));
  }, [hostFolders, existingFolderPaths, folderQuery]);

  const saveTitle = async () => {
    const trimmed = title.trim();
    if (!trimmed) {
      setTitle(detail.title);
      return;
    }
    if (trimmed === detail.title) return;
    submittedRef.current.title = trimmed;
    const ok = await patchProject({ title: trimmed });
    if (!ok && submittedRef.current.title === trimmed) submittedRef.current.title = undefined;
  };

  const saveBranchPrefix = async () => {
    if (branchPrefix === detail.branchPrefix) return;
    const nextPrefix = branchPrefix;
    submittedRef.current.branchPrefix = nextPrefix;
    const ok = await patchProject({ branchPrefix: nextPrefix });
    if (!ok && submittedRef.current.branchPrefix === nextPrefix) submittedRef.current.branchPrefix = undefined;
  };

  const saveBaseText = async () => {
    const trimmed = baseDraft.trim();
    if (trimmed === (detail.base ?? "")) return;
    submittedRef.current.base = trimmed;
    const ok = await patchProject({ base: trimmed });
    if (!ok && submittedRef.current.base === trimmed) submittedRef.current.base = undefined;
  };

  const addSourceFolder = async (folderPath: string) => {
    if (folderBusy) return;
    const clean = folderPath.trim().replace(/\/+$/, "");
    if (!clean) return;
    if (existingFolderPaths.has(clean)) {
      setManualFolderPath("");
      setFolderQuery("");
      return;
    }
    setFolderBusy(true);
    try {
      const next = [...serializeFolders(detail.folders), { path: clean }];
      const ok = await patchProject({ folders: next }, undefined, true);
      if (ok) {
        setManualFolderPath("");
        setFolderQuery("");
        setAddFolderOpen(false);
      }
    } finally {
      setFolderBusy(false);
    }
  };

  const promotePrimaryFolder = async (targetPath: string) => {
    if (folderBusy) return;
    const target = detail.folders.find((f) => f.path === targetPath);
    if (!target || target.primary) return;
    setFolderBusy(true);
    try {
      const reordered = [target, ...detail.folders.filter((f) => f.path !== targetPath)];
      await patchProject({ folders: serializeFolders(reordered) }, undefined, true);
    } finally {
      setFolderBusy(false);
    }
  };

  const removeSourceFolder = async (targetPath: string) => {
    if (folderBusy || detail.folders.length <= 1) return;
    setFolderBusy(true);
    try {
      const remaining = detail.folders.filter((f) => f.path !== targetPath);
      await patchProject({ folders: serializeFolders(remaining) }, undefined, true);
    } finally {
      setFolderBusy(false);
    }
  };

  const toggleSecondaryWorktree = async (targetPath: string, checked: boolean) => {
    if (folderBusy) return;
    setFolderBusy(true);
    try {
      const updated = detail.folders.map((f) => (f.path === targetPath ? { ...f, defaultWorktree: checked } : f));
      await patchProject({ folders: serializeFolders(updated) }, undefined, true);
    } finally {
      setFolderBusy(false);
    }
  };

  const branchOptions = useMemo(() => {
    const list = [...branches];
    if (detail.base && !list.includes(detail.base)) list.unshift(detail.base);
    return list.map((b) => ({ value: b, label: b }));
  }, [branches, detail.base]);

  const worktreeInherited = detail.worktrees.startsWith(`${detail.inherited.worktreeRoot}/`);

  return (
    <>
      <SettingsSectionHeader title={t("project.sectionBasic")} first />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("project.sectionBasic")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("project.name")}</b>
          </span>
          <TextField
            xstyle={settingsStyles.field}
            aria-label={t("project.name")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => void saveTitle()}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) e.currentTarget.blur();
            }}
          />
        </div>
      </section>

      <SettingsSectionHeader title={t("project.sourceFolders")} description={t("project.sourceFoldersHint")} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("project.sourceFolders")}>
        {detail.folders.map((folder) => (
          <div key={folder.path} {...stylex.props(sharedStyles.sourceFolderRow, cardLine.row, cardLine.roomy, styles.folderRow)}>
            <Icon icon={IconFolder1} className={stylex.props(sharedStyles.sourceFolderRowIcon).className} />
            <span {...stylex.props(sharedStyles.sourceFolderRowInfo)}>
              <span {...stylex.props(sharedStyles.sourceFolderRowName)} title={folder.path}>
                <span {...stylex.props(sharedStyles.sourceFolderRowLabel)}>{folder.name}</span>
                {folder.git && <StatusText dot={false}>{folder.base ? `${t("project.git")} · ${folder.base}` : t("project.git")}</StatusText>}
              </span>
              <span {...stylex.props(sharedStyles.mono, sharedStyles.sourceFolderRowPath)}>{shortHome(folder.path)}</span>
            </span>
            <span {...stylex.props(sharedStyles.sourceFolderRowActions)}>
              {folder.primary ? (
                <StatusText dot={false}>{t("project.primary")}</StatusText>
              ) : (
                <>
                  {folder.git && (
                    <Tooltip content={t("project.secondaryModeHint")} side="top">
                      <Button
                        size="sm"
                        disabled={folderBusy}
                        variant={folder.defaultWorktree ? "secondary" : "ghost"}
                        onClick={() => void toggleSecondaryWorktree(folder.path, !folder.defaultWorktree)}
                      >
                        {folder.defaultWorktree ? t("project.secondaryWorktree") : t("project.secondaryReference")}
                      </Button>
                    </Tooltip>
                  )}
                  <Button size="sm" variant="ghost" disabled={folderBusy} onClick={() => void promotePrimaryFolder(folder.path)}>
                    {t("project.makePrimary")}
                  </Button>
                </>
              )}
              <CopyPathButton path={folder.path} />
              {detail.folders.length > 1 && (
                <Tooltip content={t("project.removeFolder")}>
                  <IconButton
                    icon={IconCrossMedium}
                    size="sm"
                    disabled={folderBusy}
                    label={t("project.removeFolder")}
                    title=""
                    onClick={() => void removeSourceFolder(folder.path)}
                  />
                </Tooltip>
              )}
            </span>
          </div>
        ))}
        <button
          type="button"
          {...stylex.props(sharedStyles.sourceFolderAddRow, cardLine.row, cardLine.roomy, styles.folderRow)}
          aria-expanded={addFolderOpen}
          disabled={folderBusy}
          onClick={() => setAddFolderOpen((v) => !v)}
        >
          <Icon icon={IconFolderAddRight} />
          <span>{t("project.addFolder")}</span>
        </button>
        {addFolderOpen && (
          <div {...stylex.props(styles.pickerWrap)}>
            <div {...stylex.props(sharedStyles.sourceFolderPicker)}>
              <TextField
                autoFocus
                aria-label={t("project.search")}
                placeholder={t("project.search")}
                prefix={<Icon icon={IconMagnifyingGlass} />}
                value={folderQuery}
                onChange={(e) => setFolderQuery(e.target.value)}
                clearable
                onClear={() => setFolderQuery("")}
              />
              <ScrollArea maxHeight={180} fade xstyle={[sharedStyles.folderList, sharedStyles.folderListInPicker, styles.folderScrollArea]}>
                <div {...stylex.props(styles.folderScrollContent)}>
                  {loadingHostFolders ? (
                    <Loading label={t("chat.loading")} xstyle={sharedStyles.folderSkeleton}>
                      <Skeleton width="60%" height={16} />
                      <Skeleton width="74%" height={16} />
                    </Loading>
                  ) : browseError ? (
                    <p role="alert" {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>
                      {browseError}
                    </p>
                  ) : (
                    <>
                      {browseChoices.map((f) => (
                        <button key={f.path} type="button" {...stylex.props(sharedStyles.folder)} onClick={() => void addSourceFolder(f.path)}>
                          <span>{f.name}</span>
                          <small {...stylex.props(sharedStyles.folderSmall)}>{f.git ? t("project.git") : t("project.folder")}</small>
                        </button>
                      ))}
                      {browseChoices.length === 0 && <EmptyState bare title={t("project.none")} xstyle={sharedStyles.folderNone} />}
                    </>
                  )}
                </div>
              </ScrollArea>
              <div {...stylex.props(sharedStyles.sourceFolderManual)}>
                <TextField
                  size="sm"
                  inputXstyle={sharedStyles.mono}
                  aria-label={t("project.path")}
                  spellCheck={false}
                  value={manualFolderPath}
                  onChange={(e) => setManualFolderPath(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                      e.preventDefault();
                      void addSourceFolder(manualFolderPath);
                    }
                  }}
                  placeholder="/Users/…/Code/my-module"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  loading={folderBusy}
                  disabled={folderBusy || !manualFolderPath.trim()}
                  onClick={() => void addSourceFolder(manualFolderPath)}
                >
                  {t("project.addPath")}
                </Button>
              </div>
            </div>
          </div>
        )}
      </section>

      {between}

      {wrapGit(
        <>
          <SettingsSectionHeader title={t("project.sectionGit")} />
          {detail.hasGit ? (
            <section {...stylex.props(settingsStyles.card)} aria-label={t("project.sectionGit")}>
              <div {...stylex.props(settingsStyles.row)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>{t("project.worktreeDefault")}</b>
                  <small {...stylex.props(settingsStyles.labelDesc)}>{t("project.worktreeDefaultHint")}</small>
                </span>
                <Switch
                  aria-label={t("project.worktreeDefault")}
                  checked={detail.worktree}
                  onCheckedChange={(next) => {
                    const checked = next;
                    void patchProject(checked ? { worktree: true } : { worktree: false, warmPool: false }, undefined, true);
                  }}
                />
              </div>
              {detail.git && (detail.worktree || detail.warmPool) && (
                <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                  <span {...stylex.props(settingsStyles.label)}>
                    <b {...stylex.props(settingsStyles.labelTitle)}>
                      {t("project.warmPool")}
                      {detail.warmPool && (
                        <StatusText tone={(liveWarmReady ?? detail.warmReady) ? "ok" : "muted"}>
                          {(liveWarmReady ?? detail.warmReady) ? t("project.warmPoolReady") : t("project.warmPoolWarming")}
                        </StatusText>
                      )}
                    </b>
                    <small {...stylex.props(settingsStyles.labelDesc)}>{t("project.warmPoolHint")}</small>
                  </span>
                  <Switch
                    aria-label={t("project.warmPool")}
                    checked={detail.warmPool}
                    onCheckedChange={(next) => void patchProject({ warmPool: next }, undefined, true)}
                  />
                </div>
              )}
              {detail.git && (
                <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                  <span {...stylex.props(settingsStyles.label)}>
                    <b {...stylex.props(settingsStyles.labelTitle)}>{t("project.base")}</b>
                    <small {...stylex.props(settingsStyles.labelDesc)}>{t("project.baseHint")}</small>
                  </span>
                  {branchOptions.length > 0 ? (
                    <Select
                      xstyle={settingsStyles.field}
                      aria-label={t("project.base")}
                      value={detail.base ?? ""}
                      placeholder="upstream/main"
                      options={branchOptions}
                      onChange={(value) => void patchProject({ base: value }, undefined, true)}
                    />
                  ) : (
                    <TextField
                      xstyle={settingsStyles.field}
                      inputXstyle={sharedStyles.mono}
                      aria-label={t("project.base")}
                      value={baseDraft}
                      placeholder="upstream/main"
                      spellCheck={false}
                      onChange={(e) => setBaseDraft(e.target.value)}
                      onBlur={() => void saveBaseText()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) e.currentTarget.blur();
                      }}
                    />
                  )}
                </div>
              )}
              <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>{t("project.autoFollowPrs")}</b>
                </span>
                <Select
                  xstyle={settingsStyles.field}
                  aria-label={t("project.autoFollowPrs")}
                  value={detail.autoFollowPrs === undefined ? "inherit" : detail.autoFollowPrs ? "on" : "off"}
                  options={[
                    { value: "inherit", label: t(detail.inherited.autoFollowPrs ? "project.autoFollowInheritOn" : "project.autoFollowInheritOff") },
                    { value: "on", label: t("project.autoFollowOn") },
                    { value: "off", label: t("project.autoFollowOff") },
                  ]}
                  onChange={(value) => void patchProject({ autoFollowPrs: value === "inherit" ? null : value === "on" }, undefined, true)}
                />
              </div>
              <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>
                    {t("project.prefix")}
                    {detail.branchPrefix && <StatusText dot={false}>{t("project.customized")}</StatusText>}
                  </b>
                  {detail.branchPrefix && <small {...stylex.props(settingsStyles.labelDesc)}>{t("project.prefixCustomHint")}</small>}
                </span>
                <TextField
                  xstyle={settingsStyles.field}
                  inputXstyle={sharedStyles.mono}
                  aria-label={t("project.prefix")}
                  value={branchPrefix}
                  placeholder={detail.inherited.branchPrefix || "me/"}
                  spellCheck={false}
                  onChange={(e) => setBranchPrefix(e.target.value)}
                  onBlur={() => void saveBranchPrefix()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) e.currentTarget.blur();
                  }}
                />
              </div>
              <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>
                    {t("settings.worktreeRoot")}
                    {!worktreeInherited && <StatusText dot={false}>{t("project.customized")}</StatusText>}
                  </b>
                </span>
                <span {...stylex.props(settingsStyles.monoVal)}>{shortHome(detail.worktrees)}</span>
              </div>
            </section>
          ) : (
            <p {...stylex.props(settingsStyles.noteBox)}>
              <Icon icon={IconCircleInfo} className={stylex.props(settingsStyles.noteBoxIcon).className} />
              <span>{t("project.notGit")}</span>
            </p>
          )}
        </>,
      )}
    </>
  );
}

const styles = stylex.create({
  // The sides of a row in Settings.
  folderRow: { paddingInline: 16 },
  pickerWrap: { paddingInline: 16, paddingBottom: 16 },
  folderScrollArea: {
    overflowX: "hidden",
    overflowY: "hidden",
    padding: 0,
  },
  folderScrollContent: {
    display: "flex",
    flexDirection: "column",
    padding: 4,
  },
});

/** Copies a folder's path; its icon turns into a check for a moment. */
function CopyPathButton({ path }: { path: string }) {
  const t = useT();
  const { copied, copy } = useCopyFeedback();
  const label = copied ? t("session.copied") : t("session.copyPath");
  return (
    <Tooltip content={label}>
      <IconButton icon={copied ? IconCheckmark2 : IconSquareBehindSquare1} size="sm" label={label} title="" onClick={() => void copy(path)} />
    </Tooltip>
  );
}
