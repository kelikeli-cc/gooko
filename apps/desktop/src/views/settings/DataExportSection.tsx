// Settings → Updates & about, at the end: everything the server keeps for this person as one ZIP on their disk
// (src/export). It downloads like any other file: a save panel, then a notice with how far it is that can stop it.
import * as stylex from "@stylexjs/stylex";
import { useIsMutating, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { toast } from "@/components/ui/Toaster";
import type { GookoClient } from "../../client.ts";
import { fileErrorMessage } from "../../files/fileSource.ts";
import { downloadFile } from "../../files/useFileActions.tsx";
import { formatBytes } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { errorText, settingsKeys } from "./queries.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";

const EXPORT_URL = "gooko-file://export/";

/** What an export would hold; null from a server that has none. */
async function lookUpExport(): Promise<{ name: string; filesBytes: number } | null> {
  const response = await fetch(EXPORT_URL, { method: "HEAD" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(await fileErrorMessage(response));
  const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
  return { name: name ?? "gooko-export.zip", filesBytes: Number(response.headers.get("x-gooko-files-bytes") ?? 0) };
}

export function DataExportSection({ client }: { client: GookoClient }) {
  const t = useT();
  const [withFiles, setWithFiles] = useState(true);
  const { data: offered } = useQuery({ queryKey: settingsKeys.dataExport, queryFn: lookUpExport });
  const { mutate: start } = useMutation({
    mutationKey: settingsKeys.dataExport,
    mutationFn: (name: string) => downloadFile(client, { name, url: `${EXPORT_URL}${withFiles ? "" : "?files=0"}` }),
    onSuccess: (name) => {
      if (name) toast.success(t("dataExport.done", { name }));
    },
    onError: (reason) => {
      toast.error(errorText(reason));
    },
  });
  // Not this visit's own state: the export goes on when the person leaves the page and comes back.
  const exporting = useIsMutating({ mutationKey: settingsKeys.dataExport }) > 0;
  if (!offered) return null;

  return (
    <>
      <SettingsSectionHeader
        title={t("dataExport.title")}
        description={t("dataExport.hint")}
        action={
          <Button size="sm" variant="secondary" loading={exporting} onClick={() => start(offered.name)}>
            {t("dataExport.action")}
          </Button>
        }
      />
      {offered.filesBytes > 0 && (
        <section {...stylex.props(settingsStyles.card)} aria-label={t("dataExport.title")}>
          <div {...stylex.props(settingsStyles.row)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("dataExport.withFiles")}</b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t("dataExport.filesSize", { size: formatBytes(offered.filesBytes) })}</small>
            </span>
            <span {...stylex.props(settingsStyles.control)}>
              <Switch aria-label={t("dataExport.withFiles")} checked={withFiles} disabled={exporting} onCheckedChange={setWithFiles} />
            </span>
          </div>
        </section>
      )}
    </>
  );
}
