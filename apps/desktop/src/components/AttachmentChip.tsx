// A file on its way into a message, on one line: its mark, its name (cut in the middle, the extension stays) and, only
// while it matters, how far it is or why it did not go up. The composer and the new-task dialog show the same one, and it
// looks like the file in the message once that is sent (ChatFileChip.tsx).
import * as stylex from "@stylexjs/stylex";
import { IconButton } from "@/components/ui/IconButton";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowRotateClockwise, IconCrossMedium, IconFileText } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import { splitFileName, uploadPercent } from "../attachments.ts";
import { formatBytes } from "../format.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { resolveFileIconKind } from "../linkIcons.ts";
import { LinkBrandIcon } from "./LinkBrandIcon.tsx";

export function AttachmentChip({
  name,
  size,
  status,
  progress,
  error,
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
  readonly disabled?: boolean;
  /** Only where sending it again can help: not for a file that is too large. */
  readonly onRetry?: () => void;
  readonly onRemove: () => void;
}) {
  const t = useT();
  const failed = status === "error";
  const [head, tail] = splitFileName(name);
  const kind = resolveFileIconKind(name);
  const percent = uploadPercent(status, progress);
  const said = `${name} · ${formatBytes(size)}`;
  return (
    <div {...stylex.props(styles.chip)} data-status={status} title={error ? `${said}\n${error}` : said}>
      <span {...stylex.props(styles.mark, failed && styles.markFailed)} aria-hidden="true">
        {status === "uploading" ? (
          <Spinner size={12} />
        ) : kind ? (
          <LinkBrandIcon kind={kind} className={stylex.props(styles.kind).className} />
        ) : (
          <Icon icon={IconFileText} size={14} />
        )}
      </span>
      {/* The name is read out with the reason: several files can fail at once. */}
      <span role={failed ? "alert" : undefined} {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.name, failed && styles.nameFailed)}>
          <span {...stylex.props(styles.letters, styles.nameHead)}>{head}</span>
          {tail && <span {...stylex.props(styles.letters, styles.nameTail)}>{tail}</span>}
        </span>
        {failed && <span {...stylex.props(styles.letters, styles.reason)}>{error}</span>}
        {percent !== undefined && <span {...stylex.props(styles.letters, styles.percent)}>{percent}%</span>}
      </span>
      <span {...stylex.props(styles.actions)}>
        {failed && onRetry && (
          <Tooltip content={t("settings.retry")} side="top">
            <IconButton
              icon={IconArrowRotateClockwise}
              size="sm"
              iconSize={12}
              label={t("settings.retry")}
              title=""
              disabled={disabled}
              onClick={onRetry}
              xstyle={styles.action}
            />
          </Tooltip>
        )}
        <IconButton
          icon={IconCrossMedium}
          size="sm"
          iconSize={11}
          label={t("composer.removeAttachment", { name })}
          title=""
          disabled={disabled}
          onClick={onRemove}
          xstyle={styles.action}
        />
      </span>
    </div>
  );
}

const styles = stylex.create({
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 7,
    minWidth: 0,
    maxWidth: 320,
    height: 30,
    paddingRight: 5,
    paddingLeft: 9,
    borderRadius: radii.sm,
    boxShadow: `inset 0 0 0 1px ${colors.line}`,
    fontSize: 12.5,
    lineHeight: "18px",
  },
  mark: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: 14,
    height: 14,
    color: colors.muted,
  },
  // The file did not come along: its mark and name step back, and the reason is what reads.
  markFailed: {
    opacity: 0.5,
  },
  kind: {
    width: 14,
    height: 14,
  },
  text: {
    display: "flex",
    gap: 7,
    alignItems: "center",
    minWidth: 0,
  },
  // Centred on its letters, not on its line box: where the letters sit in that box differs by font, and beside a small
  // mark one pixel shows. The padding keeps what hangs below the letters from being cut off.
  letters: {
    display: "block",
    paddingBlock: 5,
    textBoxTrim: "trim-both",
    textBoxEdge: "cap alphabetic",
  },
  name: {
    display: "flex",
    minWidth: 0,
    color: colors.ink,
    whiteSpace: "pre",
  },
  nameFailed: {
    color: colors.muted,
  },
  nameHead: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  nameTail: {
    flexShrink: 0,
  },
  reason: {
    flexShrink: 0,
    maxWidth: 170,
    overflow: "hidden",
    color: colors.warn,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // As wide for 9% as for 99%, so the chips after it do not move.
  percent: {
    flexShrink: 0,
    minWidth: 28,
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
    textAlign: "right",
  },
  actions: {
    display: "flex",
    flexShrink: 0,
  },
  action: {
    width: 20,
    height: 20,
    borderRadius: radii.xs,
  },
});
