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
  IconSettingsSliderHor,
  IconSparkles,
  IconUser,
} from "@/icons/central";
import type { PlainMessageKey } from "../../i18n.ts";
import type { IconComponent } from "../../icon.tsx";
import type { SettingsSection } from "../../navigation.ts";

export interface SettingsPageEntry {
  readonly id: SettingsSection;
  readonly labelKey: PlainMessageKey;
  readonly icon: IconComponent;
  /** Extra search terms matched in the command palette besides the localized and English labels. */
  readonly keywords?: readonly string[];
}

export const SETTINGS_GROUPS: readonly { readonly labelKey: PlainMessageKey; readonly items: readonly SettingsPageEntry[] }[] = [
  {
    labelKey: "settings.groupGeneral",
    items: [
      {
        id: "general",
        labelKey: "settings.general",
        icon: IconSettingsSliderHor,
        keywords: ["appearance", "theme", "language", "link previews", "cursor", "外观", "主题", "语言", "交互"],
      },
      {
        id: "personalization",
        labelKey: "settings.personalization",
        icon: IconUser,
        keywords: ["about you", "user.md", "personalization", "reply language", "memory", "关于你", "个人说明", "回复语言", "记忆"],
      },
      {
        id: "notifications",
        labelKey: "settings.notifications",
        icon: IconBell,
        keywords: ["quiet hours", "push", "alerts", "免打扰", "推送"],
      },
    ],
  },
  {
    labelKey: "settings.groupWorkspace",
    items: [
      {
        id: "models",
        labelKey: "settings.models",
        icon: IconProcessor,
        keywords: ["providers", "api key", "thinking", "default model", "服务商", "默认模型", "思考深度"],
      },
      { id: "assistants", labelKey: "settings.assistants", icon: IconSparkles },
      {
        id: "projects",
        labelKey: "settings.projects",
        icon: IconFolder1,
        keywords: ["worktree", "pr", "pull request", "branch", "settle", "自动跟进", "复查"],
      },
      { id: "routines", labelKey: "settings.routines", icon: IconClock, keywords: ["routines", "cron", "schedule"] },
      { id: "usage", labelKey: "settings.usage", icon: IconChart1, keywords: ["tokens", "cost", "费用"] },
    ],
  },
  {
    labelKey: "settings.groupCapabilities",
    items: [
      { id: "skills", labelKey: "settings.skills", icon: IconBook },
      {
        id: "mcp",
        labelKey: "settings.mcp",
        icon: IconPlugin1,
        keywords: ["mcp", "mac apps", "reminders", "calendar", "shortcuts", "提醒事项", "日历", "快捷指令"],
      },
      {
        id: "automation",
        labelKey: "settings.automation",
        icon: IconGlobe2,
        keywords: ["chrome", "cua", "browser", "computer", "托管浏览器"],
      },
      { id: "secrets", labelKey: "settings.secrets", icon: IconKey1, keywords: ["vault", "api key", "token", "password", "凭证"] },
    ],
  },
  {
    labelKey: "settings.groupSystem",
    items: [
      {
        id: "devices",
        labelKey: "settings.devices",
        icon: IconImac,
        keywords: ["proxy", "http proxy", "pair", "keep awake", "代理", "配对", "防休眠"],
      },
      { id: "members", labelKey: "settings.members", icon: IconPeople },
      {
        id: "about",
        labelKey: "settings.about",
        icon: IconCircleInfo,
        keywords: ["update", "diagnostics", "doctor", "export", "data", "licenses", "诊断", "导出数据"],
      },
    ],
  },
];

type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

/** The pages for a lowercase search: the ones with it in a name first, then the ones that hold such a setting. */
export function settingsPagesFor(
  query: string,
  names: (key: PlainMessageKey) => readonly string[],
  isOwner: boolean,
): { readonly group: SettingsGroup; readonly item: SettingsPageEntry }[] {
  const pages = SETTINGS_GROUPS.flatMap((group) => group.items.map((item) => ({ group, item }))).filter(({ item }) => item.id !== "members" || isOwner);
  const has = (texts: readonly string[] = []) => texts.some((text) => text.toLowerCase().includes(query));
  const named = pages.filter(({ item }) => has(names(item.labelKey)));
  return [...named, ...pages.filter((page) => !named.includes(page) && has(page.item.keywords))];
}
