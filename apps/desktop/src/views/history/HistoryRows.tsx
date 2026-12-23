// The rows of the history panel. Opening a record is the row itself; for a file, a link or a picture, going to the
// message it is in is the small button the row shows under the pointer.
import * as stylex from "@stylexjs/stylex";
import { memo, useMemo, useState } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { ContextMenu } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconBubble3, IconGlobe, IconImages, IconPlay } from "@/icons/central";
import { rowHoverMarker } from "@/theme/markers.stylex";
import type { FileObject } from "../../../../../src/protocol.ts";
import { asLinkIconKind } from "../../../../../src/shared/link-icons.ts";
import type { GookoClient } from "../../client.ts";
import { HighlightedSnippet } from "../../components/HighlightedSnippet.tsx";
import { FileMark, LinkBrandIcon } from "../../components/LinkBrandIcon.tsx";
import type { FileSource } from "../../files/fileSource.ts";
import { fileResolver } from "../../files/resolver.ts";
import { useFileActions } from "../../files/useFileActions.tsx";
import { useFilePreview } from "../../files/useFilePreview.ts";
import { formatBytes, formatClock } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { formatMessageTime } from "../../time.ts";
import { historyStyles as styles } from "./history.styles.ts";
import type { RecordOf } from "./useConversationRecords.ts";

type GoTo = (seq: number) => void;

export const sourceOf = (file: FileObject): FileSource => ({
  name: file.name,
  path: file.sourcePath,
  fileId: file.id,
  mediaType: file.mediaType,
  size: file.size,
});

function LocateButton({ seq, onGoTo, over }: { seq: number; onGoTo: GoTo; over?: boolean }) {
  const t = useT();
  return (
    <Tooltip content={t("history.locate")} side="left">
      <IconButton
        icon={IconBubble3}
        size="sm"
        label={t("history.locate")}
        title=""
        xstyle={over ? styles.cellLocate : styles.locate}
        onClick={() => onGoTo(seq)}
      />
    </Tooltip>
  );
}

export const MessageRow = memo(function MessageRow({
  record,
  assistantName,
  active,
  index,
  onPick,
}: {
  record: RecordOf<"message">;
  assistantName?: string;
  active: boolean;
  index: number;
  onPick: (index: number) => void;
}) {
  const t = useT();
  const who =
    record.role === "user"
      ? (record.senderName ?? t("search.roleUser"))
      : record.role === "assistant"
        ? (assistantName ?? t("search.roleAssistant"))
        : t(record.role === "tool" ? "search.roleTool" : "search.roleNotice");
  return (
    <button
      type="button"
      {...stylex.props(styles.row, styles.message, active && styles.rowActive)}
      aria-current={active || undefined}
      data-history-index={index}
      onClick={() => onPick(index)}
    >
      <span {...stylex.props(styles.messageHead)}>
        <span {...stylex.props(styles.who)} dir="auto">
          {who}
        </span>
        <time {...stylex.props(styles.time)}>{formatMessageTime(record.timestampMs)}</time>
      </span>
      <span {...stylex.props(styles.snippet)} dir="auto">
        <HighlightedSnippet text={record.snippet} spans={record.highlights} />
      </span>
    </button>
  );
});

export const FileRow = memo(function FileRow({ client, record, onGoTo }: { client: GookoClient; record: RecordOf<"file">; onGoTo: GoTo }) {
  const t = useT();
  const { file, seq } = record;
  const source = useMemo(() => sourceOf(file), [file]);
  const preview = useFilePreview(client, source);
  const open = () => void preview.open();
  const actions = useFileActions(client, source, { onPreview: open });
  const items = [...actions.items, { label: t("history.locate"), icon: IconBubble3, divider: true, onSelect: () => onGoTo(seq) }];
  return (
    <ContextMenu aria-label={file.name} items={items} onOpenChange={actions.onMenuOpenChange}>
      <div {...stylex.props(rowHoverMarker, styles.row)}>
        <button type="button" {...stylex.props(styles.main)} title={file.sourcePath ?? file.name} aria-busy={preview.busy} onClick={open}>
          <span {...stylex.props(styles.tile)} aria-hidden="true">
            {preview.busy ? <Spinner size={14} /> : <FileMark name={file.name} mediaType={file.mediaType} size={16} />}
          </span>
          <span {...stylex.props(styles.lines)}>
            <span {...stylex.props(styles.name)} dir="auto">
              {file.name}
            </span>
            <span {...stylex.props(styles.meta)}>
              {formatBytes(file.size)} · {formatMessageTime(record.timestampMs)}
            </span>
          </span>
        </button>
        <LocateButton seq={seq} onGoTo={onGoTo} />
      </div>
    </ContextMenu>
  );
});

export const LinkRow = memo(function LinkRow({ record, onGoTo }: { record: RecordOf<"link">; onGoTo: GoTo }) {
  const kind = asLinkIconKind(record.iconKind);
  return (
    <div {...stylex.props(rowHoverMarker, styles.row)}>
      <a {...stylex.props(styles.main)} href={record.url} target="_blank" rel="noreferrer noopener" title={record.url}>
        <span {...stylex.props(styles.tile)} aria-hidden="true">
          {kind ? <LinkBrandIcon kind={kind} className={stylex.props(styles.tileMark).className} /> : <Icon icon={IconGlobe} size={16} />}
        </span>
        <span {...stylex.props(styles.lines)}>
          <span {...stylex.props(styles.name)} dir="auto">
            {record.title}
          </span>
          <span {...stylex.props(styles.meta)}>
            {record.host} · {formatMessageTime(record.timestampMs)}
          </span>
        </span>
      </a>
      <LocateButton seq={record.seq} onGoTo={onGoTo} />
    </div>
  );
});

export const MediaCell = memo(function MediaCell({
  record,
  onOpen,
  onGoTo,
}: {
  record: RecordOf<"media">;
  onOpen: (record: RecordOf<"media">) => void;
  onGoTo: GoTo;
}) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  const { file } = record;
  const video = file.mediaType.startsWith("video/");
  return (
    <div {...stylex.props(rowHoverMarker, styles.cell)}>
      <button
        type="button"
        {...stylex.props(styles.cellOpen)}
        data-history-file={file.id}
        aria-label={t(video ? "media.playVideoNamed" : "media.zoom", { name: file.name })}
        onClick={() => onOpen(record)}
      >
        {broken ? (
          <Icon icon={video ? IconPlay : IconImages} size={18} />
        ) : (
          <img
            {...stylex.props(styles.picture)}
            loading="lazy"
            decoding="async"
            draggable={false}
            alt=""
            src={fileResolver.thumbUrl(file.id)}
            onError={() => setBroken(true)}
          />
        )}
        {video && (
          <span {...stylex.props(styles.length)} aria-hidden="true">
            <Icon icon={IconPlay} size={9} />
            {file.durationMs ? formatClock(file.durationMs) : null}
          </span>
        )}
      </button>
      <LocateButton seq={record.seq} onGoTo={onGoTo} over />
    </div>
  );
});
