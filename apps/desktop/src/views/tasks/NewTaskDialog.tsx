// The one way a task starts: borderless composer, one line of what it is set to (project, branch/worktree, extra
// dirs), and under it the attachments and the model beside the one button that starts it. Who follows it up is not asked: the assistant whose conversation it came from, else the person's Gooko.
import * as stylex from "@stylexjs/stylex";
import { type ClipboardEvent, type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AttachmentChip } from "@/components/AttachmentChip";
import { ModelPicker } from "@/components/ModelPicker";
import { mediaStyles } from "@/components/media.styles";
import { NoModelNotice, noModelAvailable } from "@/components/NoModelNotice";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Kbd } from "@/components/ui/Kbd";
import { DropdownMenu, type DropdownMenuItem, onMenuSearchKeyDown } from "@/components/ui/Menu";
import { TextField } from "@/components/ui/TextField";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowUpWall, IconChevronDownMedium, IconFolder1, IconHome, IconPaperclip1 } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import { reportsProgress, sortIncoming } from "../../attachments.ts";
import { type FileObject, type GookoClient, useClient } from "../../client.ts";
import { shortHome } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { clampThinking, type ModelChoices, toLevel, toPicker } from "../../models.ts";
import { useRefusedFiles } from "../useRefusedFiles.ts";
import { buildCreateSessionWorktreeParams, initialRunOptions, NewTaskBranchControls, type ProjectRunOptions } from "./NewTaskBranchControls.tsx";
import { newTaskPillStyles } from "./newTaskPill.styles.ts";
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
  readonly file: File;
  readonly ref?: FileObject;
  readonly progress?: number;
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
  /** Open seed (project from a project's "+", who/text from selected text, or empty); null when closed. */
  readonly opened: NewTaskSeed | null;
  readonly homeId: string;
  readonly models: ModelChoices;
  /** Project of the currently viewed session, bubbled to the top of the project picker. */
  readonly contextProject?: string;
  /** Assistant currently viewed: follows up what starts from here when the seed names none. */
  readonly contextAssistant?: string;
  readonly onClose: () => void;
  /** The task started, to go to. */
  readonly onStarted: (id: string, project?: string) => void;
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
  /** Uploads under way: one taken out, or the dialog closed, stops them. */
  const underWay = useRef(new Map<string, AbortController>());

  const [text, setText] = useState("");
  const [lead, setLead] = useState(homeId);
  const [projectId, setProjectId] = useState(NONE);
  const [projectSearch, setProjectSearch] = useState("");
  const [runOptions, setRunOptions] = useState<ProjectRunOptions>(() => initialRunOptions(undefined));
  const [model, setModel] = useState<string | undefined>();
  const [thinking, setThinking] = useState<string | undefined>();
  const [uploads, setUploads] = useState<PendingUpload[]>([]);
  const { refused, refuse, dismiss: dismissRefused, clear: clearRefused } = useRefusedFiles();
  const [dragDepth, setDragDepth] = useState(0);
  const [busy, setBusy] = useState(false);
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
    setError("");
    busyRef.current = false;
    setBusy(false);
    setProjectSearch("");
    setProjectId(named);
    setRunOptions(initialRunOptions(projects.find((p) => p.id === named)));
    setModel(undefined);
    setThinking(undefined);
    setUploads([]);
    clearRefused();
    setDragDepth(0);
    attempt.current = undefined;
    setLead(seededLead);
  }, [isOpen, opened]);

  useEffect(() => {
    if (!isOpen) return;
    const going = underWay.current;
    return () => {
      for (const stop of going.values()) stop.abort();
    };
  }, [isOpen]);

  const follower = lists.includes(lead) ? lead : homeId;
  const uploading = uploads.some((u) => !u.ref && !u.error);
  const modelBlocked = noModelAvailable(models);

  const pickProject = useCallback(
    (id: string) => {
      setProjectId(id);
      setRunOptions(initialRunOptions(projects.find((p) => p.id === id)));
    },
    [projects],
  );

  const upload = ({ id, file }: PendingUpload) => {
    const patch = (change: Partial<PendingUpload>) => setUploads((prev) => prev.map((item) => (item.id === id ? { ...item, ...change } : item)));
    const stop = new AbortController();
    underWay.current.set(id, stop);
    patch({ error: undefined, progress: undefined });
    void client
      .uploadFile(homeId, file, { onProgress: reportsProgress(file.size, (progress) => patch({ progress })), signal: stop.signal })
      .then((ref) => patch({ ref }))
      .catch((reason: unknown) => patch({ error: reason instanceof Error ? reason.message : String(reason) }))
      .finally(() => underWay.current.delete(id));
  };

  const retryFile = (item: PendingUpload) => {
    setError("");
    upload(item);
  };

  const removeFile = (id: string) => {
    underWay.current.get(id)?.abort();
    setUploads((prev) => prev.filter((item) => item.id !== id));
    setError("");
  };

  const addFiles = (files: FileList | readonly File[]) => {
    if (!homeId) return;
    const limits = client.uploadLimits;
    const { take, tooLarge, tooMany } = sortIncoming(Array.from(files), uploads.length, limits);
    setError(tooMany ? t("composer.tooManyFiles", { max: limits.maxFiles }) : "");
    refuse(tooLarge, limits);
    const taken = take.map((file) => ({ id: crypto.randomUUID(), file }));
    setUploads((prev) => [...prev, ...taken]);
    for (const item of taken) upload(item);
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

  const selectedModel = model ?? models.fallback ?? models.models[0]?.id ?? "";
  const selectedPickerModel = models.models.find((m) => m.id === selectedModel);
  const picker = toPicker(thinking ?? models.thinking, selectedPickerModel);

  const submit = async () => {
    const typed = text.trim();
    if (!typed || !homeId || busyRef.current) return;
    if (uploading || modelBlocked) return;
    // As in the composer: a file that did not go up is sent again or taken out, not left behind unsaid.
    if (uploads.some((u) => u.error)) return void setError(t("composer.uploadIncomplete"));
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const readyFiles = uploads.map((u) => u.ref).filter((r): r is FileObject => Boolean(r));
      const fileIds = readyFiles.map((f) => ({ id: f.id, name: f.name }));
      const wt = project ? buildCreateSessionWorktreeParams(project, runOptions) : {};
      const params = {
        ...(project ? { project: project.id } : {}),
        message: typed,
        list: follower,
        ...wt,
        ...(fileIds.length ? { fileIds } : {}),
        ...(model ? { model } : {}),
        ...(thinking ? { thinking } : {}),
      };
      const payload = JSON.stringify(params);
      if (attempt.current?.payload !== payload) attempt.current = { key: crypto.randomUUID(), payload };
      const answer = await client.request<{ conversation: string }>("create_session", params, attempt.current.key);
      attempt.current = undefined;
      onClose();
      onStarted(answer.conversation, project?.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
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
    if (!e.clipboardData?.files?.length) return;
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
      closeOnBackdrop={!text.trim() && uploads.length + refused.length === 0 && !busy}
      error={error}
      footer={
        <>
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
          <span {...stylex.props(styles.footHint)}>{follower !== homeId ? t("tasks.followedBy", { name: listName(follower) }) : null}</span>
          <Button loading={busy} disabled={!canSubmit || uploading || modelBlocked} onClick={() => void submit()}>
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
          placeholder={t("composer.placeholderNew")}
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
            if (event.shiftKey) return;
            event.preventDefault();
            void submit();
          }}
          {...stylex.props(styles.composer)}
        />

        {uploads.length + refused.length > 0 && (
          <div {...stylex.props(styles.uploads)}>
            {uploads.map((item) => (
              <AttachmentChip
                key={item.id}
                name={item.file.name}
                mediaType={item.file.type}
                size={item.file.size}
                status={item.error ? "error" : item.ref ? "ready" : "uploading"}
                progress={item.progress}
                error={item.error}
                disabled={busy}
                onRetry={() => retryFile(item)}
                onRemove={() => removeFile(item.id)}
              />
            ))}
            {refused.map((item) => (
              <AttachmentChip
                key={item.id}
                name={item.name}
                size={item.size}
                status={item.status}
                error={item.error}
                disabled={busy}
                onRemove={() => dismissRefused(item.id)}
              />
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

          {project && (
            <NewTaskBranchControls key={project.id} client={client} project={project} projects={projects} options={runOptions} onChange={setRunOptions} />
          )}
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
    fontSize: 14,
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
