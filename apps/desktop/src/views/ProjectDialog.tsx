// Creating a multi-folder project (Codex-style Source folders list with Primary + Add folder picker).

import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { cardLine } from "@/components/ui/card.styles";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconButton } from "@/components/ui/IconButton";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCrossMedium, IconFolder1, IconFolderAddRight, IconMagnifyingGlass } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import type { HostFolder } from "../../../../src/shared/rpc-results.ts";
import type { GookoClient, ProjectInfo } from "../client.ts";
import { shortHome } from "../format.ts";
import { useHostPlace } from "../hostPlace.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";

interface SelectedFolder {
  path: string;
  name: string;
  git?: boolean;
}

export function ProjectDialog({
  client,
  projects: _projects,
  onClose,
  onAdded,
}: {
  client: GookoClient;
  projects: readonly ProjectInfo[];
  onClose: () => void;
  onAdded: (id: string) => void;
}) {
  const t = useT();
  const { isLocal, host } = useHostPlace(client);
  const [hostFolders, setHostFolders] = useState<readonly HostFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [manualPath, setManualPath] = useState("");
  const [selected, setSelected] = useState<SelectedFolder[]>([]);
  const [pickerOpen, setPickerOpen] = useState(true);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    client
      .request("browse")
      .then((answer) => live && setHostFolders(answer.folders))
      .catch((reason) => live && setError(String(reason instanceof Error ? reason.message : reason)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [client]);

  const selectedSet = useMemo(() => new Set(selected.map((f) => f.path)), [selected]);
  const trimmedQuery = query.trim().toLowerCase();
  const shown = useMemo(
    () => hostFolders.filter((f) => !selectedSet.has(f.path) && (!trimmedQuery || f.name.toLowerCase().includes(trimmedQuery))),
    [hostFolders, trimmedQuery, selectedSet],
  );
  const primaryName = selected[0]?.name || "";

  const addFolder = (folder: SelectedFolder) => {
    const clean = folder.path.trim().replace(/\/+$/, "");
    if (!clean) return;
    if (selectedSet.has(clean)) {
      setManualPath("");
      return;
    }
    const name = folder.name || clean.split("/").pop() || clean;
    setSelected((prev) => [...prev, { path: clean, name, git: folder.git }]);
    setQuery("");
    setManualPath("");
    setError("");
    if (selected.length === 0) setPickerOpen(false);
  };

  const addManual = () => {
    const clean = manualPath.trim().replace(/\/+$/, "");
    if (!clean) return;
    const matched = hostFolders.find((f) => f.path.replace(/\/+$/, "") === clean);
    addFolder({ path: clean, name: matched?.name ?? (clean.split("/").pop() || clean), git: matched?.git });
  };

  const promotePrimary = (path: string) => {
    setSelected((prev) => {
      const target = prev.find((f) => f.path === path);
      if (!target) return prev;
      return [target, ...prev.filter((f) => f.path !== path)];
    });
  };

  const removeFolder = (path: string) => {
    const next = selected.filter((f) => f.path !== path);
    setSelected(next);
    setError("");
    if (next.length === 0) setPickerOpen(true);
  };

  const save = async () => {
    if (busy || selected.length === 0) return;
    setBusy(true);
    setError("");
    try {
      const params: Record<string, unknown> = {
        folders: selected.map((f) => ({ path: f.path })),
      };
      if (title.trim()) params.title = title.trim();
      const answer = await client.request("save_project", params);
      if (mountedRef.current) onAdded(answer.id);
    } catch (reason) {
      if (mountedRef.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t("project.addTitle")}
      description={selected.length > 1 ? t("project.sourceFoldersHint") : isLocal ? undefined : t("project.chooseOnHost", { host })}
      size="md"
      closeButton
      closeLabel={t("common.close")}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={save} loading={busy} disabled={selected.length === 0}>
            {t("project.add")}
          </Button>
        </>
      }
    >
      <form
        {...stylex.props(sharedStyles.form)}
        onSubmit={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && selected.length > 0 && !busy) {
            e.preventDefault();
            void save();
          }
        }}
      >
        <TextField
          label={t("project.nameOptional")}
          prefix={<Icon icon={IconFolder1} />}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={primaryName || "my-app"}
        />

        <div {...stylex.props(sharedStyles.sourceFoldersSection)}>
          <div {...stylex.props(sharedStyles.sourceFoldersHead)}>
            <span {...stylex.props(sharedStyles.sourceFoldersLabel)}>{t("project.sourceFolders")}</span>
            {selected.length > 1 && <span {...stylex.props(sharedStyles.note)}>{t("project.folderCount", { count: selected.length })}</span>}
          </div>

          <Card flush>
            {selected.map((folder, index) => (
              <div key={folder.path} {...stylex.props(sharedStyles.sourceFolderRow, cardLine.row)}>
                <Icon icon={IconFolder1} className={stylex.props(sharedStyles.sourceFolderRowIcon).className} />
                <span {...stylex.props(sharedStyles.sourceFolderRowInfo)}>
                  <span {...stylex.props(sharedStyles.sourceFolderRowName)} title={folder.path}>
                    {folder.name}
                  </span>
                  <span {...stylex.props(sharedStyles.mono, sharedStyles.sourceFolderRowPath)}>{shortHome(folder.path)}</span>
                </span>
                <span {...stylex.props(sharedStyles.sourceFolderRowActions)}>
                  {index === 0 ? (
                    <StatusText dot={false}>{t("project.primary")}</StatusText>
                  ) : (
                    <Button size="sm" variant="ghost" onClick={() => promotePrimary(folder.path)}>
                      {t("project.makePrimary")}
                    </Button>
                  )}
                  <Tooltip content={t("project.removeFolder")}>
                    <IconButton icon={IconCrossMedium} size="sm" label={t("project.removeFolder")} title="" onClick={() => removeFolder(folder.path)} />
                  </Tooltip>
                </span>
              </div>
            ))}
            <button
              type="button"
              {...stylex.props(sharedStyles.sourceFolderAddRow, cardLine.row)}
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen((v) => !v)}
            >
              <Icon icon={IconFolderAddRight} />
              <span>{t("project.addFolder")}</span>
            </button>
          </Card>
        </div>

        {pickerOpen && (
          <div {...stylex.props(sharedStyles.sourceFolderPicker)}>
            <TextField
              autoFocus
              aria-label={t("project.search")}
              placeholder={t("project.search")}
              prefix={<Icon icon={IconMagnifyingGlass} />}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              clearable
              onClear={() => setQuery("")}
            />
            <ScrollArea maxHeight={200} fade xstyle={[sharedStyles.folderList, sharedStyles.folderListInPicker, styles.pickerScroll]}>
              <div {...stylex.props(styles.pickerScrollInner)}>
                {loading ? (
                  <Loading label={t("chat.loading")} xstyle={sharedStyles.folderSkeleton}>
                    <Skeleton width="62%" height={14} line />
                    <Skeleton width="78%" height={14} line />
                    <Skeleton width="54%" height={14} line />
                  </Loading>
                ) : (
                  <>
                    {shown.map((folder) => (
                      <button key={folder.path} type="button" {...stylex.props(sharedStyles.folder)} onClick={() => addFolder(folder)}>
                        <span>{folder.name}</span>
                        <small {...stylex.props(sharedStyles.folderSmall)}>{folder.git ? t("project.git") : t("project.folder")}</small>
                      </button>
                    ))}
                    {shown.length === 0 && <EmptyState bare title={t("project.none")} xstyle={sharedStyles.folderNone} />}
                  </>
                )}
              </div>
            </ScrollArea>
            <div {...stylex.props(sharedStyles.sourceFolderManual)}>
              <TextField
                inputXstyle={sharedStyles.mono}
                aria-label={t("project.path")}
                spellCheck={false}
                value={manualPath}
                onChange={(e) => setManualPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                    e.preventDefault();
                    addManual();
                  }
                }}
                placeholder="/Users/…/Code/my-app"
              />
              <Button variant="secondary" disabled={!manualPath.trim()} onClick={addManual}>
                {t("project.addPath")}
              </Button>
            </div>
          </div>
        )}
      </form>
      {error && <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{error}</p>}
    </Dialog>
  );
}

const styles = stylex.create({
  pickerScroll: {
    overflowX: "hidden",
    overflowY: "hidden",
    padding: 0,
  },
  pickerScrollInner: {
    display: "flex",
    flexDirection: "column",
    padding: 4,
  },
});
