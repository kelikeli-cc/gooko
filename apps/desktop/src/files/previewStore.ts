// The files open in a viewer or dialog, topmost last (one opened from a folder's list lies over it). Kept apart from
// what opened them, so a row that scrolls out of the list does not take its open file with it; FilePreviewHost draws them.
import type { FilePreviewKind } from "../../../../src/shared/file-preview.ts";
import type { FileSource } from "./fileSource.ts";

/** What was read of a file for its preview; `text` is missing for a kind that shows none. */
export interface PreviewedFile {
  readonly kind: FilePreviewKind;
  readonly text?: string;
  /** The text stops after this many bytes; the file goes on. */
  readonly cutAt?: number;
  readonly size?: number;
  /** A picture of more pixels than the window can hold: its card says so. */
  readonly tooLarge?: boolean;
  /** The file itself is gone: this is the copy kept with the message, and its source has no path. */
  readonly copy?: boolean;
}

export type FileView =
  | { readonly as: "dir" | "video" }
  | {
      readonly as: "image" /** Kept while it is open: the viewer draws this one, not loading it again. */;
      readonly image: HTMLImageElement;
      readonly size?: number;
    }
  | { readonly as: "dialog"; readonly file: PreviewedFile };

export interface OpenFile {
  readonly key: number;
  readonly source: FileSource;
  readonly view: FileView;
}

let open: readonly OpenFile[] = [];
let lastKey = 0;
const listeners = new Set<() => void>();
const change = (next: readonly OpenFile[]) => {
  open = next;
  for (const listener of listeners) listener();
};

export const showFile = (source: FileSource, view: FileView) => {
  lastKey += 1;
  change([...open, { key: lastKey, source, view }]);
};
export const closeFile = (key: number) => change(open.filter((file) => file.key !== key));
export const closeAllFiles = () => change([]);
export const openFiles = () => open;
export const onOpenFiles = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
