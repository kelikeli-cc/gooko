// Draws the open files (files/previewStore.ts), once for the whole window.
import { lazy, Suspense, useEffect, useMemo, useSyncExternalStore } from "react";
import type { GookoClient } from "../client.ts";
import type { FileSource } from "../files/fileSource.ts";
import { closeAllFiles, closeFile, type OpenFile, onOpenFiles, openFiles } from "../files/previewStore.ts";
import { formatBytes } from "../format.ts";
import { ChatFileChip } from "./ChatFileChip.tsx";
import { HostDirDialog } from "./HostDirDialog.tsx";
import { ImageLightbox } from "./LazyImageLightbox.tsx";
import { VideoViewer } from "./VideoViewer.tsx";

const FilePreview = lazy(() => import("./FilePreview.tsx").then((m) => ({ default: m.FilePreview })));

export function FilePreviewHost({ client }: { client: GookoClient }) {
  const files = useSyncExternalStore(onOpenFiles, openFiles);
  // Leaving the server (unpairing) leaves its files too.
  useEffect(() => closeAllFiles, []);
  return files.map((file) => <OpenFileView key={file.key} client={client} file={file} />);
}

function OpenFileView({ client, file: { key, source, view } }: { client: GookoClient; file: OpenFile }) {
  const close = () => closeFile(key);
  switch (view.as) {
    case "dir":
      return (
        <HostDirDialog
          rootPath={source.path ?? ""}
          onClose={close}
          renderFile={(entry, path) => <ChatFileChip client={client} path={path} name={entry.name} size={entry.size} variant="chip" />}
        />
      );
    case "video":
      return <VideoViewer client={client} source={source} onClose={close} />;
    case "image":
      return <Picture client={client} source={source} blob={view.blob} copy={view.copy} onClose={close} />;
    case "dialog":
      return (
        <Suspense fallback={null}>
          <FilePreview client={client} source={source} file={view.file} onClose={close} />
        </Suspense>
      );
  }
}

function Picture({ client, source, blob, copy, onClose }: { client: GookoClient; source: FileSource; blob: Blob; copy: boolean; onClose: () => void }) {
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <ImageLightbox
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      client={client}
      url={url}
      name={source.name}
      hostPath={copy ? undefined : source.path}
      meta={formatBytes(blob.size)}
    />
  );
}
