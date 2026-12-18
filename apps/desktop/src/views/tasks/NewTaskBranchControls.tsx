// Branch, worktree (single-repo or multi-repo), and extra-directory pills for NewTaskDialog when work starts in a project.
import * as stylex from "@stylexjs/stylex";
import { useQueries } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { DropdownMenu, type DropdownMenuItem, onMenuSearchKeyDown } from "@/components/ui/Menu";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconBranch, IconChevronDownMedium, IconFolder1, IconFolderAddRight, IconImac } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, radii } from "@/theme/tokens.stylex";
import type { GookoClient, ProjectInfo, SessionFolderWorktreeInput } from "../../client.ts";
import { shortHome } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon, IconBoltFill } from "../../icon.tsx";
import { newTaskPillStyles } from "./newTaskPill.styles.ts";

type RepoBranches = { current?: string; branches: string[] };
const NO_BRANCHES: RepoBranches = { branches: [] };

export interface RepoBranchState {
  worktree: boolean;
  base?: string;
  branchName: string;
}

export interface ProjectRunOptions {
  worktree: boolean;
  base?: string;
  branchName: string;
  skipSetup: boolean;
  repoConfigs: Record<string, RepoBranchState>;
  extraDirs: string[];
}

export function initialRunOptions(project: ProjectInfo | undefined): ProjectRunOptions {
  const gitFolders = (project?.folders ?? []).filter((f) => f.git);
  const hasDefaultWt = gitFolders.some((f) => f.defaultWorktree);
  const repoConfigs: Record<string, RepoBranchState> = {};
  for (let i = 0; i < gitFolders.length; i += 1) {
    const f = gitFolders[i]!;
    const defaultOn = f.defaultWorktree || Boolean(project?.worktree && !hasDefaultWt && i === 0);
    repoConfigs[f.path] = { worktree: defaultOn, base: f.base, branchName: "" };
  }
  return {
    worktree: Boolean(project?.worktree),
    base: undefined,
    branchName: "",
    skipSetup: false,
    repoConfigs,
    extraDirs: [],
  };
}

export function buildCreateSessionWorktreeParams(project: ProjectInfo, options: ProjectRunOptions) {
  const gitFolders = (project.folders ?? []).filter((f) => f.git);
  const isMultiGit = gitFolders.length > 1;
  const trimmedBranch = options.branchName.trim();
  const activeWorktreeCount = options.worktree ? gitFolders.filter((f) => options.repoConfigs[f.path]?.worktree ?? f.defaultWorktree).length : 0;
  let folderWorktrees: SessionFolderWorktreeInput[] | undefined;
  if (isMultiGit && options.worktree) {
    folderWorktrees = gitFolders.map((f) => {
      const cfg = options.repoConfigs[f.path];
      const enabled = cfg?.worktree ?? f.defaultWorktree;
      return {
        repo: f.path,
        worktree: enabled,
        ...(enabled && cfg?.base ? { base: cfg.base } : {}),
        ...(enabled && cfg?.branchName.trim() ? { branch: cfg.branchName.trim() } : {}),
      };
    });
  }
  return {
    worktree: project.hasGit ? (isMultiGit ? options.worktree && activeWorktreeCount > 0 : options.worktree) : false,
    base: project.hasGit && !isMultiGit && options.worktree ? options.base : undefined,
    branch: project.hasGit && !isMultiGit && options.worktree && trimmedBranch ? trimmedBranch : undefined,
    folderWorktrees: folderWorktrees?.length ? folderWorktrees : undefined,
    skipSetup: project.hasGit && options.worktree && options.skipSetup ? true : undefined,
    extraDirs: options.extraDirs,
  };
}

