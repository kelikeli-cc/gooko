// Files dragged onto the chat column: counted enter/leave so nested children don't flicker the overlay, cleared when the
// drag ends outside the window or Esc is pressed.

import * as stylex from "@stylexjs/stylex";
import { type DragEvent, useEffect, useState } from "react";
import { mediaStyles } from "@/components/media.styles";
import { IconArrowUpWall } from "@/icons/central";
import { formatBytes } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";

export function useFileDrop(canAttach: boolean, onFiles: (files: FileList) => void) {
  const [dragDepth, setDragDepth] = useState(0);
  const dragActive = dragDepth > 0;
  useEffect(() => {
    if (!dragActive) return;
    const clear = () => setDragDepth(0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDragDepth(0);
    };
    window.addEventListener("blur", clear);
    window.addEventListener("dragend", clear);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("blur", clear);
      window.removeEventListener("dragend", clear);
      window.removeEventListener("keydown", onKey);
    };
  }, [dragActive]);

  const hasFiles = (e: DragEvent) => canAttach && Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragDepth((d) => d + 1);
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragDepth((d) => Math.max(0, d - 1));
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragDepth(0);
      if (e.dataTransfer.files?.length) onFiles(e.dataTransfer.files);
    },
  };
  return { dragging: dragActive && canAttach, handlers };
}

/** `maxFileBytes`: what the server takes per file; not named while unknown. */
export function FileDropOverlay({ maxFileBytes }: { readonly maxFileBytes: number }) {
  const t = useT();
  return (
    <div {...stylex.props(mediaStyles.dropOverlay)} aria-hidden="true">
      <div {...stylex.props(mediaStyles.dropFrame)}>
        <div {...stylex.props(mediaStyles.dropHint)}>
          <span {...stylex.props(mediaStyles.dropHintIcon)}>
            <Icon icon={IconArrowUpWall} size={20} />
          </span>
          <b {...stylex.props(mediaStyles.dropHintTitle)}>{t("composer.attach")}</b>
          {Number.isFinite(maxFileBytes) && (
            <span {...stylex.props(mediaStyles.dropHintDesc)}>{t("composer.dropHint", { max: formatBytes(maxFileBytes) })}</span>
          )}
        </div>
      </div>
    </div>
  );
}
