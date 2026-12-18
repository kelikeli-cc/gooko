import * as stylex from "@stylexjs/stylex";
import { colors, radii, typography } from "./tokens.stylex";

// Cross-cutting reusable StyleX primitives shared by dialogs, settings, and forms.
export const sharedStyles = stylex.create({
  mono: {
    fontFamily: typography.mono,
    fontSize: 12,
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: 14,
  },
  formRow: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
    gap: 12,
  },
  note: {
    fontSize: 12,
    color: colors.muted,
  },
  noteError: {
    color: colors.danger,
  },
  folderList: {
    maxHeight: 260,
    overflowY: "auto",
    scrollbarWidth: "thin",
    marginBlock: 10,
    marginInline: 0,
    borderRadius: radii.md,
    boxShadow: `0 0 0 1px ${colors.line}`,
    padding: 4,
    display: "flex",
    flexDirection: "column",
  },
  folderListInPicker: {
    marginBlock: 0,
    backgroundColor: colors.card,
  },
  folder: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    borderRadius: radii.sm,
    paddingBlock: 6,
    paddingInline: 10,
    textAlign: "left",
    color: colors.ink,
  },
  folderSelected: {
    backgroundColor: colors.select,
    boxShadow: `inset 0 0 0 1px ${colors.lineStrong}`,
  },
  folderSmall: {
    color: colors.muted,
  },
  folderSkeleton: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    paddingBlock: 8,
    paddingInline: 10,
  },
  folderNone: {
    margin: 0,
    padding: 10,
  },
  sourceFoldersSection: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  sourceFoldersHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  sourceFoldersLabel: {
    fontSize: 12.5,
    fontWeight: 500,
    color: colors.ink,
  },
  sourceFoldersCount: {
    fontSize: 12,
    color: colors.muted,
  },
  sourceFoldersCard: {
    borderRadius: radii.md,
    backgroundColor: colors.card,
    boxShadow: `0 0 0 1px ${colors.line}`,
    overflow: "hidden",
    display: "flex",
    flexDirection: "column",
  },
  sourceFolderRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    paddingTop: 8,
    paddingRight: 10,
    paddingBottom: 8,
    paddingLeft: 12,
    minWidth: 0,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  sourceFolderRowLast: {
    borderBottomWidth: 0,
  },
  sourceFolderRowIcon: {
    flexShrink: 0,
    color: colors.muted,
  },
  sourceFolderRowInfo: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: 1,
  },
  sourceFolderRowName: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    fontSize: 13,
    fontWeight: 500,
    color: colors.strong,
  },
  sourceFolderRowLabel: {
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  sourceFolderRowPath: {
    fontSize: 11.5,
    color: colors.muted,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  sourceFolderRowActions: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
  },
  sourceFolderAddRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    width: "100%",
    paddingBlock: 9,
    paddingInline: 12,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: {
      default: colors.text,
      ":hover": colors.strong,
    },
    fontSize: 13,
    textAlign: "left",
    outlineOffset: {
      default: null,
      ":focus-visible": -2,
    },
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  sourceFolderAddRowLastInCard: {
    borderBottomLeftRadius: radii.md,
    borderBottomRightRadius: radii.md,
  },
  sourceFolderPicker: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    padding: 10,
    borderRadius: radii.md,
    backgroundColor: colors.tray,
    boxShadow: `inset 0 0 0 1px ${colors.line}`,
  },
  sourceFolderManual: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    gap: 8,
    alignItems: "center",
  },
});

export function mergeStylexClass(
  extra: string | undefined,
  sx: { className?: string; style?: React.CSSProperties },
): { className?: string; style?: React.CSSProperties } {
  const className = [extra, sx.className].filter(Boolean).join(" ") || undefined;
  return sx.style ? { className, style: sx.style } : { className };
}
