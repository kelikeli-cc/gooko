// Picks one folder on the host for Gooko to set up as a project (GettingStartedCard): the host's code folders first (`projects.browse`,
// newest Git repositories), Finder when the server is on this Mac, or a typed path. Gooko looks at the folder and saves
// the project itself (skills/project-setup), so this only chooses.

import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { ScrollArea } from "@/components/ui/ScrollArea";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { TextField } from "@/components/ui/TextField";
import { IconFolderOpen, IconMagnifyingGlass } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import type { HostFolder } from "../../../../../src/shared/rpc-results.ts";
import type { GookoClient } from "../../client.ts";
import { useGookoIdentity } from "../../components/GookoIdentity.tsx";
import { shortHome } from "../../format.ts";
import { useHostPlace } from "../../hostPlace.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { isProtectedFolder } from "./guideSteps.ts";

const styles = stylex.create({
  list: { overflowX: "hidden", overflowY: "hidden", padding: 0 },
  listInner: { display: "flex", flexDirection: "column", padding: 4 },
  path: {
    minWidth: 0,
    fontSize: fontSize.code,
    lineHeight: lineHeight.code,
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  picked: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 },
  pickedPath: { fontSize: fontSize.code, lineHeight: lineHeight.code, color: colors.strong, overflowWrap: "anywhere" },
});

export function ProjectFolderDialog({ client, onClose, onChoose }: { client: GookoClient; onClose: () => void; onChoose: (path: string) => void }) {
  const t = useT();
  const { name } = useGookoIdentity();
  const { isLocal, host } = useHostPlace(client);
  const [folders, setFolders] = useState<readonly HostFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [manual, setManual] = useState("");
  const [picked, setPicked] = useState("");

  useEffect(() => {
    let live = true;
    client
      .request("projects.browse")
      .then((answer) => live && setFolders(answer.folders))
      .catch((reason) => live && setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [client]);

  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => folders.filter((f) => !needle || f.name.toLowerCase().includes(needle)), [folders, needle]);
  const clean = (path: string) => path.trim().replace(/\/+$/, "");
  const chosen = clean(picked || manual);

  const fromFinder = async () => {
    const path = await client.pickDirectory();
    if (path) {
      setPicked(path);
      setManual("");
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("starter.project.pickTitle")}
      description={isLocal ? undefined : t("project.chooseOnHost", { host })}
      size="md"
      closeButton
      closeLabel={t("common.close")}
      footer={
        <>
          {isLocal && (
            <Button variant="secondary" icon={<Icon icon={IconFolderOpen} />} onClick={() => void fromFinder()}>
              {t("starter.project.chooseFinder")}
            </Button>
          )}
          <Button disabled={!chosen} onClick={() => chosen && onChoose(chosen)}>
            {t("starter.project.confirm")}
          </Button>
        </>
      }
    >
      <form {...stylex.props(sharedStyles.form)} onSubmit={(e) => e.preventDefault()}>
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
          <ScrollArea maxHeight={220} fade xstyle={[sharedStyles.folderList, sharedStyles.folderListInPicker, styles.list]}>
            <div {...stylex.props(styles.listInner)}>
              {loading ? (
                <Loading label={t("chat.loading")} xstyle={sharedStyles.folderSkeleton}>
                  <Skeleton width="62%" height={14} line />
                  <Skeleton width="78%" height={14} line />
                  <Skeleton width="54%" height={14} line />
                </Loading>
              ) : (
                <>
                  {shown.map((folder) => (
                    <button
                      key={folder.path}
                      type="button"
                      aria-pressed={picked === folder.path}
                      {...stylex.props(sharedStyles.folder, picked === folder.path && sharedStyles.folderSelected)}
                      onClick={() => {
                        setPicked(folder.path);
                        setManual("");
                      }}
                    >
                      <span>{folder.name}</span>
                      <small {...stylex.props(styles.path, sharedStyles.mono)}>{shortHome(folder.path)}</small>
                    </button>
                  ))}
                  {shown.length === 0 && <EmptyState bare title={t("project.none")} xstyle={sharedStyles.folderNone} />}
                </>
              )}
            </div>
          </ScrollArea>
          <TextField
            inputXstyle={sharedStyles.mono}
            aria-label={t("project.path")}
            spellCheck={false}
            value={manual}
            onChange={(e) => {
              setManual(e.target.value);
              setPicked("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && chosen) {
                e.preventDefault();
                onChoose(chosen);
              }
            }}
            placeholder="/Users/…/Code/my-app"
          />
        </div>
        {picked && !folders.some((f) => f.path === picked) && (
          <div {...stylex.props(styles.picked)}>
            <span {...stylex.props(styles.pickedPath, sharedStyles.mono)}>{shortHome(picked)}</span>
          </div>
        )}
        {isProtectedFolder(chosen) && (
          <p {...stylex.props(sharedStyles.note)}>
            {isLocal ? t("starter.project.folderPermHint", { name }) : t("starter.project.folderPermHintRemote", { name, host })}
          </p>
        )}
      </form>
      {error && <p {...stylex.props(sharedStyles.note, sharedStyles.noteError)}>{error}</p>}
    </Dialog>
  );
}
