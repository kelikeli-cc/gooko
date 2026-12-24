// Settings mode sidebar navigation: the three groups of settingsPages.ts. A project's own settings sit under Projects.

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { IconChevronLeftMedium } from "@/icons/central";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { type Page, projectSectionId, type SettingsSection } from "../../navigation.ts";
import { styles } from "../Sidebar.styles.ts";
import { SETTINGS_GROUPS } from "./settingsPages.ts";

export interface SettingsSidebarNavProps {
  readonly section: SettingsSection;
  readonly anim?: string;
  readonly onBack: () => void;
  readonly onPage: (page: Page) => void;
  /** The members page is the owner's. */
  readonly showMembers?: boolean;
  /** The connection, at the end of the devices row while it is not connected. */
  readonly devicesBadge?: ReactNode;
}

export function SettingsSidebarNav({ section, anim, onBack, onPage, showMembers, devicesBadge }: SettingsSidebarNavProps) {
  const t = useT();
  const current = projectSectionId(section) ? "projects" : section;
  return (
    <nav key="settings" {...stylex.props(styles.scroll, Boolean(anim) && styles.paneAnim)} data-anim={anim} aria-label={t("settings.title")}>
      <Button
        size="sm"
        variant="ghost"
        xstyle={[styles.back, stylex.defaultMarker()]}
        aria-label={t("settings.back")}
        icon={<Icon icon={IconChevronLeftMedium} className={stylex.props(styles.backIcon).className} />}
        onClick={onBack}
      >
        {t("settings.title")}
      </Button>
      {SETTINGS_GROUPS.map((group, groupIdx) => (
        <div key={group.labelKey} {...stylex.props(styles.group, groupIdx > 0 && styles.groupFollowing)}>
          <div {...stylex.props(styles.label, styles.labelFirst)}>{t(group.labelKey)}</div>
          {group.items.map((item) => {
            if (item.id === "members" && !showMembers) return null;
            const isItemCurrent = current === item.id;
            return (
              <button
                key={item.id}
                type="button"
                {...stylex.props(styles.navItem, isItemCurrent && styles.navItemCurrent)}
                aria-current={isItemCurrent ? "page" : undefined}
                onClick={() => onPage({ kind: "settings", section: item.id })}
              >
                <span {...stylex.props(styles.leadSlot)} aria-hidden="true">
                  <Icon
                    icon={item.icon}
                    solid={isItemCurrent}
                    className={stylex.props(styles.navItemIcon, isItemCurrent && styles.navItemIconCurrent).className}
                  />
                </span>
                <span {...stylex.props(styles.navTitle)}>{t(item.labelKey)}</span>
                {item.id === "devices" && devicesBadge && <span {...stylex.props(styles.navTrail)}>{devicesBadge}</span>}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
