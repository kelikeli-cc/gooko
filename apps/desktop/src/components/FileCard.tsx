// A file on its way into a message: what it is, its name (cut in the middle, the extension stays) and one line under it
// for its size, how far it is, or why it did not go up. The composer and the new-task dialog show the same one.
import * as stylex from "@stylexjs/stylex";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowRotateClockwise, IconCrossMedium, IconExclamationTriangle, IconFileText } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import { splitFileName } from "../attachments.ts";
import { formatBytes } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { resolveFileIconKind } from "../linkIcons.ts";
import { LinkBrandIcon } from "./LinkBrandIcon.tsx";

export function FileCard({
  name,
  size,
  status,
  progress,
  error,
  previewUrl,
  disabled,
  onRetry,
  onRemove,
}: {
  readonly name: string;
  readonly size: number;
  readonly status: "uploading" | "ready" | "error";
  /** 0..1, while it goes up; unknown for a small file. */
  readonly progress?: number;
  readonly error?: string;
  /** A picture that failed keeps its picture. */
  readonly previewUrl?: string;
  readonly disabled?: boolean;
  /** Only where sending it again can help: not for a file that is too large. */
  readonly onRetry?: () => void;
  readonly onRemove: () => void;
}) {
  const t = useT();
  const failed = status === "error";
  const [head, tail] = splitFileName(name);
  const kind = resolveFileIconKind(name);
  const percent = status === "uploading" && progress !== undefined && progress < 1 ? `${Math.round(progress * 100)}% · ` : "";
  return (
    <div {...stylex.props(styles.card)} data-status={status} title={error ? `${name}\n${error}` : name}>
      <span {...stylex.props(styles.tile, failed && !previewUrl && styles.tileFailed)} aria-hidden="true">
        {status === "uploading" ? (
          <Spinner size={14} />
        ) : previewUrl ? (
          <img src={previewUrl} alt="" {...stylex.props(styles.preview)} />
        ) : failed ? (
          <Icon icon={IconExclamationTriangle} size={15} />
        ) : kind ? (
          <LinkBrandIcon kind={kind} className={stylex.props(styles.kind).className} />
        ) : (
          <Icon icon={IconFileText} size={15} />
        )}
      </span>
      {/* The name is read out with the reason: several cards can fail at once. */}
      <span role={failed ? "alert" : undefined} {...stylex.props(styles.info)}>
        <span {...stylex.props(styles.name)}>
          <span {...stylex.props(styles.nameHead)}>{head}</span>
          {tail && <span {...stylex.props(styles.nameTail)}>{tail}</span>}
        </span>
        {failed ? (
          <span {...stylex.props(styles.meta, styles.metaFailed)}>{error}</span>
        ) : (
          <span {...stylex.props(styles.meta)}>{`${percent}${formatBytes(size)}`}</span>
        )}
      </span>
      {failed && onRetry && (
        <Tooltip content={t("settings.retry")} side="top">
          <button type="button" {...stylex.props(styles.action)} aria-label={t("settings.retry")} disabled={disabled} onClick={onRetry}>
            <Icon icon={IconArrowRotateClockwise} size={12} />
          </button>
        </Tooltip>
      )}
      <button type="button" {...stylex.props(styles.action)} aria-label={t("composer.removeAttachment", { name })} disabled={disabled} onClick={onRemove}>
        <Icon icon={IconCrossMedium} size={12} />
      </button>
    </div>
  );
}

const styles = stylex.create({
  card: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    minWidth: 0,
    maxWidth: 280,
    height: 48,
    paddingRight: 6,
    paddingLeft: 8,
    borderRadius: radii.md,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.line,
    backgroundColor: colors.tray,
  },
  tile: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 32,
    height: 32,
    overflow: "hidden",
    borderRadius: radii.xs,
    backgroundColor: colors.chip,
    color: colors.muted,
  },
  tileFailed: {
    backgroundColor: colors.dangerSoft,
    color: colors.danger,
  },
  preview: {
    display: "block",
    width: "100%",
    height: "100%",
    objectFit: "cover",
  },
  kind: {
    width: 15,
    height: 15,
  },
  info: {
    display: "flex",
    flex: 1,
    flexDirection: "column",
    // Room for the progress of a short name's file, so the cards after it do not move as the digits change.
    minWidth: 92,
    paddingRight: 6,
    paddingLeft: 7,
  },
  name: {
    display: "flex",
    minWidth: 0,
    color: colors.ink,
    fontSize: 12.5,
    fontWeight: 500,
    lineHeight: "17px",
    whiteSpace: "pre",
  },
  nameHead: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  nameTail: {
    flexShrink: 0,
  },
  meta: {
    overflow: "hidden",
    color: colors.muted,
    fontSize: 11.5,
    fontVariantNumeric: "tabular-nums",
    lineHeight: "16px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  metaFailed: {
    color: colors.danger,
  },
  action: {
    display: "inline-grid",
    flexShrink: 0,
    placeItems: "center",
    width: 22,
    height: 22,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
  },
});
