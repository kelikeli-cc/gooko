// Asks the main process to fetch a file from the server for the system (a download, a copy for Quick Look or an app). It
// streams to the disk there (electron/file-copies.ts); here is only a notice, when it takes a while, that can stop it.
import { toast } from "@/components/ui/Toaster";
import type { RemoteFileTarget } from "../../electron/ipc-contract.ts";
import type { GookoClient } from "../client.ts";
import { formatBytes } from "../format.ts";
import { t } from "../i18n.ts";
import { type FileSource, sourceUrls } from "./fileSource.ts";

/** A transfer done sooner than this shows no notice. */
const NOTICE_AFTER_MS = 500;
let lastJob = 0;

/** Runs `ask` with where to fetch the file; "stopped" when the person stopped it from the notice. */
export async function transfer<T>(
  client: GookoClient,
  source: FileSource,
  title: "media.fetching" | "media.downloading",
  ask: (target: RemoteFileTarget) => Promise<T>,
): Promise<T | "stopped"> {
  lastJob += 1;
  const job = `file-${lastJob}`;
  let stopped = false;
  let notice: ReturnType<typeof toast.progress> | undefined;
  let startedAt: number | undefined;
  const off = client.files.onProgress((progress) => {
    if (progress.job !== job) return;
    startedAt ??= performance.now();
    if (performance.now() - startedAt < NOTICE_AFTER_MS) return;
    notice ??= toast.progress(t(title, { name: source.name }), {
      label: t("common.cancel"),
      onClick: () => {
        stopped = true;
        client.files.stop(job);
      },
    });
    notice.describe(progress.total ? `${formatBytes(progress.received)} / ${formatBytes(progress.total)}` : formatBytes(progress.received));
  });
  try {
    const answer = await ask({ name: source.name, urls: sourceUrls(source), job });
    return stopped ? "stopped" : answer;
  } finally {
    off();
    notice?.close();
  }
}
