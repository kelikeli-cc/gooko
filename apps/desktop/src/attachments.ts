// What the composer and the new-task dialog do with files a person adds, before any is sent. The limits are the
// server's (`HostInfo.uploads`); the app has no numbers of its own.
import type { UploadLimits } from "../../../src/protocol.ts";
import { formatBytes } from "./format.ts";
import type { useT } from "./i18n.ts";

/** Before the server has said what it takes (or an older one, which never does), nothing is refused here: it refuses. */
export const NO_LIMITS: UploadLimits = { maxFileBytes: Number.POSITIVE_INFINITY, maxFiles: Number.POSITIVE_INFINITY };

export interface SortedFiles<F> {
  readonly take: readonly F[];
  readonly tooLarge: readonly F[];
  /** Some that would have been taken are left out: the message has no room for them. */
  readonly tooMany: boolean;
}

/** Which of the added files go up, beside the `held` ones already there. One that is too large takes no place. */
export function sortIncoming<F extends { readonly size: number }>(files: readonly F[], held: number, limits: UploadLimits): SortedFiles<F> {
  const fits = files.filter((file) => file.size <= limits.maxFileBytes);
  const room = Math.max(0, limits.maxFiles - held);
  return { take: fits.slice(0, room), tooLarge: files.filter((file) => file.size > limits.maxFileBytes), tooMany: fits.length > room };
}

/** What the card of a file that is too large says. */
export const tooLargeText = (t: ReturnType<typeof useT>, size: number, limits: UploadLimits): string =>
  t("composer.fileTooLarge", { size: formatBytes(size, "up"), max: formatBytes(limits.maxFileBytes) });

/** Below this an upload is over before a number could be read. */
const PROGRESS_FROM_BYTES = 4 * 1024 * 1024;

/** `report` for a file large enough that its progress is worth showing, else nothing. */
export const reportsProgress = (size: number, report: (progress: number) => void) => (size >= PROGRESS_FROM_BYTES ? report : undefined);

/** The percent to show on an attachment; none before the first is known, and none once it is up. */
export const uploadPercent = (status: string, progress: number | undefined): number | undefined =>
  status === "uploading" && progress !== undefined && progress < 1 ? Math.round(progress * 100) : undefined;

const WHOLE_NAME = 24;
const NAME_END = 12;

/** A long file name in two parts, so it can be cut in the middle and its end, with the extension, stays in view. */
export function splitFileName(name: string): readonly [head: string, tail: string] {
  const chars = Array.from(name);
  return chars.length <= WHOLE_NAME ? [name, ""] : [chars.slice(0, -NAME_END).join(""), chars.slice(-NAME_END).join("")];
}
