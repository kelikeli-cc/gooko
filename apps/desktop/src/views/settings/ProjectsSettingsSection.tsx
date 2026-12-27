// Projects overview settings section: worktree defaults, browse roots, and project list links.

import * as stylex from "@stylexjs/stylex";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { ContextMenu } from "@/components/ui/Menu";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChevronRightMedium, IconCrossMedium, IconFolder1, IconPlusLarge, IconSettingsGear2, IconSquareBehindSquare1 } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { type GookoClient, type ProjectInfo, useClient } from "../../client.ts";
import { shortHome } from "../../format.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { SettingsSection } from "../Sidebar.tsx";
import { SettingsFold } from "./SettingsFold.tsx";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { TaskBehaviorSection } from "./TaskBehaviorSection.tsx";
import type { SettingsSnapshot } from "./types.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

export interface ProjectsSettingsSectionProps {
  client: GookoClient;
  projects: readonly ProjectInfo[];
  controller: SettingsSnapshotController;
  loadError: ReactNode;
  onSelectSection: (section: SettingsSection) => void;
  onAddProject: () => void;
}

export function ProjectsSettingsSection({ client, projects, controller, loadError, onSelectSection, onAddProject }: ProjectsSettingsSectionProps) {
  const t = useT();
  const { isLocal, host } = useHostPlace(client);
  const { snapshot, snapshotRef, loading, applySnapshot, enqueuePatch, patchServer, showToast } = controller;
  // The worktree defaults and the folders to browse are the shared setup: the owner's to change, everyone's to see.
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");
  const settings = snapshot?.settings;

  const [branchPrefix, setBranchPrefix] = useState(() => settings?.branchPrefix ?? "");
  const [worktreeRoot, setWorktreeRoot] = useState(() => (settings ? shortHome(settings.worktreeRoot) : ""));
  const [worktreeError, setWorktreeError] = useState("");

  const [addingRoot, setAddingRoot] = useState(false);
  const [addingRootBusy, setAddingRootBusy] = useState(false);
  const [newRoot, setNewRoot] = useState("");
  const [rootError, setRootError] = useState("");

  const prevSettingsRef = useRef(settings);
  const submittedRef = useRef<{ branchPrefix?: string; worktreeRoot?: string }>({});
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!settings) return;
    const prev = prevSettingsRef.current;
    const sub = submittedRef.current;
    setBranchPrefix((cur) =>
      !prev || cur === prev.branchPrefix || (sub.branchPrefix !== undefined && cur === sub.branchPrefix) ? settings.branchPrefix : cur,
    );
    setWorktreeRoot((cur) => {
      if (!prev || cur === shortHome(prev.worktreeRoot) || cur === prev.worktreeRoot || (sub.worktreeRoot !== undefined && cur.trim() === sub.worktreeRoot)) {
        setWorktreeError("");
        return shortHome(settings.worktreeRoot);
      }
      return cur;
    });
    if (sub.branchPrefix !== undefined && settings.branchPrefix === sub.branchPrefix) sub.branchPrefix = undefined;
    if (sub.worktreeRoot !== undefined && (shortHome(settings.worktreeRoot) === sub.worktreeRoot || settings.worktreeRoot === sub.worktreeRoot)) {
      sub.worktreeRoot = undefined;
    }
    prevSettingsRef.current = settings;
  }, [settings]);

  const saveBranchPrefix = async () => {
    const draft = branchPrefix;
    if (!snapshotRef.current?.settings || draft === snapshotRef.current.settings.branchPrefix) return;
    submittedRef.current.branchPrefix = draft;
    const ok = await enqueuePatch(async () => {
      const cur = snapshotRef.current?.settings;
      if (!cur || draft === cur.branchPrefix) return true;
      return patchServer({ branchPrefix: draft }, t("settings.saved"));
    });
    if (!ok && submittedRef.current.branchPrefix === draft) submittedRef.current.branchPrefix = undefined;
  };

  const saveWorktreeRoot = async () => {
    const curInitial = snapshotRef.current?.settings;
    if (!curInitial) return;
    const trimmed = worktreeRoot.trim();
    if (trimmed === shortHome(curInitial.worktreeRoot) || trimmed === curInitial.worktreeRoot) return;
    setWorktreeError("");
    submittedRef.current.worktreeRoot = trimmed;
    const ok = await enqueuePatch(async () => {
      const cur = snapshotRef.current?.settings;
      if (!cur || trimmed === shortHome(cur.worktreeRoot) || trimmed === cur.worktreeRoot) return true;
      try {
        const next = await client.request<SettingsSnapshot>("save_settings", { worktreeRoot: trimmed });
        applySnapshot(next);
        if (!mountedRef.current) return true;
        showToast(t("settings.saved"));
        return true;
      } catch (reason) {
        if (mountedRef.current) setWorktreeError(reason instanceof Error ? reason.message : String(reason));
        return false;
      }
    });
    if (!ok && submittedRef.current.worktreeRoot === trimmed) submittedRef.current.worktreeRoot = undefined;
  };

  const addBrowseRoot = async (e: FormEvent) => {
    e.preventDefault();
    if (addingRootBusy || !snapshotRef.current?.settings) return;
    const trimmed = newRoot.trim();
    if (!trimmed) return;
    setRootError("");
    setAddingRootBusy(true);
    try {
      await enqueuePatch(async () => {
        const cur = snapshotRef.current?.settings;
        if (!cur) return false;
        try {
          const next = await client.request<SettingsSnapshot>("save_settings", {
            browseRoots: [...cur.browseRoots, trimmed],
          });
          applySnapshot(next);
          if (!mountedRef.current) return true;
          setNewRoot("");
          setAddingRoot(false);
          return true;
        } catch (reason) {
          if (mountedRef.current) setRootError(reason instanceof Error ? reason.message : String(reason));
          return false;
        }
      });
    } finally {
      if (mountedRef.current) setAddingRootBusy(false);
    }
  };

  const copyPath = (path: string) =>
    void navigator.clipboard.writeText(path).then(
      () => toast.success(t("session.copied")),
      () => toast.error(t("error.generic")),
    );

  const [removingRoot, setRemovingRoot] = useState<string | null>(null);
  const removeBrowseRoot = async (target: string) => {
    if (removingRoot) return;
    setRemovingRoot(target);
    try {
      await enqueuePatch(async () => {
        const cur = snapshotRef.current?.settings;
        if (!cur) return false;
        return patchServer({ browseRoots: cur.browseRoots.filter((r) => r !== target) });
      });
    } finally {
      if (mountedRef.current) setRemovingRoot(null);
    }
  };

  return (
    <>
      <SettingsPageHeader
        title={t("settings.projects")}
        description={isLocal ? undefined : t("project.onHost", { host })}
        action={
          projects.length > 0 ? (
            <Button size="sm" variant="primary" icon={<Icon icon={IconPlusLarge} />} onClick={onAddProject}>
              {t("nav.addProject")}
            </Button>
          ) : undefined
        }
      />

      {projects.length === 0 ? (
        <EmptyState
          icon={IconFolder1}
          title={t("settings.projectListEmpty")}
          xstyle={settingsStyles.empty}
          action={
            <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} />} onClick={onAddProject}>
              {t("nav.addProject")}
            </Button>
          }
        />
      ) : (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.projectListSection")}>
          {projects.map((p, i) => (
            <ContextMenu
              key={p.id}
              aria-label={p.title}
              items={[
                { label: t("nav.projectSettings"), icon: IconSettingsGear2, onSelect: () => onSelectSection(`project:${p.id}`) },
                { label: t("session.copyPath"), icon: IconSquareBehindSquare1, onSelect: () => copyPath(p.path) },
              ]}
            >
              <button
                type="button"
                {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider, settingsStyles.rowBtn)}
                onClick={() => onSelectSection(`project:${p.id}`)}
              >
                <span {...stylex.props(settingsStyles.rowMain)}>
                  <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                    <Icon icon={IconFolder1} />
                  </span>
                  <span {...stylex.props(settingsStyles.label)}>
                    <b {...stylex.props(settingsStyles.labelTitle)}>{p.title}</b>
                    <small {...stylex.props(settingsStyles.labelDesc, sharedStyles.mono)}>{shortHome(p.path)}</small>
                  </span>
                </span>
                <span {...stylex.props(settingsStyles.control)}>
                  {!p.git && <StatusText dot={false}>{t("project.folder")}</StatusText>}
                  <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(settingsStyles.rowChevron).className} />
                </span>
              </button>
            </ContextMenu>
          ))}
        </section>
      )}

      <TaskBehaviorSection client={client} controller={controller} />

      {/* A failed load shows with its retry, not inside the closed fold. */}
      {!loading && !settings && loadError}
      <SettingsFold title={t("settings.projectsAdvanced")} desc={owner ? t("settings.projectsAdvancedSub") : t("settings.ownerManaged")}>
        {loading ? (
          <CardSkeleton rows={2} label={t("chat.loading")} />
        ) : settings ? (
          <>
            <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.worktreeSection")}>
              <div {...stylex.props(settingsStyles.row)}>
                <span {...stylex.props(settingsStyles.label)}>
                  <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.branchPrefix")}</b>
                  <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.branchPrefixHint")}</small>
                </span>
                <TextField
                  xstyle={settingsStyles.field}
                  inputXstyle={sharedStyles.mono}
                  aria-label={t("settings.branchPrefix")}
                  value={branchPrefix}
                  disabled={!owner}
                  placeholder="me/"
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
                  <b {...stylex.props(settingsStyles.labelTitle)}>{t("settings.worktreeRoot")}</b>
                  <small {...stylex.props(settingsStyles.labelDesc)}>{t("settings.worktreeRootHint")}</small>
                </span>
                <TextField
                  xstyle={settingsStyles.field}
                  inputXstyle={sharedStyles.mono}
                  aria-label={t("settings.worktreeRoot")}
                  value={worktreeRoot}
                  disabled={!owner}
                  error={worktreeError || undefined}
                  spellCheck={false}
                  onChange={(e) => {
                    setWorktreeRoot(e.target.value);
                    setWorktreeError("");
                  }}
                  onBlur={() => void saveWorktreeRoot()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) e.currentTarget.blur();
                  }}
                />
              </div>
            </section>

            <SettingsSectionHeader
              title={t("settings.browseRootsSection")}
              action={
                owner && !addingRoot ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Icon icon={IconPlusLarge} />}
                    onClick={() => {
                      setAddingRoot(true);
                      setRootError("");
                    }}
                  >
                    {t("settings.addRoot")}
                  </Button>
                ) : undefined
              }
            />

            {settings.browseRoots.length === 0 && !addingRoot ? (
              <EmptyState
                icon={IconFolder1}
                title={t("settings.browseRootsEmpty")}
                xstyle={settingsStyles.empty}
                action={
                  owner ? (
                    <Button size="sm" variant="secondary" icon={<Icon icon={IconPlusLarge} />} onClick={() => setAddingRoot(true)}>
                      {t("settings.addRoot")}
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <section {...stylex.props(settingsStyles.card)} aria-label={t("settings.browseRootsSection")}>
                {settings.browseRoots.map((root, i) => (
                  <div key={root} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
                    <span {...stylex.props(settingsStyles.rowMain)}>
                      <span {...stylex.props(settingsStyles.logo)} aria-hidden="true">
                        <Icon icon={IconFolder1} />
                      </span>
                      <span {...stylex.props(settingsStyles.label)}>
                        <b {...stylex.props(sharedStyles.mono, settingsStyles.labelTitle)}>{shortHome(root)}</b>
                      </span>
                    </span>
                    {owner && (
                      <Tooltip content={t("settings.removeRoot", { path: shortHome(root) })} side="left">
                        <IconButton
                          icon={IconCrossMedium}
                          size="sm"
                          label={t("settings.removeRoot", { path: shortHome(root) })}
                          title=""
                          disabled={removingRoot === root}
                          onClick={() => void removeBrowseRoot(root)}
                        />
                      </Tooltip>
                    )}
                  </div>
                ))}
                {addingRoot && (
                  <form
                    {...stylex.props(settingsStyles.row, settings.browseRoots.length > 0 && settingsStyles.rowDivider, settingsStyles.inlineForm)}
                    onSubmit={addBrowseRoot}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && !addingRootBusy) {
                        e.preventDefault();
                        setAddingRoot(false);
                        setNewRoot("");
                        setRootError("");
                      }
                    }}
                  >
                    <TextField
                      xstyle={settingsStyles.inlineField}
                      inputXstyle={sharedStyles.mono}
                      value={newRoot}
                      placeholder={t("settings.rootPlaceholder")}
                      error={rootError || undefined}
                      autoFocus
                      spellCheck={false}
                      onChange={(e) => {
                        setNewRoot(e.target.value);
                        setRootError("");
                      }}
                    />
                    <span {...stylex.props(settingsStyles.control)}>
                      <Button
                        size="md"
                        variant="secondary"
                        type="button"
                        disabled={addingRootBusy}
                        onClick={() => {
                          setAddingRoot(false);
                          setNewRoot("");
                          setRootError("");
                        }}
                      >
                        {t("common.cancel")}
                      </Button>
                      <Button size="md" type="submit" loading={addingRootBusy} disabled={!newRoot.trim()}>
                        {t("project.add")}
                      </Button>
                    </span>
                  </form>
                )}
              </section>
            )}
          </>
        ) : null}
      </SettingsFold>
    </>
  );
}