export function NewTaskBranchControls({
  client,
  project,
  projects,
  options,
  onChange,
}: {
  readonly client: GookoClient;
  readonly project: ProjectInfo;
  readonly projects: readonly ProjectInfo[];
  readonly options: ProjectRunOptions;
  readonly onChange: (next: ProjectRunOptions) => void;
}) {
  const t = useT();
  const [branchSearch, setBranchSearch] = useState("");
  const [configureOpen, setConfigureOpen] = useState(false);

  const gitFolders = useMemo(() => (project.folders ?? []).filter((f) => f.git), [project.folders]);
  const isMultiGit = gitFolders.length > 1;
  const firstGitFolder = gitFolders[0];
  const hasSetupScript = Boolean(project.folders.some((f) => f.git && f.setupFile));

  const branchQueries = useQueries({
    queries: gitFolders.map((folder, index) => ({
      queryKey: ["new-task", "branches", project.id, folder.path],
      queryFn: () => client.request<RepoBranches>("project_branches", { project: project.id, repo: folder.path }),
      enabled: index === 0 || (configureOpen && isMultiGit),
    })),
  });
  const branches = branchQueries[0]?.data ?? NO_BRANCHES;
  const branchesLoading = branchQueries[0]?.isLoading ?? false;

  const baseLabel = options.base ?? firstGitFolder?.base ?? branches.current ?? "";
  const trimmedBranch = options.branchName.trim();
  const branchChipLabel = options.worktree
    ? trimmedBranch
      ? `${trimmedBranch} ← ${baseLabel || t("new.worktree")}`
      : baseLabel || t("new.worktree")
    : branches.current
      ? `${t("new.modeLocalPlain")} · ${branches.current}`
      : t("new.modeLocalPlain");
  const warmChip = Boolean(options.worktree && !options.skipSetup && project.warmReady && (!options.base || options.base === project.base));

  const branchItems = useMemo<DropdownMenuItem[]>(() => {
    const toggleItem: DropdownMenuItem = {
      label: t("new.worktree"),
      type: "checkbox",
      checked: options.worktree,
      keepOpen: true,
      onSelect: () => onChange({ ...options, worktree: !options.worktree }),
    };
    if (!options.worktree) {
      return [toggleItem, { label: t("new.localBranchHint"), divider: true, disabled: true }];
    }
    const topItems: DropdownMenuItem[] = [toggleItem];
    if (firstGitFolder?.setupFile) {
      topItems.push({
        label: t("new.skipSetup"),
        type: "checkbox",
        checked: options.skipSetup,
        keepOpen: true,
        onSelect: () => onChange({ ...options, skipSetup: !options.skipSetup }),
      });
    }
    if (branchesLoading) return [...topItems, { label: t("chat.loading"), divider: true, disabled: true }];
    const query = branchSearch.trim().toLowerCase();
    const list = branches.branches.filter((b) => !query || b.toLowerCase().includes(query)).slice(0, 60);
    if (!list.length) return [...topItems, { label: t("new.noBranches"), divider: true, disabled: true }];
    return [
      ...topItems,
      ...list.map((b, i) => ({
        label: b,
        type: "radio" as const,
        divider: i === 0,
        checked: b === baseLabel,
        onSelect: () => onChange({ ...options, base: b }),
      })),
    ];
  }, [options, onChange, firstGitFolder?.setupFile, branchesLoading, branches.branches, branchSearch, baseLabel, t]);

  const activeWorktreeCount = useMemo(() => {
    if (!options.worktree) return 0;
    return gitFolders.filter((f) => options.repoConfigs[f.path]?.worktree ?? f.defaultWorktree).length;
  }, [options.worktree, options.repoConfigs, gitFolders]);

  const multiModeItems = useMemo<DropdownMenuItem[]>(() => {
    const repoNames = gitFolders.map((f) => `${f.name}/`).join(", ");
    const items: DropdownMenuItem[] = [
      {
        label: t("new.modeLocalPlain"),
        description: t("new.localAllHint", { repos: repoNames }),
        type: "radio",
        checked: !options.worktree,
        onSelect: () => onChange({ ...options, worktree: false }),
      },
      {
        label: t("new.modeWorktreePlain"),
        description: t("new.worktreeAllHint"),
        type: "radio",
        checked: options.worktree,
        onSelect: () => {
          const anyOn = gitFolders.some((f) => options.repoConfigs[f.path]?.worktree ?? f.defaultWorktree);
          if (anyOn || gitFolders.length === 0) {
            onChange({ ...options, worktree: true });
            return;
          }
          const first = gitFolders[0]!;
          onChange({
            ...options,
            worktree: true,
            repoConfigs: {
              ...options.repoConfigs,
              [first.path]: { ...(options.repoConfigs[first.path] ?? { base: first.base, branchName: "" }), worktree: true },
            },
          });
        },
      },
    ];
    if (options.worktree && hasSetupScript) {
      items.push({
        label: t("new.skipSetup"),
        type: "checkbox",
        divider: true,
        checked: options.skipSetup,
        keepOpen: true,
        onSelect: () => onChange({ ...options, skipSetup: !options.skipSetup }),
      });
    }
    return items;
  }, [gitFolders, options, onChange, hasSetupScript, t]);

  const otherProjects = useMemo(() => projects.filter((p) => p.id !== project.id), [project.id, projects]);
  const extraDirItems = useMemo<DropdownMenuItem[]>(
    () =>
      otherProjects.map((p) => ({
        label: p.title,
        description: shortHome(p.path),
        type: "checkbox" as const,
        checked: options.extraDirs.includes(p.id),
        keepOpen: true,
        onSelect: () =>
          onChange({
            ...options,
            extraDirs: options.extraDirs.includes(p.id) ? options.extraDirs.filter((d) => d !== p.id) : [...options.extraDirs, p.id],
          }),
      })),
    [otherProjects, options, onChange],
  );
  const projectLinkedCount = Math.max(0, project.folders.length - 1);
  const extraTooltip = options.extraDirs.length
    ? options.extraDirs.map((d) => projects.find((p) => p.id === d)?.title ?? d).join(", ")
    : projectLinkedCount > 0
      ? t("new.projectFoldersHint", { count: projectLinkedCount })
      : t("new.extraDirsHint");

  return (
    <>
      {project.hasGit && !isMultiGit && (
        <DropdownMenu
          aria-label={t("new.base")}
          items={branchItems}
          width={260}
          onOpenChange={(open) => {
            if (!open) setBranchSearch("");
          }}
          header={
            options.worktree ? (
              <div {...stylex.props(newTaskPillStyles.menuHead)}>
                <TextField
                  size="sm"
                  inputXstyle={sharedStyles.mono}
                  aria-label={t("new.customBranchPlaceholder", { prefix: project.branchPrefix || "feat/" })}
                  placeholder={t("new.customBranchPlaceholder", { prefix: project.branchPrefix || "feat/" })}
                  value={options.branchName}
                  spellCheck={false}
                  clearable
                  onClear={() => onChange({ ...options, branchName: "" })}
                  onChange={(e) => onChange({ ...options, branchName: e.target.value })}
                />
                <TextField
                  size="sm"
                  aria-label={t("new.searchBranches")}
                  placeholder={t("new.searchBranches")}
                  value={branchSearch}
                  clearable
                  onClear={() => setBranchSearch("")}
                  onChange={(e) => setBranchSearch(e.target.value)}
                  onKeyDown={onMenuSearchKeyDown(true)}
                />
              </div>
            ) : undefined
          }
          trigger={({ open, triggerProps }) => (
            <Tooltip content={warmChip ? `${branchChipLabel} · ${t("new.warmReadyShort")}` : branchChipLabel}>
              <button
                type="button"
                {...stylex.props(newTaskPillStyles.pill, options.worktree && newTaskPillStyles.pillActive, open && newTaskPillStyles.pillOpen)}
                {...triggerProps}
              >
                <Icon icon={IconBranch} size={13} className={stylex.props(newTaskPillStyles.pillIcon).className} />
                <span {...stylex.props(newTaskPillStyles.pillLabel)}>{branchChipLabel}</span>
                {options.worktree && options.skipSetup && <span {...stylex.props(styles.pillTag)}>{t("new.skipSetupShort")}</span>}
                {warmChip && (
                  <span {...stylex.props(styles.pillWarm)} role="img" aria-label={t("new.warmReadyShort")}>
                    <Icon icon={IconBoltFill} size={11} />
                  </span>
                )}
                <Icon icon={IconChevronDownMedium} size={11} className={stylex.props(newTaskPillStyles.pillCaret).className} />
              </button>
            </Tooltip>
          )}
        />
      )}
      {project.hasGit && isMultiGit && (
        <>
          <DropdownMenu
            aria-label={t("new.worktree")}
            items={multiModeItems}
            width={280}
            trigger={({ open, triggerProps }) => (
              <button
                type="button"
                {...stylex.props(newTaskPillStyles.pill, options.worktree && newTaskPillStyles.pillActive, open && newTaskPillStyles.pillOpen)}
                {...triggerProps}
              >
                <Icon icon={options.worktree ? IconBranch : IconImac} size={13} className={stylex.props(newTaskPillStyles.pillIcon).className} />
                <span {...stylex.props(newTaskPillStyles.pillLabel)}>
                  {options.worktree
                    ? activeWorktreeCount > 1
                      ? t("new.worktreeSummary", { count: activeWorktreeCount })
                      : t("new.modeWorktreePlain")
                    : t("new.modeLocalPlain")}
                </span>
                {options.worktree && options.skipSetup && <span {...stylex.props(styles.pillTag)}>{t("new.skipSetupShort")}</span>}
                <Icon icon={IconChevronDownMedium} size={11} className={stylex.props(newTaskPillStyles.pillCaret).className} />
              </button>
            )}
          />
          {options.worktree && (
            <button type="button" {...stylex.props(newTaskPillStyles.pill)} onClick={() => setConfigureOpen(true)}>
              <Icon icon={IconBranch} size={13} className={stylex.props(newTaskPillStyles.pillIcon).className} />
              <span {...stylex.props(newTaskPillStyles.pillLabel)}>{t("new.configureBranches")}</span>
            </button>
          )}
        </>
      )}
      {otherProjects.length > 0 && (
        <DropdownMenu
          aria-label={t("new.extraDirs")}
          title={t("new.extraDirs")}
          items={extraDirItems}
          width={280}
          align="end"
          trigger={({ open, triggerProps }) => (
            <Tooltip content={extraTooltip}>
              <button
                type="button"
                {...stylex.props(
                  newTaskPillStyles.pill,
                  options.extraDirs.length === 0 && newTaskPillStyles.pillGhost,
                  options.extraDirs.length === 0 && newTaskPillStyles.pillIconOnly,
                  options.extraDirs.length > 0 && newTaskPillStyles.pillActive,
                  open && newTaskPillStyles.pillOpen,
                )}
                aria-label={t("new.extraDirs")}
                {...triggerProps}
              >
                <Icon icon={IconFolderAddRight} size={13} className={stylex.props(newTaskPillStyles.pillIcon).className} />
                {options.extraDirs.length > 0 && <span {...stylex.props(newTaskPillStyles.pillLabel)}>+{options.extraDirs.length}</span>}
              </button>
            </Tooltip>
          )}
        />
      )}
      {configureOpen && isMultiGit && (
        <Dialog
          open
          onOpenChange={(open) => !open && setConfigureOpen(false)}
          title={t("new.configureBranchesTitle")}
          description={t("new.configureBranchesHint")}
          size="md"
          closeButton
          closeLabel={t("common.close")}
          footer={<Button onClick={() => setConfigureOpen(false)}>{t("new.done")}</Button>}
        >
          <div {...stylex.props(styles.configureList)}>
            {gitFolders.map((folder, index) => {
              const cfg = options.repoConfigs[folder.path] ?? { worktree: folder.defaultWorktree, base: folder.base, branchName: "" };
              const listed = branchQueries[index]?.data;
              const list = listed?.branches ?? [];
              const baseVal = cfg.base ?? folder.base ?? listed?.current ?? "";
              const selectOptions = [...new Set([baseVal, ...list].filter(Boolean))].slice(0, 80).map((b) => ({ value: b, label: b }));
              return (
                <div key={folder.path} {...stylex.props(styles.configureRow, index === gitFolders.length - 1 && styles.configureRowLast)}>
                  <div {...stylex.props(styles.configureTop)}>
                    <span {...stylex.props(styles.configureRepo)} title={folder.path}>
                      <Icon icon={IconFolder1} size={14} className={stylex.props(newTaskPillStyles.pillIcon).className} />
                      <span {...stylex.props(styles.configureRepoName)}>{folder.name}/</span>
                      {(folder.primary || !cfg.worktree) && (
                        <StatusText dot={false}>
                          {[folder.primary && t("project.primary"), !cfg.worktree && t("new.referenceOnly")].filter(Boolean).join(" · ")}
                        </StatusText>
                      )}
                    </span>
                    <Switch
                      aria-label={`${folder.name} — ${t("new.worktree")}`}
                      checked={cfg.worktree}
                      onCheckedChange={(next) => {
                        const nextConfigs = { ...options.repoConfigs, [folder.path]: { ...cfg, worktree: next } };
                        const remainingOn = gitFolders.some((g) => nextConfigs[g.path]?.worktree ?? g.defaultWorktree);
                        onChange({ ...options, repoConfigs: nextConfigs, worktree: remainingOn ? options.worktree : false });
                        if (!remainingOn) setConfigureOpen(false);
                      }}
                    />
                  </div>
                  {cfg.worktree && (
                    <div {...stylex.props(styles.configureControls)}>
                      <Select
                        size="sm"
                        aria-label={t("project.baseForFolder", { name: folder.name })}
                        value={baseVal}
                        placeholder={t("new.base")}
                        options={selectOptions}
                        onChange={(value) => onChange({ ...options, repoConfigs: { ...options.repoConfigs, [folder.path]: { ...cfg, base: value } } })}
                      />
                      <TextField
                        size="sm"
                        inputXstyle={sharedStyles.mono}
                        aria-label={t("new.customBranchPlaceholder", { prefix: project.branchPrefix || "feat/" })}
                        placeholder={t("new.customBranchPlaceholder", { prefix: project.branchPrefix || "feat/" })}
                        value={cfg.branchName}
                        spellCheck={false}
                        onChange={(e) =>
                          onChange({ ...options, repoConfigs: { ...options.repoConfigs, [folder.path]: { ...cfg, branchName: e.target.value } } })
                        }
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Dialog>
      )}
    </>
  );
}

const styles = stylex.create({
  pillTag: {
    flex: "none",
    paddingInline: 4,
    borderRadius: radii.xs,
    backgroundColor: colors.wash,
    color: colors.muted,
    fontSize: 11,
  },
  pillWarm: { display: "inline-flex", flex: "none", color: colors.warn },
  configureList: { display: "flex", flexDirection: "column", gap: 12 },
  configureRow: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  configureRowLast: { paddingBottom: 0, borderBottomWidth: 0 },
  configureTop: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 },
  configureRepo: { display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 },
  configureRepoName: { fontSize: 13.5, fontWeight: 500, color: colors.strong },
  configureControls: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 },
});
