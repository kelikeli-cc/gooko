// The rows of the history panel. Opening a record is the row itself; for a file, a link or a picture, going to the
// message it is in is the small button the row shows under the pointer.
import * as stylex from "@stylexjs/stylex";
import { memo, useState } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconBubble3, IconFileText, IconGlobe, IconImages, IconPlay } from "@/icons/central";
import { rowHoverMarker } from "@/theme/markers.stylex";
import { asLinkIconKind, resolveFileIconKind } from "../../../../../src/shared/link-icons.ts";
import { HighlightedSnippet } from "../../components/HighlightedSnippet.tsx";
import { LinkBrandIcon } from "../../components/LinkBrandIcon.tsx";
import { fileResolver } from "../../files/resolver.ts";
import { formatBytes, formatClock } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { formatMessageTime } from "../../time.ts";
import { historyStyles as styles } from "./history.styles.ts";
import type { RecordOf } from "./useConversationRecords.ts";

type GoTo = (seq: number) => void;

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

export const FileRow = memo(function FileRow({ record, onGoTo }: { record: RecordOf<"file">; onGoTo: GoTo }) {
  const { name, size } = record.file;
  const kind = resolveFileIconKind(name);
  return (
    <div {...stylex.props(rowHoverMarker, styles.row)}>
      <button type="button" {...stylex.props(styles.main)} title={record.file.sourcePath ?? name}>
        <span {...stylex.props(styles.tile)} aria-hidden="true">
          {kind ? <LinkBrandIcon kind={kind} className={stylex.props(styles.tileMark).className} /> : <Icon icon={IconFileText} size={16} />}
        </span>
        <span {...stylex.props(styles.lines)}>
          <span {...stylex.props(styles.name)} dir="auto">
            {name}
          </span>
          <span {...stylex.props(styles.meta)}>
            {formatBytes(size)} · {formatMessageTime(record.timestampMs)}
          </span>
        </span>
      </button>
      <LocateButton seq={record.seq} onGoTo={onGoTo} />
    </div>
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
  onOpen: (record: RecordOf<"media">, from: HTMLElement) => void;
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
        onClick={(e) => onOpen(record, e.currentTarget)}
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
