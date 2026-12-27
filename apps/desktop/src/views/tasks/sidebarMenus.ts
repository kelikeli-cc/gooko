// Shared dropdown and right-click context menu builders for sidebar projects and tasks.
import type { MenuItem } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import {
  IconCheckmark1,
  IconClock,
  IconFinder,
  IconInbox,
  IconPlusLarge,
  IconSettingsGear2,
  IconSquareBehindSquare1,
  IconStopCircle,
  IconTextEdit,
} from "@/icons/central";
import type { TaskInfo } from "../../../../../src/protocol.ts";
import type { ConversationInfo, ProjectInfo } from "../../client.ts";
import { regionLocale, type useT } from "../../i18n.ts";
import { workWeekStart } from "../../systemClock.ts";
import { formatMessageTime } from "../../time.ts";
import { sessionBusy } from "./taskFinish.ts";
import { canPark, parkTimes } from "./taskList.ts";

/** Actions a task's menu can invoke from either a row button or a right-click context menu. */
export interface TaskMenuHandlers {
  isLocal: boolean;
  onDone: (task: TaskInfo) => void;
  onPark: (task: TaskInfo, until: number, note?: string) => void;
  onUnpark: (task: TaskInfo) => void;
  onRename: (id: string, title: string) => void;
  onStop: (id: string) => void;
  onRevealInFinder?: (path: string) => void;
}

const copyWithToast = (t: ReturnType<typeof useT>, text: string) =>
  void navigator.clipboard
    .writeText(text)
    .then(() => toast.success(t("session.copied")))
    .catch(() => undefined);

/** Project row menu items shared by the sidebar folder dropdown and right-click context menu. */
export function projectMenuItems(
  t: ReturnType<typeof useT>,
  project: ProjectInfo,
  opts: {
    readonly isLocal: boolean;
    readonly onEditProject: (id: string) => void;
    readonly onRevealInFinder?: (path: string) => void;
    readonly onNewTask?: (project: string) => void;
  },
): MenuItem[] {
  const reveal = opts.isLocal && opts.onRevealInFinder;
  return [
    ...(opts.onNewTask ? [{ label: t("tasks.new"), icon: IconPlusLarge, onSelect: () => opts.onNewTask?.(project.id) }] : []),
    { label: t("nav.projectSettings"), icon: IconSettingsGear2, onSelect: () => opts.onEditProject(project.id) },
    ...(reveal
      ? [{ label: t("media.revealInFinder"), icon: IconFinder, divider: Boolean(opts.onNewTask), onSelect: () => opts.onRevealInFinder?.(project.path) }]
      : []),
    {
      label: t("nav.copyPath"),
      icon: IconSquareBehindSquare1,
      divider: Boolean(opts.onNewTask && !reveal),
      onSelect: () => copyWithToast(t, project.path),
    },
  ];
}

/** "Later", with the usual times. A note or a time of one's own is on the "For you" page's rows (ParkMenu). */
function parkItem(t: ReturnType<typeof useT>, task: TaskInfo, onPark: TaskMenuHandlers["onPark"]): MenuItem {
  const { later, tomorrow, nextWeek } = parkTimes(undefined, workWeekStart(regionLocale()));
  const choice = (label: string, until: number): MenuItem => ({ label, description: formatMessageTime(until), onSelect: () => onPark(task, until) });
  return {
    label: t("tasks.park.later"),
    icon: IconClock,
    items: [
      ...(later ? [choice(t("tasks.park.laterToday"), later)] : []),
      choice(t("tasks.park.tomorrow"), tomorrow),
      choice(t("tasks.park.nextWeek"), nextWeek),
    ],
  };
}

/** Menu items for a task. `session`: its conversation, as the list has it. */
export function taskMenuItems(t: ReturnType<typeof useT>, task: TaskInfo, session: ConversationInfo | undefined, h: TaskMenuHandlers): MenuItem[] {
  const reveal = h.onRevealInFinder;
  const cwd = session?.cwd;
  const branch = session?.branch;
  return [
    { label: t("tasks.markDone"), icon: IconCheckmark1, disabled: sessionBusy(session), onSelect: () => h.onDone(task) },
    ...(canPark(task) ? [parkItem(t, task, h.onPark)] : []),
    ...(task.attention === "parked" ? [{ label: t("tasks.unpark"), icon: IconInbox, onSelect: () => h.onUnpark(task) }] : []),
    ...(session?.running ? [{ label: t("nav.stop"), icon: IconStopCircle, onSelect: () => h.onStop(task.id) }] : []),
    { label: t("tasks.rename"), icon: IconTextEdit, onSelect: () => h.onRename(task.id, task.title) },
    ...(cwd && h.isLocal && reveal ? [{ label: t("media.revealInFinder"), icon: IconFinder, divider: true, onSelect: () => reveal(cwd) }] : []),
    ...(cwd ? [{ label: t("nav.copyPath"), icon: IconSquareBehindSquare1, divider: !(h.isLocal && reveal), onSelect: () => copyWithToast(t, cwd) }] : []),
    ...(branch ? [{ label: t("session.copyBranch"), icon: IconSquareBehindSquare1, onSelect: () => copyWithToast(t, branch) }] : []),
  ];
}
