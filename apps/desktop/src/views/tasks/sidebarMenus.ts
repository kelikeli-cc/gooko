// Shared dropdown and right-click context menu builders for sidebar projects, tasks, and standalone sessions.
import type { MenuItem } from "@/components/ui/Menu";
import { toast } from "@/components/ui/Toaster";
import {
  IconArchive,
  IconCheckmark1,
  IconEyeOpen,
  IconFolderOpen,
  IconPencil,
  IconRobot2,
  IconSettingsGear2,
  IconSquareBehindSquare1,
  IconStopCircle,
  IconTextEdit,
  IconTrashCan,
  IconUser,
} from "@/icons/central";
import type { TaskInfo } from "../../../../../src/protocol.ts";
import type { ConversationInfo, ProjectInfo } from "../../client.ts";
import type { useT } from "../../i18n.ts";
import type { Page } from "../../navigation.ts";
import { sessionBusy } from "./taskFinish.ts";

/** Actions a task or session menu can invoke from either a row button or a right-click context menu. */
export interface TaskMenuHandlers {
  isLocal: boolean;
  /** The assistant a task of the person's own would be handed to. */
  handName: (list: string) => string;
  onPage: (page: Page) => void;
  onDone: (task: TaskInfo) => void;
  onPark: (task: TaskInfo, until?: number, note?: string) => void;
  onUnpark: (task: TaskInfo) => void;
  onRemove: (task: TaskInfo) => void;
  onHand: (task: TaskInfo, to: "assistant" | "person") => void;
  onRename: (sessionId: string) => void;
  onStop: (sessionId: string) => void;
  onArchiveSession: (sessionId: string) => void;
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
    ...(opts.onNewTask ? [{ label: t("tasks.new"), icon: IconPencil, onSelect: () => opts.onNewTask?.(project.id) }] : []),
    { label: t("nav.projectSettings"), icon: IconSettingsGear2, onSelect: () => opts.onEditProject(project.id) },
    ...(reveal
      ? [{ label: t("media.revealInFinder"), icon: IconFolderOpen, divider: Boolean(opts.onNewTask), onSelect: () => opts.onRevealInFinder?.(project.path) }]
      : []),
    {
      label: t("nav.copyPath"),
      icon: IconSquareBehindSquare1,
      divider: Boolean(opts.onNewTask && !reveal),
      onSelect: () => copyWithToast(t, project.path),
    },
  ];
}

/** Menu items for a task (with its session, if any) or a standalone session. */
export function taskMenuItems(t: ReturnType<typeof useT>, task: TaskInfo | undefined, session: ConversationInfo | undefined, h: TaskMenuHandlers): MenuItem[] {
  if (!task && !session) return [];
  const reveal = h.onRevealInFinder;
  const cwd = session?.cwd;
  const branch = session?.branch;
  return [
    ...(task ? [{ label: t("tasks.markDone"), icon: IconCheckmark1, disabled: sessionBusy(session), onSelect: () => h.onDone(task) }] : []),
    ...(task?.attention === "parked" ? [{ label: t("tasks.unpark"), icon: IconEyeOpen, onSelect: () => h.onUnpark(task) }] : []),
    ...(task ? [{ label: t("tasks.details"), icon: IconPencil, onSelect: () => h.onPage({ kind: "tasks", task: task.id }) }] : []),
    // Whose it is to do: handed to the assistant whose list it is on (their Gooko when that one is gone), or taken back.
    ...(task?.owner === "person"
      ? [{ label: t("tasks.handTo", { name: h.handName(task.list) }), icon: IconRobot2, onSelect: () => h.onHand(task, "assistant") }]
      : []),
    ...(task?.owner === "assistant" ? [{ label: t("tasks.takeBack"), icon: IconUser, onSelect: () => h.onHand(task, "person") }] : []),
    ...(session ? [{ label: t("session.rename"), icon: IconTextEdit, divider: Boolean(task), onSelect: () => h.onRename(session.id) }] : []),
    ...(session?.running ? [{ label: t("nav.stop"), icon: IconStopCircle, onSelect: () => h.onStop(session.id) }] : []),
    ...(cwd && h.isLocal && reveal ? [{ label: t("media.revealInFinder"), icon: IconFolderOpen, onSelect: () => reveal(cwd) }] : []),
    ...(cwd ? [{ label: t("nav.copyPath"), icon: IconSquareBehindSquare1, onSelect: () => copyWithToast(t, cwd) }] : []),
    ...(branch ? [{ label: t("session.copyBranch"), icon: IconSquareBehindSquare1, onSelect: () => copyWithToast(t, branch) }] : []),
    task
      ? { label: t("tasks.remove"), icon: IconTrashCan, danger: true, divider: true, disabled: sessionBusy(session), onSelect: () => h.onRemove(task) }
      : {
          label: t("session.archive"),
          icon: IconArchive,
          danger: true,
          divider: true,
          disabled: sessionBusy(session),
          onSelect: () => session && h.onArchiveSession(session.id),
        },
  ];
}
