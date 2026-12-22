// The one way a task starts: borderless composer, one line of what it is set to (project, branch/worktree, extra
// dirs, due date), and under it the attachments and the model beside two outcomes: start it now, or only note it. Who follows it up is not asked: the assistant whose conversation it came from, else the person's Gooko.
import * as stylex from "@stylexjs/stylex";
import { type ClipboardEvent, type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ModelPicker } from "@/components/ModelPicker";
import { mediaStyles } from "@/components/media.styles";
import { NoModelNotice, noModelAvailable } from "@/components/NoModelNotice";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Kbd } from "@/components/ui/Kbd";
import { DropdownMenu, type DropdownMenuItem, onMenuSearchKeyDown } from "@/components/ui/Menu";
import { Spinner } from "@/components/ui/Spinner";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowUpWall, IconChevronDownMedium, IconClock, IconCrossMedium, IconFolder1, IconHome, IconPaperclip1 } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import { type FileObject, type GookoClient, useClient } from "../../client.ts";
import { shortHome } from "../../format.ts";
import { regionLocale, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { isPrimaryModifier } from "../../keys.ts";
import { clampThinking, type ModelChoices, toLevel, toPicker } from "../../models.ts";
import { workWeekStart } from "../../systemClock.ts";
import { buildCreateSessionWorktreeParams, initialRunOptions, NewTaskBranchControls, type ProjectRunOptions } from "./NewTaskBranchControls.tsx";
import { newTaskPillStyles } from "./newTaskPill.styles.ts";
import { nextWeekStart, offsetDay, titleAndSummary } from "./taskGroups.ts";
import { useTaskListName } from "./taskText.ts";

const NONE = "";

export interface NewTaskSeed {
  readonly project?: string;
  /** The assistant (its conversation id) it came from: the one that follows it up. */
  readonly who?: string;
  readonly text?: string;
}

interface PendingUpload {
  readonly id: string;
  readonly name: string;
  readonly ref?: FileObject;
  readonly error?: string;
}

export function NewTaskDialog({
  client,
  opened,
  homeId,
  models,
  contextProject,
  contextAssistant,
  onClose,
  onStarted,
  onAddProject,
  onEditProject,
  onOpenModels,
}: {
  readonly client: GookoClient;
  /** Open seed (project from a project's "+", who/text from a message action, or empty); null when closed. */
  readonly opened: NewTaskSeed | null;
  readonly homeId: string;
  readonly models: ModelChoices;
  /** Project of the currently viewed session, bubbled to the top of the project picker. */
  readonly contextProject?: string;
  /** Assistant currently viewed: follows up what starts from here when the seed names none. */
  readonly contextAssistant?: string;
  readonly onClose: () => void;
  /** Work started in a project: its session, to go to. */
  readonly onStarted: (sessionId: string, project: string) => void;
  readonly onAddProject: () => void;
  readonly onEditProject: (id: string) => void;
  readonly onOpenModels?: () => void;
}) {
  const t = useT();
  const projects = useClient(client, () => client.projects);
  const assistants = useClient(client, () => client.assistants);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);
  const attempt = useRef<{ key: string; payload: string } | undefined>(undefined);

  const [text, setText] = useState("");
  const [lead, setLead] = useState(homeId);
  const [projectId, setProjectId] = useState(NONE);
  const [dueOn, setDueOn] = useState("");
  const [projectSearch, setProjectSearch] = useState("");
  const [runOptions, setRunOptions] = useState<ProjectRunOptions>(() => initialRunOptions(undefined));
  const [model, setModel] = useState<string | undefined>();
  const [thinking, setThinking] = useState<string | undefined>();
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  const [dragDepth, setDragDepth] = useState(0);
  const [busy, setBusy] = useState(false);
  /** Which button the running request came from: only that one shows the spinner. */
  const [busyMode, setBusyMode] = useState<"start" | "note">("start");
  const [error, setError] = useState("");

  const lists = useMemo(() => [homeId, ...assistants.map((a) => a.conversationId)].filter(Boolean), [homeId, assistants]);
  const listName = useTaskListName(assistants, homeId);
  const project = projects.find((p) => p.id === projectId);
  const isOpen = opened !== null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: initialize once per opening from the active context
  useEffect(() => {
    if (!isOpen) return;
    const named = opened?.project && projects.some((p) => p.id === opened.project) ? opened.project : NONE;
    const seededLead = [opened?.who, contextAssistant].find((id) => id && lists.includes(id)) ?? homeId;
    setText(opened?.text ?? "");
    setDueOn("");
    setError("");
    busyRef.current = false;
    setBusy(false);
    setProjectSearch("");
    setProjectId(named);
    setRunOptions(initialRunOptions(projects.find((p) => p.id === named)));
    setModel(undefined);
    setThinking(undefined);
    setUploads([]);
    setDragDepth(0);
    attempt.current = undefined;
    setLead(seededLead);
  }, [isOpen, opened]);

  const follower = lists.includes(lead) ? lead : homeId;
  /** Starting it opens a session in the project right away; without one, it goes to the assistant to arrange. */
  const starts = Boolean(project);
  const uploading = starts && uploads.some((u) => !u.ref && !u.error);
  const modelBlocked = noModelAvailable(models);
  /** Attachments go with a session only: a note would drop them, so it waits until they are removed. */
  const noteDropsFiles = starts && uploads.length > 0;

  // Drop staged uploads when switching to a mode without a session (they only apply to starting a project conversation).
  useEffect(() => {
    if (!starts) setUploads((prev) => (prev.length > 0 ? [] : prev));
  }, [starts]);

  const pickProject = useCallback(
    (id: string) => {
      setProjectId(id);
      setRunOptions(initialRunOptions(projects.find((p) => p.id === id)));
      setUploads([]);
    },
    [projects],
  );

  const addFiles = (files: FileList | readonly File[]) => {
    if (!homeId) return;
    const incoming = Array.from(files);
    if (!incoming.length) return;
    for (const file of incoming) {
      const id = crypto.randomUUID();
      setUploads((prev) => [...prev, { id, name: file.name }]);
      void client
        .uploadFile(homeId, file)
        .then((ref) => {
          setUploads((prev) => prev.map((item) => (item.id === id ? { ...item, ref } : item)));
        })
        .catch((reason: unknown) => {
          const message = reason instanceof Error ? reason.message : String(reason);
          setUploads((prev) => prev.map((item) => (item.id === id ? { ...item, error: message } : item)));
        });
    }
  };

  const sortedProjects = useMemo(() => {
    if (!contextProject) return projects;
    const active = projects.find((p) => p.id === contextProject);
    if (!active) return projects;
    return [active, ...projects.filter((p) => p.id !== contextProject)];
  }, [projects, contextProject]);

  const projectItems = useMemo<DropdownMenuItem[]>(() => {
    const query = projectSearch.trim().toLowerCase();
    const shown = sortedProjects.filter((p) => !query || p.title.toLowerCase().includes(query) || p.folders.some((f) => f.path.toLowerCase().includes(query)));
    return [
      {
        label: t("tasks.newNoProject"),
        type: "radio" as const,
        checked: !projectId,
        onSelect: () => pickProject(NONE),
      },
      ...shown.map((p, i) => ({
        label: p.title,
        description: p.folders.length > 1 ? `${shortHome(p.path)} · ${t("project.folderCount", { count: p.folders.length })}` : shortHome(p.path),
        type: "radio" as const,
        divider: i === 0,
        checked: p.id === projectId,
        onSelect: () => pickProject(p.id),
      })),
      {
        label: t("new.addProject"),
        divider: true,
        disabled: busy,
        onSelect: () => {
          if (busyRef.current) return;
          onClose();
          onAddProject();
        },
      },
      ...(project
        ? [
            {
              label: t("new.projectSettings"),
              disabled: busy,
              onSelect: () => {
                if (busyRef.current) return;
                onClose();
                onEditProject(project.id);
              },
            },
          ]
        : []),
    ];
  }, [sortedProjects, project, projectId, projectSearch, pickProject, busy, onAddProject, onEditProject, onClose, t]);

  const now = new Date();
  const today = offsetDay(0, now);
  const tomorrow = offsetDay(1, now);
  const nextWeek = nextWeekStart(now, workWeekStart(regionLocale()));
  const dueLabel = !dueOn ? t("tasks.dueDate") : dueOn === today ? t("tasks.dueToday") : dueOn === tomorrow ? t("tasks.dueTomorrow") : dueOn;

  const dueItems = useMemo<DropdownMenuItem[]>(
    () => [
      { label: t("tasks.dueToday"), description: today, type: "radio", checked: dueOn === today, onSelect: () => setDueOn(today) },
      { label: t("tasks.dueTomorrow"), description: tomorrow, type: "radio", checked: dueOn === tomorrow, onSelect: () => setDueOn(tomorrow) },
      { label: t("tasks.dueNextWeek"), description: nextWeek, type: "radio", checked: dueOn === nextWeek, onSelect: () => setDueOn(nextWeek) },
      ...(dueOn ? [{ label: t("tasks.dueClear"), divider: true, onSelect: () => setDueOn("") }] : []),
    ],
    [dueOn, today, tomorrow, nextWeek, t],
  );

  const selectedModel = model ?? models.fallback ?? models.models[0]?.id ?? "";
  const selectedPickerModel = models.models.find((m) => m.id === selectedModel);
  const picker = toPicker(thinking ?? models.thinking, selectedPickerModel);

  /** `start`: work begins now (a session in the project, or the assistant arranges it); `note`: the person's own to-do. */
  const submit = async (mode: "start" | "note", keepOpen = false) => {
    const typed = text.trim();
    if (!typed || !homeId || busyRef.current) return;
    if (mode === "start" && (uploading || modelBlocked)) return;
    if (mode === "note" && noteDropsFiles) return;
    busyRef.current = true;
    setBusyMode(mode);
    setBusy(true);
    setError("");
    try {
      if (mode === "start" && project) {
        const readyFiles = uploads.map((u) => u.ref).filter((r): r is FileObject => Boolean(r));
        const fileIds = readyFiles.map((f) => ({ id: f.id, name: f.name }));
        const wt = buildCreateSessionWorktreeParams(project, runOptions);
        const params = {
          project: project.id,
          message: typed,
          list: follower,
          ...wt,
          ...(dueOn ? { dueOn } : {}),
          ...(fileIds.length ? { fileIds } : {}),
          ...(model ? { model } : {}),
          ...(thinking ? { thinking } : {}),
        };
        const payload = JSON.stringify(params);
        if (attempt.current?.payload !== payload) attempt.current = { key: crypto.randomUUID(), payload };
        const answer = await client.request<{ conversation: string }>("create_session", params, attempt.current.key);
        attempt.current = undefined;
        onClose();
        onStarted(answer.conversation, project.id);
        return;
      }
      const { title, summary } = titleAndSummary(typed);
      const saveParams = {
        title,
        ...(summary ? { summary } : {}),
        ...(project ? { project: project.id } : {}),
        ...(dueOn ? { dueOn } : {}),
        ...(mode === "note" ? { owner: "person", list: homeId } : { owner: "assistant", list: follower }),
      };
      const savePayload = JSON.stringify(saveParams);
      if (attempt.current?.payload !== savePayload) attempt.current = { key: crypto.randomUUID(), payload: savePayload };
      await client.request("task_save", saveParams, attempt.current.key);
      attempt.current = undefined;
      if (keepOpen) {
        toast.success(t("tasks.addedToast"));
        setText("");
        setDueOn("");
        setUploads([]);
        requestAnimationFrame(() => textareaRef.current?.focus());
        return;
      }
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const hasFiles = (e: DragEvent) => starts && Array.from(e.dataTransfer?.types ?? []).includes("Files");
  const onDragEnter = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragDepth((d) => d + 1);
  };
  const onDragOver = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  };
  const onDragLeave = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragDepth((d) => Math.max(0, d - 1));
  };
  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragDepth(0);
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!starts || !e.clipboardData?.files?.length) return;
    e.preventDefault();
    addFiles(e.clipboardData.files);
  };

  const canSubmit = Boolean(text.trim()) && Boolean(homeId);

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t("tasks.new")}
      width={560}
      closeButton
      closeLabel={t("common.close")}
      closeOnBackdrop={!text.trim() && uploads.length === 0 && !busy}
      error={error}
      footer={
        <>
          {starts && (
            <div {...stylex.props(styles.footLead)}>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files?.length) addFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <Tooltip content={t("composer.attach")}>
                <button
                  type="button"
                  aria-label={t("composer.attach")}
                  {...stylex.props(newTaskPillStyles.pill, newTaskPillStyles.pillIconOnly)}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Icon icon={IconPaperclip1} size={14} className={stylex.props(newTaskPillStyles.pillIcon).className} />
                </button>
              </Tooltip>
              {models.models.length > 0 && (
                <ModelPicker
                  models={models.models}
                  value={selectedModel}
                  onChange={(id) => {
                    setModel(id);
                    const nextModel = models.models.find((m) => m.id === id);
                    setThinking((prev) => clampThinking(prev ?? models.thinking, nextModel));
                  }}
                  thinking={picker.thinking}
                  onThinkingChange={(on) => setThinking(toLevel(on, picker.effort, selectedPickerModel))}
                  effort={picker.effort}
                  onEffortChange={(next) => setThinking(toLevel(true, next, selectedPickerModel))}
                />
              )}
            </div>
          )}
          <span {...stylex.props(styles.footHint)}>{follower !== homeId ? t("tasks.followedBy", { name: listName(follower) }) : null}</span>
          <Tooltip content={t("tasks.addAnotherHint")} shortcut="⌘⇧↩">
            <Button
              variant="secondary"
              loading={busy && busyMode === "note"}
              disabled={(busy && busyMode !== "note") || !canSubmit || noteDropsFiles}
              onClick={() => void submit("note")}
            >
              {t("tasks.noteAction")}
            </Button>
          </Tooltip>
          <Button
            loading={busy && busyMode === "start"}
            disabled={(busy && busyMode !== "start") || !canSubmit || uploading || modelBlocked}
            onClick={() => void submit("start")}
          >
            {t("tasks.startAction")}
            <Kbd keys="enter" xstyle={styles.ctaKbd} />
          </Button>
        </>
      }
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: file drop target inside the new-task dialog */}
      <div {...stylex.props(styles.shell)} onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
        {dragDepth > 0 && (
          <div {...stylex.props(mediaStyles.dropOverlay, styles.dropOverlay)} aria-hidden="true">
            <div {...stylex.props(mediaStyles.dropFrame)}>
              <div {...stylex.props(mediaStyles.dropHint)}>
                <span {...stylex.props(mediaStyles.dropHintIcon)}>
                  <Icon icon={IconArrowUpWall} size={18} />
                </span>
                <b {...stylex.props(mediaStyles.dropHintTitle)}>{t("composer.attach")}</b>
              </div>
            </div>
          </div>
        )}

        <textarea
          ref={textareaRef}
          data-autofocus=""
          dir="auto"
          aria-label={t("tasks.newWhat")}
          placeholder={starts ? t("composer.placeholderNew") : t("tasks.newWhat")}
          value={text}
          rows={3}
          onChange={(event) => {
            setText(event.target.value);
            setError("");
          }}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            if (event.key !== "Enter") return;
            if (isPrimaryModifier(event) && event.shiftKey) {
              event.preventDefault();
              void submit("note", true);
              return;
            }
            if (event.shiftKey) return;
            event.preventDefault();
            void submit("start");
          }}
          {...stylex.props(styles.composer)}
        />

        {uploads.length > 0 && starts && (
          <div {...stylex.props(styles.uploads)}>
            {uploads.map((item) => (
              <span key={item.id} {...stylex.props(styles.uploadChip, Boolean(item.error) && styles.uploadChipError)} title={item.error ?? item.name}>
                {!item.ref && !item.error && <Spinner size={11} />}
                <span {...stylex.props(styles.uploadName)}>{item.name}</span>
                <button
                  type="button"
                  aria-label={t("tasks.remove")}
                  onClick={() => setUploads((prev) => prev.filter((u) => u.id !== item.id))}
                  {...stylex.props(styles.uploadRemove)}
                >
                  <Icon icon={IconCrossMedium} size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        {modelBlocked && <NoModelNotice client={client} onOpenModels={onOpenModels} />}

        <div {...stylex.props(styles.bar)}>
          <DropdownMenu
            aria-label={t("new.project")}
            items={projectItems}
            width={300}
            onOpenChange={(open) => {
              if (!open) setProjectSearch("");
            }}
            header={
              <div {...stylex.props(newTaskPillStyles.menuHead)}>
                <TextField
                  size="sm"
                  aria-label={t("new.searchProjects")}
                  placeholder={t("new.searchProjects")}
                  value={projectSearch}
                  clearable
                  onClear={() => setProjectSearch("")}
                  onChange={(e) => setProjectSearch(e.target.value)}
                  onKeyDown={onMenuSearchKeyDown(false)}
                />
              </div>
            }
            trigger={({ open, triggerProps }) => (
              <button
                type="button"
                {...stylex.props(newTaskPillStyles.pill, newTaskPillStyles.pillActive, open && newTaskPillStyles.pillOpen)}
                {...triggerProps}
              >
                <Icon icon={project ? IconFolder1 : IconHome} size={13} className={stylex.props(newTaskPillStyles.pillIcon).className} />
                <span {...stylex.props(newTaskPillStyles.pillLabel)}>{project?.title ?? t("new.project")}</span>
                <Icon icon={IconChevronDownMedium} size={11} className={stylex.props(newTaskPillStyles.pillCaret).className} />
              </button>
            )}
          />

          {starts && project && (
            <NewTaskBranchControls key={project.id} client={client} project={project} projects={projects} options={runOptions} onChange={setRunOptions} />
          )}

          <DropdownMenu
            aria-label={t("tasks.dueDate")}
            items={dueItems}
            width={230}
            header={
              <div {...stylex.props(newTaskPillStyles.menuHead)}>
                <TextField size="sm" type="date" aria-label={t("tasks.dueDate")} value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
              </div>
            }
            trigger={({ open, triggerProps }) => (
              <button
                type="button"
                {...stylex.props(
                  newTaskPillStyles.pill,
                  newTaskPillStyles.pillWhole,
                  Boolean(dueOn) && newTaskPillStyles.pillActive,
                  open && newTaskPillStyles.pillOpen,
                )}
                {...triggerProps}
              >
                <Icon icon={IconClock} size={13} className={stylex.props(newTaskPillStyles.pillIcon).className} />
                <span {...stylex.props(newTaskPillStyles.pillLabel)}>{dueLabel}</span>
                <Icon icon={IconChevronDownMedium} size={11} className={stylex.props(newTaskPillStyles.pillCaret).className} />
              </button>
            )}
          />
        </div>
      </div>
    </Dialog>
  );
}

const styles = stylex.create({
  shell: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: 12,
  },
  dropOverlay: {
    borderRadius: radii.md,
  },
  composer: {
    display: "block",
    width: "100%",
    fieldSizing: "content",
    minHeight: "3.2lh",
    maxHeight: "10lh",
    paddingBlock: 2,
    paddingInline: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    outline: "none",
    color: colors.strong,
    fontFamily: "inherit",
    fontSize: 15,
    lineHeight: 1.55,
    resize: "none",
    overflowY: "auto",
    scrollbarWidth: "thin",
    "::placeholder": {
      color: colors.hint,
    },
  },
  uploads: {
    display: "flex",
    flexWrap: "wrap",
    gap: 6,
  },
  uploadChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    maxWidth: 220,
    height: 24,
    paddingInline: 8,
    borderRadius: radii.sm,
    backgroundColor: colors.chip,
    color: colors.ink,
    fontSize: 12,
  },
  uploadChipError: {
    backgroundColor: colors.dangerSoft,
    color: colors.danger,
  },
  uploadName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  uploadRemove: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 16,
    height: 16,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: { default: colors.muted, ":hover": colors.strong },
  },
  // What the task is set to, on one line: long names give way, nothing wraps.
  bar: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    minWidth: 0,
    paddingBottom: 12,
    // The dialog's own space over its footer, taken back: as much under the line as over it.
    marginBottom: -8,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: colors.line,
  },
  // What goes with the message, in line with the text over it (the button's own inset taken back).
  footLead: {
    display: "inline-flex",
    alignItems: "center",
    gap: 2,
    minWidth: 0,
    marginInlineStart: -6,
  },
  // Takes what is left and no more, so a long name never pushes the buttons to a second line.
  footHint: {
    flex: "1 1 0",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.muted,
    fontSize: 12,
  },
  ctaKbd: {
    marginInlineStart: 2,
    opacity: 0.78,
  },
});
