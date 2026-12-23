// Opens a file the way its kind asks for (src/shared/file-preview.ts): a picture in the image viewer, a video in the
// player, text, tables, Markdown, SVG and sound in the preview dialog, a PDF or an office document in macOS Quick Look,
// a web page in the browser. A file is read only when something here shows it, and only as far as it is shown.
import { useState } from "react";
import { toast } from "@/components/ui/Toaster";
import { type FilePreviewKind, filePreviewKind, isOversizedImage } from "../../../../src/shared/file-preview.ts";
import type { GookoClient } from "../client.ts";
import { useT } from "../i18n.ts";
import { decodeText, type FileSource, kindOf, measureImage, openSource, readStart } from "./fileSource.ts";
import { type PreviewedFile, showFile } from "./previewStore.ts";
import { openInDefaultApp, quickLook } from "./useFileActions.tsx";

const MAX_TEXT_BYTES = 512 * 1024;
/** The pictures Chromium can draw; HEIC, TIFF and the rest go to Quick Look. */
const DRAWN_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp"]);
const TEXTUAL: ReadonlySet<FilePreviewKind> = new Set(["text", "markdown", "table", "svg", "web"]);

/** `open` shows the file; `busy` while it is being fetched. */
export function useFilePreview(client: GookoClient, source: FileSource, isDir = false): { readonly open: () => Promise<void>; readonly busy: boolean } {
  const t = useT();
  const [busy, setBusy] = useState(false);

  /** Reads the file and shows it here; a type nothing here draws gets the card that says so. */
  const show = async () => {
    const { response, url, mediaType, copy } = await openSource(source);
    if (copy) toast.info(t("media.fileKeptCopy"));
    // A kept copy has no live file to open or reveal.
    const shown = copy ? { ...source, path: undefined } : source;
    const length = Number(response.headers.get("content-length")) || undefined;
    const kind = filePreviewKind(source.name, mediaType);
    let tooLarge = false;
    if (kind === "image" && DRAWN_IMAGES.has(mediaType)) {
      void response.body?.cancel().catch(() => undefined);
      const image = await measureImage(url);
      tooLarge = Boolean(image && isOversizedImage(image.naturalWidth, image.naturalHeight));
      if (image && !tooLarge) return showFile({ ...shown, url }, { as: "image", image, size: length });
      if (image) image.src = "";
    }
    if (TEXTUAL.has(kind)) {
      const { bytes, cut } = await readStart(response, MAX_TEXT_BYTES);
      const text = decodeText(bytes);
      if (text !== undefined) {
        // An SVG that stops halfway draws nothing: it shows as text.
        const file: PreviewedFile = { kind: cut && kind === "svg" ? "text" : kind, text, copy, size: length ?? (cut ? undefined : bytes.length) };
        return showFile(shown, { as: "dialog", file: cut ? { ...file, cutAt: MAX_TEXT_BYTES } : file });
      }
    } else void response.body?.cancel().catch(() => undefined);
    if (kind === "image" && (await quickLook(client, source))) return;
    showFile(
      shown,
      kind === "video" ? { as: "video" } : { as: "dialog", file: { kind: kind === "audio" ? "audio" : "unknown", copy, size: length, tooLarge } },
    );
  };

  const openAsKind = async () => {
    const kind = kindOf(source);
    switch (kind) {
      case "video":
        return showFile(source, { as: "video" });
      case "audio":
      case "archive":
        return showFile(source, { as: "dialog", file: { kind } });
      case "pdf":
      case "document":
      case "sheet":
      case "slides":
      case "design":
        if ((await quickLook(client, source)) || (await openInDefaultApp(client, source))) return;
        return showFile(source, { as: "dialog", file: { kind } });
      case "web":
        if (await openInDefaultApp(client, source)) return;
        return show();
      default:
        return show();
    }
  };

  const open = async () => {
    if (busy) return;
    if (isDir) {
      if (!source.path || (client.isLocal && (await client.openLocalPath(source.path)))) return;
      if (client.hasFileProtocol) showFile(source, { as: "dir" });
      else toast.error(t("media.unavailable"));
      return;
    }
    setBusy(true);
    try {
      await openAsKind();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return { open, busy };
}
