import * as stylex from "@stylexjs/stylex";
import { colors, radii } from "@/theme/tokens.stylex";

export const projectSettingsStyles = stylex.create({
  scriptCard: {
    paddingBlock: 14,
    paddingInline: 16,
    display: "flex",
    flexDirection: "column",
    gap: 10,
  },
  warnBanner: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    paddingBlock: 9,
    paddingInline: 12,
    borderRadius: radii.sm,
    backgroundColor: colors.warnSoft,
    color: colors.warn,
    fontSize: 12.5,
    lineHeight: "18px",
  },
  warnBannerIcon: {
    flexShrink: 0,
    marginTop: 1.5,
  },
  scriptFoot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  footStatus: {
    fontSize: 12,
    color: colors.muted,
    minWidth: 0,
    overflowWrap: "anywhere",
  },
});
