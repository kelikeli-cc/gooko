import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import type { XStyle } from "../../components/ui/sx.ts";
import { settingsStyles } from "./settings.styles.ts";

export interface SettingsPageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  descriptionXstyle?: XStyle;
  action?: ReactNode;
}

/** Page-level heading inside Settings (`<h1>`), with optional subtitle and right-aligned action slot. */
export function SettingsPageHeader({ title, description, descriptionXstyle, action }: SettingsPageHeaderProps) {
  const hasAction = action != null && action !== false && action !== "";
  return (
    <header {...stylex.props(hasAction && styles.row)}>
      <div {...stylex.props(hasAction && styles.text)}>
        <h1 {...stylex.props(settingsStyles.pageHeadTitle)}>{title}</h1>
        {description != null && description !== false && <p {...stylex.props(settingsStyles.pageHeadDesc, descriptionXstyle)}>{description}</p>}
      </div>
      {hasAction && <div {...stylex.props(styles.action)}>{action}</div>}
    </header>
  );
}

export interface SettingsSectionHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  descriptionXstyle?: XStyle;
  /** First section directly below a page header (24 px top gap instead of 32 px). */
  first?: boolean;
  action?: ReactNode;
}

/** Section heading inside Settings (`<h2>`), with optional subtitle and right-aligned action slot. */
export function SettingsSectionHeader({ title, description, descriptionXstyle, first, action }: SettingsSectionHeaderProps) {
  const hasAction = action != null && action !== false && action !== "";
  return (
    <header {...stylex.props(settingsStyles.head, first && settingsStyles.headFirst, hasAction && styles.row)}>
      <div {...stylex.props(hasAction && styles.text)}>
        <h2 {...stylex.props(settingsStyles.headTitle)}>{title}</h2>
        {description != null && description !== false && <p {...stylex.props(settingsStyles.headDesc, descriptionXstyle)}>{description}</p>}
      </div>
      {hasAction && <div {...stylex.props(styles.action)}>{action}</div>}
    </header>
  );
}

const styles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  text: {
    minWidth: 0,
    flex: 1,
  },
  action: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
});
