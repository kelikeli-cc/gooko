// A file or folder named in a conversation: an attachment's chip, or a link in a reply. A click opens it the way its kind
// asks for (useFilePreview); a right-click has what else can be done with it (useFileActions).

import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, type ReactNode, useMemo } from "react";
import { ContextMenu } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconFolderOpen } from "@/icons/central";
import { radii } from "@/theme/tokens.stylex";
import type { FileObject } from "../../../../src/protocol.ts";
import type { GookoClient } from "../client.ts";
import type { FileSource } from "../files/fileSource.ts";
import { useFileActions } from "../files/useFileActions.tsx";
import { useFilePreview } from "../files/useFilePreview.ts";
import { formatBytes } from "../format.ts";
import { Icon } from "../icon.tsx";
import { colors, shadows } from "../theme/tokens.stylex.ts";
import { FileMark, InlineFileMark, InlineMark, inlineMark } from "./LinkBrandIcon.tsx";
import { mediaStyles } from "./media.styles.ts";

export interface ChatFileChipProps {
  client: GookoClient;
  /** Optional `FileObject` for immutable CAS files (user uploads or archived markdown files). */
  file?: FileObject;
  /** Fallback 64-hex file ID when `file` metadata is not embedded. */
  fileId?: string;
  /** Host path for live files/directories (`gooko://fs`) or `file.sourcePath`. */
  path?: string;
  isDir?: boolean;
  name?: string;
  label?: ReactNode;
  size?: number;
  variant: "chip" | "inline";
}

export function ChatFileChip({ client, file, fileId, path, isDir, name, label, size, variant }: ChatFileChipProps) {
  const sourcePath = path ?? file?.sourcePath;
  const id = file?.id ?? fileId;
  const bytes = size ?? file?.size;
  const displayName = name || file?.name || (sourcePath ? sourcePath.replace(/\/+$/, "").split("/").pop() || sourcePath : id?.slice(0, 12) || "file");
  const mediaType = file?.mediaType;
  const source = useMemo<FileSource>(
    () => ({ name: displayName, path: sourcePath, fileId: id, mediaType, size: bytes }),
    [displayName, sourcePath, id, mediaType, bytes],
  );

  const preview = useFilePreview(client, source, isDir);
  const open = () => void preview.open();
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    open();
  };
  const actions = useFileActions(client, source, { isDir });
  const inline = variant === "inline";
  const glyph = inline ? (
    <InlineMark>
      {/* The mark keeps its place under the spinner, or the text after it would move. */}
      <span {...stylex.props(styles.inlineGlyph)}>
        <span {...stylex.props(preview.busy && styles.hidden)}>
          {isDir ? (
            <Icon icon={IconFolderOpen} size={18} className={stylex.props(inlineMark.icon, styles.folder).className} />
          ) : (
            <InlineFileMark name={displayName} mediaType={mediaType} />
          )}
        </span>
        {preview.busy && <Spinner size={12} xstyle={styles.inlineSpinner} />}
      </span>
    </InlineMark>
  ) : (
    <span {...stylex.props(styles.glyph)}>
      {preview.busy ? <Spinner size={13} /> : isDir ? <Icon icon={IconFolderOpen} /> : <FileMark name={displayName} mediaType={mediaType} size={16} />}
    </span>
  );

  return (
    <ContextMenu aria-label={displayName} items={actions.items} onOpenChange={actions.onMenuOpenChange}>
      <span {...stylex.props(styles.menuArea)}>
        <Tooltip content={sourcePath || displayName}>
          {inline ? (
            // A span, not a button: a button is one box, and a long name could not run on over the lines of its text.
            // biome-ignore lint/a11y/useSemanticElements: it opens a file in the app, there is no address for an anchor
            <span role="link" tabIndex={0} {...stylex.props(mediaStyles.fileLink)} aria-busy={preview.busy} onClick={open} onKeyDown={onKeyDown}>
              {glyph}
              {label ?? displayName}
            </span>
          ) : (
            <button type="button" {...stylex.props(styles.chip, styles.chipBtn)} aria-busy={preview.busy} onClick={open}>
              {glyph}
              <span {...stylex.props(styles.chipName)}>{displayName}</span>
              {bytes ? <span {...stylex.props(styles.chipSize)}>{formatBytes(bytes)}</span> : null}
            </button>
          )}
        </Tooltip>
      </span>
    </ContextMenu>
  );
}

const styles = stylex.create({
  menuArea: {
    display: "contents",
  },
  glyph: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 16,
    height: 16,
    color: colors.muted,
  },
  inlineGlyph: {
    position: "relative",
  },
  hidden: {
    visibility: "hidden",
  },
  folder: {
    color: colors.muted,
  },
  inlineSpinner: {
    position: "absolute",
    insetBlock: 0,
    insetInline: 0,
    margin: "auto",
    color: colors.muted,
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    maxWidth: 260,
    paddingBlock: 5,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    fontFamily: "inherit",
    fontSize: 12,
    lineHeight: "inherit",
    color: colors.ink,
  },
  chipBtn: {
    backgroundColor: {
      default: colors.card,
      ":hover": colors.hover,
    },
    transitionProperty: "background-color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  chipName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 500,
  },
  chipSize: {
    flexShrink: 0,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
});
