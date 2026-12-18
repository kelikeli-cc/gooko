// The settings pages in their four groups: the settings sidebar lists them and the command palette jumps to them.
import {
  IconBell,
  IconBook,
  IconChart1,
  IconCircleInfo,
  IconClock,
  IconFolder1,
  IconGlobe2,
  IconImac,
  IconKey1,
  IconPeople,
  IconPlugin1,
  IconProcessor,
  IconRobot2,
  IconSettingsSliderHor,
} from "@/icons/central";
import type { PlainMessageKey } from "../../i18n.ts";
import type { IconComponent } from "../../icon.tsx";
import type { SettingsSection } from "../../navigation.ts";

export interface SettingsPageEntry {
  readonly id: SettingsSection;
  readonly labelKey: PlainMessageKey;
  readonly icon: IconComponent;
}

export const SETTINGS_GROUPS: readonly { readonly labelKey: PlainMessageKey; readonly items: readonly SettingsPageEntry[] }[] = [
  {
    labelKey: "settings.groupGeneral",
    items: [
      { id: "general", labelKey: "settings.general", icon: IconSettingsSliderHor },
      { id: "notifications", labelKey: "settings.notifications", icon: IconBell },
    ],
  },
  {
    labelKey: "settings.groupWorkspace",
    items: [
      { id: "assistants", labelKey: "settings.assistants", icon: IconRobot2 },
      { id: "routines", labelKey: "settings.routines", icon: IconClock },
      { id: "projects", labelKey: "settings.projects", icon: IconFolder1 },
    ],
  },
  {
    labelKey: "settings.groupCapabilities",
    items: [
      { id: "models", labelKey: "settings.models", icon: IconProcessor },
      { id: "skills", labelKey: "settings.skills", icon: IconBook },
      { id: "mcp", labelKey: "settings.mcp", icon: IconPlugin1 },
      { id: "automation", labelKey: "settings.automation", icon: IconGlobe2 },
    ],
  },
  {
    labelKey: "settings.groupSystem",
    items: [
      { id: "devices", labelKey: "settings.devices", icon: IconImac },
      { id: "secrets", labelKey: "settings.secrets", icon: IconKey1 },
      { id: "usage", labelKey: "settings.usage", icon: IconChart1 },
      { id: "members", labelKey: "settings.members", icon: IconPeople },
      { id: "about", labelKey: "settings.about", icon: IconCircleInfo },
    ],
  },
];
