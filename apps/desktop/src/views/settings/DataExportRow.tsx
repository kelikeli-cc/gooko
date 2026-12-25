// Settings → Updates & about, near the end: everything the server keeps for this person as one ZIP on their disk
// (src/export). With pictures or files to leave out, a dialog asks first. Then it downloads like any other file: a save
// panel, then a notice with how far it is that can stop it.
import * as stylex from "@stylexjs/stylex";
import { useIsMutating, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Dialog } from "@/components/ui/Dialog";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { toast } from "@/components/ui/Toaster";
import type { GookoClient } from "../../client.ts";
import { fileErrorMessage } from "../../files/fileSource.ts";
import { downloadFile } from "../../files/useFileActions.tsx";
import { formatBytes } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { errorText, settingsKeys } from "./queries.ts";
import { settingsStyles } from "./settings.styles.ts";

const EXPORT_URL = "gooko-file://export/";

interface ExportOffer {
  readonly name: string;
  readonly filesBytes: number;
}

/** What an export would hold; null from a server that has none. */
async function lookUpExport(): Promise<ExportOffer | null> {
  const response = await fetch(EXPORT_URL, { method: "HEAD" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(await fileErrorMessage(response));
  const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
  return { name: name ?? "gooko-export.zip", filesBytes: Number(response.headers.get("x-gooko-files-bytes") ?? 0) };
}

export const useExportOffer = () => useQuery({ queryKey: settingsKeys.dataExport, queryFn: lookUpExport });

/** Its row until the server answered: what stands under it stays where it is. */
export function DataExportRowSkeleton() {
  return (
    <Loading>
      <div {...stylex.props(settingsStyles.row)}>
        <span {...stylex.props(settingsStyles.label)}>
          <Skeleton width={56} height={12} line />
          <Skeleton width={232} height={10} line="17px" />
        </span>
        <Skeleton width={48} height={28} radius={7} />
      </div>
    </Loading>
  );
}

export function DataExportRow({ client, offer }: { client: GookoClient; offer: ExportOffer }) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [withFiles, setWithFiles] = useState(true);
  const { mutate } = useMutation({
    mutationKey: settingsKeys.dataExport,
    mutationFn: () => downloadFile(client, { name: offer.name, url: `${EXPORT_URL}${withFiles ? "" : "?files=0"}` }),
    onSuccess: (name) => {
      if (name) toast.success(t("dataExport.done", { name }));
    },
    onError: (reason) => {
      toast.error(errorText(reason));
    },
  });
  // Not this visit's own state: the export goes on when the person leaves the page and comes back.
  const exporting = useIsMutating({ mutationKey: settingsKeys.dataExport }) > 0;
  const start = () => {
    setAsking(false);
    mutate();
  };

  return (
    <div {...stylex.props(settingsStyles.row)}>
      <span {...stylex.props(settingsStyles.label)}>
        <b {...stylex.props(settingsStyles.labelTitle)}>{t("dataExport.title")}</b>
        <small {...stylex.props(settingsStyles.labelDesc)}>{t("dataExport.hint")}</small>
      </span>
      <span {...stylex.props(settingsStyles.control)}>
        <Button size="sm" variant="secondary" loading={exporting} onClick={() => (offer.filesBytes > 0 ? setAsking(true) : start())}>
          {t("dataExport.action")}
        </Button>
      </span>
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        size="sm"
        title={t("dataExport.title")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setAsking(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" onClick={start}>
              {t("dataExport.start")}
            </Button>
          </>
        }
      >
        <Checkbox
          checked={withFiles}
          onCheckedChange={setWithFiles}
          label={t("dataExport.withFiles")}
          description={t("dataExport.filesSize", { size: formatBytes(offer.filesBytes) })}
        />
      </Dialog>
    </div>
  );
}
