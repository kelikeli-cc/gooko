// A task's card: where it stands, what was said about it, what it made, and the fields a person edits on it
// (title, summary, due date). Opened from the task page, sidebar context menu, or a conversation's header menu.
import * as stylex from "@stylexjs/stylex";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TextArea } from "@/components/ui/TextArea";
import { TextField } from "@/components/ui/TextField";
import { colors } from "@/theme/tokens.stylex";
import { type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { markOf } from "./sidebarTasks.ts";
import { TaskMark } from "./TaskRow.tsx";
import { useTaskActions, useTaskText } from "./taskText.ts";

export function TaskCardDialog({
  client,
  taskId,
  listName,
  onClose,
  onOpenSession,
}: {
  readonly client: GookoClient;
  /** The task shown; none closes the card. */
  readonly taskId?: string;
  readonly listName: (list: string) => string;
  readonly onClose: () => void;
  /** Where the card is not already beside its session: opens it. */
  readonly onOpenSession?: (id: string) => void;
}) {
  const t = useT();
  const live = useClient(client, () => (taskId ? client.tasks.find((item) => item.id === taskId) : undefined));
  // The last task shown stays while the card closes, so it does not empty on its way out.
  const [kept, setKept] = useState(live);
  if (live && live !== kept) setKept(live);
  const task = live ?? kept;
  const { cardLine } = useTaskText(listName);
  const actions = useTaskActions(client);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [dueOn, setDueOn] = useState("");
  // What the fields held when the card opened: only what the person changed from that is saved, so a title the
  // assistant changed meanwhile is not written over by the one the card opened with.
  const [opened, setOpened] = useState({ title: "", summary: "", dueOn: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const shown = useRef(taskId);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when another task is opened, not on each update of it
  useEffect(() => {
    shown.current = taskId;
    const fields = { title: task?.title ?? "", summary: task?.summary ?? "", dueOn: task?.dueOn ?? "" };
    setOpened(fields);
    setTitle(fields.title);
    setSummary(fields.summary);
    setDueOn(fields.dueOn);
    setError("");
    setBusy(false);
  }, [taskId]);
  // Its task went (taken off the list here or elsewhere): the card is closed, and stays closed if the task comes back.
  useEffect(() => {
    if (taskId && !live) onClose();
  }, [taskId, live, onClose]);
  if (!task) return null;

  const trimmedSummary = summary.trim();
  const changed = {
    title: title.trim() !== opened.title,
    summary: trimmedSummary !== opened.summary.trim(),
    dueOn: dueOn !== opened.dueOn,
  };
  const dirty = changed.title || changed.summary || changed.dueOn;
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!title.trim() || busy) return;
    if (!dirty) return onClose();
    const id = task.id;
    setBusy(true);
    setError("");
    try {
      await client.request("task_save", {
        id,
        ...(changed.title ? { title: title.trim() } : {}),
        ...(changed.summary ? { summary: trimmedSummary } : {}),
        ...(changed.dueOn ? { dueOn: dueOn || "none" } : {}),
      });
      // The card may show another task by now: that one is left alone.
      if (shown.current === id) onClose();
    } catch (reason) {
      if (shown.current === id) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (shown.current === id) setBusy(false);
    }
  };
  const resolved = task.attention === "done";
  // Where it stands, then its line (the summary is shown whole under this line: not here a second time).
  const said = cardLine(task);
  const sessionId = task.sessionId && client.conversations.some((c) => c.id === task.sessionId) ? task.sessionId : undefined;

  return (
    <Dialog
      open={Boolean(live)}
      onOpenChange={(open) => !open && onClose()}
      title={t("tasks.cardTitle")}
      size="md"
      error={error}
      // A press beside the card does not throw away what was typed into it.
      closeOnBackdrop={!dirty && !busy}
      closeLabel={t("common.close")}
      footer={
        <>
          {sessionId && onOpenSession && (
            <Button
              variant="ghost"
              onClick={() => {
                onClose();
                onOpenSession(sessionId);
              }}
            >
              {t("tasks.openSession")}
            </Button>
          )}
          {task.attention === "parked" && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                onClose();
                void actions.unpark(task);
              }}
            >
              {t("tasks.unpark")}
            </Button>
          )}
          {/* Read first: with nothing changed the card's own action is done or reopen; Save shows once there is something to save. */}
          <Button
            variant={dirty ? "secondary" : "primary"}
            disabled={busy}
            onClick={() => {
              onClose();
              void (resolved ? actions.reopen(task) : actions.done(task));
            }}
          >
            {resolved ? (task.auto ? t("tasks.restore") : t("tasks.reopen")) : t("tasks.markDone")}
          </Button>
          {dirty && (
            <Button loading={busy} disabled={!title.trim()} onClick={() => void save()}>
              {t("settings.save")}
            </Button>
          )}
        </>
      }
    >
      <form onSubmit={(event) => void save(event)} {...stylex.props(styles.body)}>
        <p {...stylex.props(styles.state)}>
          <span {...stylex.props(styles.markBox)}>
            <TaskMark mark={markOf(task)} />
          </span>
          <span dir="auto" {...stylex.props(styles.said)}>
            {[listName(task.list), said].filter(Boolean).join(" · ")}
          </span>
        </p>
        {task.resources && task.resources.length > 0 && (
          <ul aria-label={t("tasks.resources")} {...stylex.props(styles.resources)}>
            {task.resources.map((resource) => (
              <li key={`${resource.kind}:${resource.name}:${resource.link ?? ""}`} dir="auto" {...stylex.props(styles.resource)}>
                {resource.link ? (
                  <a href={resource.link} target="_blank" rel="noopener noreferrer" {...stylex.props(styles.link)}>
                    {resource.name}
                  </a>
                ) : (
                  resource.name
                )}
              </li>
            ))}
          </ul>
        )}
        <TextField label={t("tasks.titleLabel")} value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} />
        <TextArea
          label={t("tasks.summaryLabel")}
          optional
          minRows={2}
          maxRows={6}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          onSubmitShortcut={() => void save()}
        />
        <TextField label={t("tasks.dueDate")} type="date" optional value={dueOn} onChange={(event) => setDueOn(event.target.value)} />
        {/* Enter in a field saves. */}
        <button type="submit" hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

const styles = stylex.create({
  body: { display: "grid", gap: 14 },
  state: { display: "flex", alignItems: "flex-start", gap: 8, margin: 0 },
  markBox: { display: "grid", flex: "none", placeItems: "center", width: 12, height: 20 },
  said: { minWidth: 0, color: colors.text, fontSize: 13, lineHeight: "20px", overflowWrap: "anywhere" },
  resources: { display: "grid", gap: 4, margin: 0, padding: 0, listStyle: "none" },
  resource: { color: colors.text, fontSize: 13, lineHeight: "20px", overflowWrap: "anywhere" },
  link: { color: colors.link, textDecorationLine: { default: "none", ":hover": "underline" } },
});
