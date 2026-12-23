// Files the composer could not take because they are too large. Each stays among the attachments as a card with the
// reason until it is removed or the message goes; none is part of the draft, uploaded, or in the way of sending.
import { useCallback, useState } from "react";
import type { DraftAttachment } from "../drafts.ts";
import { formatBytes } from "../format.ts";
import { useT } from "../i18n.ts";

export function useRefusedFiles() {
  const t = useT();
  const [refused, setRefused] = useState<readonly DraftAttachment[]>([]);
  const refuse = useCallback(
    (files: readonly File[], maxBytes: number) => {
      if (files.length === 0) return;
      const cards = files.map(
        (file): DraftAttachment => ({
          // The same file dropped again is the same card.
          id: `refused:${file.size}:${file.name}`,
          name: file.name,
          size: file.size,
          isImage: false,
          status: "error",
          error: t("composer.fileTooLarge", { size: formatBytes(file.size), max: formatBytes(maxBytes) }),
        }),
      );
      setRefused((prev) => [...prev.filter((it) => !cards.some((card) => card.id === it.id)), ...cards]);
    },
    [t],
  );
  const dismiss = useCallback((id: string) => setRefused((prev) => prev.filter((it) => it.id !== id)), []);
  const clear = useCallback(() => setRefused([]), []);
  return { refused, refuse, dismiss, clear };
}
