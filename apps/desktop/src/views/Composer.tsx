// The message box: a writing card – attachments, text, model picker, attach, send / stop –
// on a gray tray whose last row carries where the work happens (project, branch; pickers when starting a session).
// Supports + file picker, Cmd+V pasting screenshots/files, and drag-and-drop.

import * as stylex from "@stylexjs/stylex";
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Kbd } from "@/components/ui/Kbd";
import { Spinner } from "@/components/ui/Spinner";
import { toast } from "@/components/ui/Toaster";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowUp } from "@/icons/central";
import { isOversizedImage } from "../../../../src/shared/file-preview.ts";
import type { FileObject, GookoClient, MessageQuote, QueuedMessage } from "../client.ts";
import { modalIsOpen } from "../components/focusTrap.ts";
import { ImageLightbox, type LightboxImage } from "../components/LazyImageLightbox.tsx";
import { ModelPicker } from "../components/ModelPicker.tsx";
import { textToSend } from "../composerMarkdown.ts";
import { type DraftAttachment, draftStore, isHeicFile, isImageFile } from "../drafts.ts";
import { fileResolver, isRenderableInlineImageMime, isVideoMime } from "../files/resolver.ts";
import { useT } from "../i18n.ts";
import { Icon, IconStopFill } from "../icon.tsx";
import { clampThinking, type ModelChoices, toLevel, toPicker } from "../models.ts";
import { composerStyles } from "./Composer.styles.ts";
import { ComposerAttachments } from "./ComposerAttachments.tsx";
import { ComposerAttachTrigger } from "./ComposerAttachTrigger.tsx";
import { ComposerEditor, type ComposerEditorHandle } from "./ComposerEditor.tsx";
import { ComposerNotice, useComposerNotice } from "./ComposerNotice.tsx";
import { ComposerQuote, useDraftQuote } from "./ComposerQuote.tsx";
import { escapeOutcome, windowEscContext } from "./conversation/escapeStop.ts";
import { unsentTextFallback, useUnsentFirstMessage } from "./useUnsentFirstMessage.ts";

export type SendHow = "prompt" | "steer" | "follow_up";

export interface ComposerHandle {
  insertPrefix(prefix: string): void;
  appendText(text: string): void;
  addFiles(files: FileList | File[]): void;
  /** The message being written replies to this passage (in place of another). */
  quote(quote: MessageQuote): void;
  focus(): void;
  /** Drops the queued-message edit in progress and restores the draft that was there before it. */
  cancelQueueEdit(): void;
}

const MAX_ATTACHMENTS = 12;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const LONG_PASTE_CHARS = 8000;
const LONG_PASTE_LINES = 200;
const VIDEO_NAME = /\.(mp4|m4v|mov|webm)$/i;
const EMPTY_ITEMS: readonly DraftAttachment[] = [];
const EMPTY_IDS: ReadonlySet<string> = new Set();

export interface ComposerProps {
  client?: GookoClient;
  composerRef?: RefObject<ComposerHandle | null>;
  /** Stable key for persisting unsent text and retaining staged attachments across view switches. */
  draftKey?: string;
  placeholder?: string;
  running?: boolean;
  /** Stop applies though no turn runs (a compaction, a message on its way): once nothing of this composer's is sending,
   * Stop takes the send button's place until there is something to send (Enter still sends). */
  stoppable?: boolean;
  disabled?: boolean;
  models: ModelChoices;
  model?: string;
  thinking?: string;
  onModel?: (model: string, thinking: string) => void;
  /** Optional upload handler; when provided, enables + file picker, paste screenshots, and attachment chips. */
  onUploadFile?: (file: File, onProgress: (p: number) => void) => Promise<FileObject>;
  /** Optional handler to open the out-of-band secret injection dialog from the + menu. */
  /** Resolves true when the text was accepted (the box clears), false to keep it. */
  onSend: (text: string, how: SendHow, files?: FileObject[], extra?: { readonly quote?: MessageQuote }) => Promise<boolean>;
  onStop?: () => void;
  /** Optional shelf tucked cleanly on top of the composer card (inside the wrap, below the top fade gradient). */
  above?: ReactNode;
  /** Optional quiet control rendered on the left side of the composer bar right beside `+` (e.g. project actions). */
  leading?: ReactNode;
  /** The last row, under the writing card. */
  foot?: ReactNode;
  /** A line under the box (an error, what will happen). */
  note?: ReactNode;
  /** Direction the model picker opens (default "top" for bottom chat composers, "bottom" for hero start pages). */
  pickerSide?: "top" | "bottom";
  /** Hero/start-page layout: drops outer padding & top fade gradient, and raises textarea min-height. */
  embedded?: boolean;
  autoFocus?: boolean;
  /** When opening a conversation that already has a restored draft, focus the box and place the caret at the end. */
  focusIfDraft?: boolean;
  /** Text to start with (an unsent first message). */
  initialText?: string;
  initialFiles?: readonly FileObject[];
  /** Active queued message being edited in place; preserves composer draft and saves without changing queue order. */
  editingQueueItem?: QueuedMessage | null;
  onSaveQueueEdit?: (itemId: string, text: string, files: FileObject[]) => Promise<"saved" | "already_sent" | "failed">;
  onCancelQueueEdit?: () => void;
  /** Triggered when pressing ArrowUp in an empty composer to quickly edit the latest queued message. */
  onEditLastQueued?: () => void;
}

export const Composer = memo(function Composer({
  client,
  composerRef,
  draftKey,
  placeholder,
  running,
  stoppable,
  disabled,
  models,
  model,
  thinking,
  onModel,
  onUploadFile,
  onSend,
  onStop,
  above,
  leading,
  foot,
  note,
  pickerSide = "top",
  embedded,
  autoFocus,
  focusIfDraft,
  initialText,
  initialFiles,
  editingQueueItem,
  onSaveQueueEdit,
  onCancelQueueEdit,
  onEditLastQueued,
}: ComposerProps) {
  const t = useT();
  const isEditingQueue = Boolean(editingQueueItem);
  const [text, setTextState] = useState(() => {
    const hasDraft = draftKey ? draftStore.hasDraft(draftKey) : false;
    return unsentTextFallback(hasDraft, initialText, initialFiles) ?? (draftKey ? draftStore.getText(draftKey) : "");
  });
  const textRef = useRef(text);
  textRef.current = text;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const showStop = running || (Boolean(stoppable) && !busy);
  const [previewLightbox, setPreviewLightbox] = useState<{ items: readonly LightboxImage[]; activeId: string } | null>(null);
  const [localItems, setLocalItems] = useState<DraftAttachment[]>([]);
  const [editItems, setEditItems] = useState<DraftAttachment[]>([]);
  const editItemsRef = useRef(editItems);
  editItemsRef.current = editItems;
  const subscribeDrafts = useCallback((listener: () => void) => (draftKey ? draftStore.subscribe(listener) : () => undefined), [draftKey]);
  const storedItems = useSyncExternalStore(subscribeDrafts, () => (draftKey ? draftStore.getAttachments(draftKey) : EMPTY_ITEMS));
  const { draftQuote, setQuote, setSendingQuote } = useDraftQuote(draftKey);
  // Attachments of a send in flight: off the composer at once, still kept until the host has them.
  const [sendingIds, setSendingIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  const allItems = isEditingQueue ? editItems : draftKey ? storedItems : localItems;
  const items = sendingIds.size === 0 ? allItems : allItems.filter((it) => !sendingIds.has(it.id));
  const input = useRef<ComposerEditorHandle>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { notice, say, clear: clearNotice } = useComposerNotice();
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const mountedRef = useRef(true);
  const lastLocalEditAtRef = useRef(0);
  const removedIdsRef = useRef(new Set<string>());

  const focusInput = useCallback((onlyIfInside?: HTMLElement | null, allowBody = false) => {
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (onlyIfInside && !(active && onlyIfInside.contains(active)) && !(allowBody && (!active || active === document.body))) {
        return;
      }
      input.current?.focus();
    });
  }, []);

  const updateText = useCallback(
    (next: string | ((prev: string) => string), persist = true) => {
      const value = typeof next === "function" ? next(textRef.current) : next;
      textRef.current = value;
      if (persist && !isEditingQueue) {
        lastLocalEditAtRef.current = Date.now();
        if (draftKey) draftStore.setText(draftKey, value);
      }
      setTextState(value);
    },
    [draftKey, isEditingQueue],
  );

  // When entering queued-message edit mode, stash the current composer draft text (attachments stay safely in draftStore)
  // and load the queued item's text & attachments. Restoring on exit ensures drafts are never silently lost.
  const prevEditingItemRef = useRef<QueuedMessage | null>(null);
  const savedDraftTextRef = useRef<string | null>(null);
  const restoreSavedDraft = useCallback(() => {
    const restored = savedDraftTextRef.current ?? (draftKey ? draftStore.getText(draftKey) : "");
    savedDraftTextRef.current = null;
    textRef.current = restored;
    setTextState(restored);
    setEditItems([]);
  }, [draftKey]);

  useEffect(() => {
    const prev = prevEditingItemRef.current;
    if (!editingQueueItem) {
      if (prev) {
        prevEditingItemRef.current = null;
        setEditItems([]);
        // If the item disappeared externally (Pi sent it) without edits, restore the pre-edit draft;
        // if the user already modified it, keep their edited text as a normal draft and let them know.
        const currentTrimmed = textRef.current.trim();
        if (currentTrimmed === prev.text.trim()) {
          restoreSavedDraft();
        } else if (currentTrimmed) {
          savedDraftTextRef.current = null;
          if (draftKey) draftStore.setText(draftKey, textRef.current);
          toast.info(t("queue.alreadySentKept"));
        } else {
          restoreSavedDraft();
        }
      }
      return;
    }
    if (prev?.id === editingQueueItem.id) return;
    if (!prev) {
      savedDraftTextRef.current = textRef.current;
    }
    prevEditingItemRef.current = editingQueueItem;
    textRef.current = editingQueueItem.text;
    setTextState(editingQueueItem.text);
    const seeded: DraftAttachment[] = (editingQueueItem.files ?? []).map((f, idx) => ({
      id: `qatt-${editingQueueItem.id}-${idx}-${f.id}`,
      name: f.name,
      size: f.size,
      isImage: isRenderableInlineImageMime(f.mediaType),
      ...(isVideoMime(f.mediaType) ? { isVideo: true } : {}),
      status: "ready",
      uploaded: f,
    }));
    setEditItems(seeded);
    requestAnimationFrame(() => input.current?.focus(true));
  }, [draftKey, editingQueueItem, restoreSavedDraft, t]);

  // Reflect cloud draft updates from other devices live when this box is not actively mid-keystroke.
  useEffect(() => {
    if (!draftKey || isEditingQueue) return;
    return draftStore.subscribeRemote(draftKey, (remoteText) => {
      if (input.current?.focused() && Date.now() - lastLocalEditAtRef.current < 1500) return;
      setTextState(remoteText);
    });
  }, [draftKey, isEditingQueue]);

  // Revoke object URLs on unmount only when attachments are component-local (draftStore owns them when draftKey is set).
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (!draftKey) {
        for (const item of itemsRef.current) {
          if (item.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(item.previewUrl);
        }
      }
    };
  }, [draftKey]);

  const uploadEntry = useCallback(
    (id: string, file: File, targetEditMode: boolean) => {
      if (!onUploadFile) return;
      // One staged item changes, wherever it is kept (queue edit, draft store, or this box).
      const patch = (change: Partial<DraftAttachment>) => {
        if (targetEditMode) {
          if (mountedRef.current) setEditItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...change } : it)));
        } else if (draftKey) draftStore.updateAttachment(draftKey, id, change);
        else if (mountedRef.current) setLocalItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...change } : it)));
      };
      // Progress shows on large files (a video), where an upload takes a while.
      let shown = 0;
      const onProgress = (progress: number) => {
        if (file.size < 4 * 1024 * 1024 || progress - shown < 0.05 || removedIdsRef.current.has(id)) return;
        shown = progress;
        patch({ progress });
      };
      void onUploadFile(file, onProgress)
        .then((uploaded) => {
          if (!removedIdsRef.current.has(id)) {
            patch({
              status: "ready",
              uploaded,
              isImage: isRenderableInlineImageMime(uploaded.mediaType),
              ...(isVideoMime(uploaded.mediaType) ? { isVideo: true } : {}),
              error: undefined,
              file: undefined,
            });
          }
        })
        .catch((err) => {
          if (removedIdsRef.current.has(id)) return;
          const msg = err instanceof Error ? err.message : String(err);
          patch({ status: "error", error: msg });
          if (mountedRef.current) say(msg);
        })
        .finally(() => {
          removedIdsRef.current.delete(id);
        });
    },
    [draftKey, onUploadFile, say],
  );

  // The ids of the files taken.
  const enqueueFiles = useCallback(
    (incoming: FileList | File[]): string[] => {
      const added: string[] = [];
      if (!onUploadFile) return added;
      const list = Array.from(incoming);
      if (!list.length) return added;
      const currentCount = isEditingQueue ? editItemsRef.current.length : draftKey ? draftStore.getAttachments(draftKey).length : itemsRef.current.length;
      const room = MAX_ATTACHMENTS - currentCount;
      if (room <= 0) {
        say(t("composer.tooManyFiles", { max: MAX_ATTACHMENTS }));
        return added;
      }
      if (list.length > room) {
        say(t("composer.tooManyFiles", { max: MAX_ATTACHMENTS }));
      }
      for (const file of list.slice(0, room)) {
        const isVideo = VIDEO_NAME.test(file.name);
        if (file.size > (isVideo ? MAX_VIDEO_BYTES : MAX_FILE_BYTES)) {
          say(t("composer.fileTooLarge", { name: file.name, max: isVideo ? "200 MB" : "50 MB" }));
          continue;
        }
        const id = `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        const isImage = isImageFile(file);
        const previewUrl = (isImage && !isHeicFile(file)) || isVideo ? URL.createObjectURL(file) : undefined;
        const entry: DraftAttachment = {
          id,
          name: file.name || "image.png",
          size: file.size,
          isImage,
          ...(isVideo ? { isVideo } : {}),
          previewUrl,
          file,
          status: "uploading",
        };
        if (isEditingQueue) setEditItems((prev) => [...prev, entry]);
        else if (draftKey) draftStore.appendAttachment(draftKey, entry, initialText && !initialFiles?.length ? textRef.current : undefined);
        else setLocalItems((prev) => [...prev, entry]);
        uploadEntry(id, file, isEditingQueue);
        added.push(id);
      }
      return added;
    },
    [draftKey, initialFiles, initialText, isEditingQueue, onUploadFile, t, uploadEntry, say],
  );

  const retryItem = useCallback(
    (item: DraftAttachment) => {
      if (!item.file || !onUploadFile) return;
      removedIdsRef.current.delete(item.id);
      if (isEditingQueue)
        setEditItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: "uploading", error: undefined, progress: undefined } : it)));
      else if (draftKey) draftStore.updateAttachment(draftKey, item.id, { status: "uploading", error: undefined, progress: undefined });
      else setLocalItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, status: "uploading", error: undefined, progress: undefined } : it)));
      uploadEntry(item.id, item.file, isEditingQueue);
    },
    [draftKey, isEditingQueue, onUploadFile, uploadEntry],
  );

  const removeItem = (id: string) => {
    removedIdsRef.current.add(id);
    if (isEditingQueue) {
      const target = editItemsRef.current.find((it) => it.id === id);
      if (target?.file && target.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(target.previewUrl);
      setEditItems((prev) => prev.filter((it) => it.id !== id));
      focusInput();
      return;
    }
    if (draftKey) {
      draftStore.removeAttachment(draftKey, id);
      focusInput();
      return;
    }
    const target = itemsRef.current.find((it) => it.id === id);
    if (target?.previewUrl?.startsWith("blob:")) URL.revokeObjectURL(target.previewUrl);
    setLocalItems((prev) => prev.filter((it) => it.id !== id));
    focusInput();
  };

  const removeQuote = () => {
    setQuote(undefined);
    focusInput();
  };

  // A long paste goes in as a text file (like Codex), so the box and the message stay readable; one click puts it back.
  const onPasteText = (text: string) => {
    if (!onUploadFile || (text.length < LONG_PASTE_CHARS && text.split("\n").length < LONG_PASTE_LINES)) return false;
    const taken = new Set(items.map((it) => it.name));
    let name = t("composer.pastedFile");
    for (let n = 2; taken.has(name); n++) name = t("composer.pastedFileN", { n });
    const [id] = enqueueFiles([new File([text], name, { type: "text/plain" })]);
    if (!id) return false;
    toast(t("composer.pastedAsFile"), {
      action: {
        label: t("composer.pasteInline"),
        onClick: () => {
          // Only where it was pasted (not after a switch to another conversation).
          if (!mountedRef.current || !itemsRef.current.some((it) => it.id === id)) return;
          removeItem(id);
          input.current?.insertText(text);
        },
      },
    });
    return true;
  };

  const cancelQueueEdit = useCallback(() => {
    textRef.current = "";
    setTextState("");
    setEditItems([]);
    onCancelQueueEdit?.();
    focusInput();
  }, [focusInput, onCancelQueueEdit]);

  useImperativeHandle(
    composerRef,
    () => ({
      insertPrefix(prefix: string) {
        updateText((prev) => {
          const rest = prev.replace(/^\/[a-z0-9-]*(?:\s+|$)/i, "");
          return rest ? `${prefix}${rest}` : prefix;
        });
        requestAnimationFrame(() => input.current?.focus(true));
      },
      appendText(snippet: string) {
        const clean = snippet.trim();
        if (!clean) return;
        updateText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${clean}` : clean));
        requestAnimationFrame(() => input.current?.focus(true));
      },
      addFiles: enqueueFiles,
      quote(quote: MessageQuote) {
        setQuote(quote);
        focusInput();
      },
      focus: () => focusInput(),
      cancelQueueEdit,
    }),
    [cancelQueueEdit, setQuote, enqueueFiles, focusInput, updateText],
  );

  const current = model ?? models.fallback;
  const currentModel = models.models.find((m) => m.id === current);
  const picker = toPicker(thinking, currentModel);
  useUnsentFirstMessage(draftKey, initialText, initialFiles, busy || isEditingQueue, updateText);
  // Focus on open when asked (new-session page / conversation switch) or restoring a draft (placing caret at the end).
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on mount
  useEffect(() => {
    if (!autoFocus && !(focusIfDraft && text.trim())) return;
    const raf = requestAnimationFrame(() => {
      if (modalIsOpen()) return;
      // Someone typing elsewhere keeps their place.
      const active = document.activeElement;
      if (active instanceof HTMLElement && !input.current?.focused() && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable)) return;
      input.current?.focus(true);
    });
    return () => cancelAnimationFrame(raf);
  }, []);
  const onEscAction = useEffectEvent(() => {
    if (isEditingQueue) {
      cancelQueueEdit();
      return;
    }
    onStop?.();
  });
  const escActive = isEditingQueue || (showStop && Boolean(onStop));
  // Esc cancels queued-item editing first; otherwise stops an active generation, but only from the conversation with
  // nothing else open that takes Esc (conversation/escapeStop.ts).
  useEffect(() => {
    if (!escActive) return;
    const onWindowKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const outcome = escapeOutcome(windowEscContext(rootRef.current));
      if (outcome === "pass") return;
      event.preventDefault();
      if (outcome === "clearSelection") window.getSelection()?.removeAllRanges();
      else onEscAction();
    };
    window.addEventListener("keydown", onWindowKey);
    return () => window.removeEventListener("keydown", onWindowKey);
  }, [escActive]);

  const uploadingCount = items.filter((it) => it.status === "uploading").length;
  const failedCount = items.filter((it) => it.status === "error").length;
  const readyItems = items.filter((it) => it.status === "ready" && it.uploaded);
  const readyFiles = readyItems.map((it) => it.uploaded!);
  const hasPayload = Boolean(textToSend(text)) || readyFiles.length > 0;
  const canSend = hasPayload && uploadingCount === 0 && failedCount === 0 && !busy && !disabled;
  const canSaveEdit = isEditingQueue && uploadingCount === 0 && failedCount === 0 && !busy && !disabled;

  const saveEdit = async () => {
    if (!editingQueueItem || !onSaveQueueEdit || busyRef.current || disabled) return;
    if (uploadingCount > 0 || failedCount > 0) {
      say(t("composer.uploadIncomplete"));
      return;
    }
    const editedRaw = textRef.current;
    const editedTrimmed = textToSend(editedRaw);
    const origTrimmed = editingQueueItem.text.trim();
    busyRef.current = true;
    setBusy(true);
    try {
      const outcome = await onSaveQueueEdit(editingQueueItem.id, editedTrimmed, readyFiles);
      if (!mountedRef.current) return;
      if (outcome === "saved") {
        prevEditingItemRef.current = null;
        restoreSavedDraft();
      } else if (outcome === "already_sent") {
        prevEditingItemRef.current = null;
        setEditItems([]);
        if (editedTrimmed && editedTrimmed !== origTrimmed) {
          savedDraftTextRef.current = null;
          if (draftKey) draftStore.setText(draftKey, editedRaw);
          textRef.current = editedRaw;
          setTextState(editedRaw);
          toast.info(t("queue.alreadySentKept"));
        } else {
          restoreSavedDraft();
          toast.info(t("queue.alreadySent"));
        }
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setBusy(false);
        input.current?.focus();
      }
    }
  };

  const submit = async (how: SendHow) => {
    if (isEditingQueue) {
      await saveEdit();
      return;
    }
    const raw = text;
    const message = textToSend(raw);
    if (busyRef.current || disabled) return;
    if (uploadingCount > 0 || failedCount > 0) {
      say(t("composer.uploadIncomplete"));
      return;
    }
    if (!canSend) return;
    busyRef.current = true;
    const submittedIds = new Set(readyItems.map((it) => it.id));
    const submittedPreviews = readyItems.map((it) => it.previewUrl).filter((u): u is string => Boolean(u?.startsWith("blob:")));
    setBusy(true);
    // The message leaves the composer at once, as it shows in the conversation; the draft store keeps it until the host
    // has it (so leaving meanwhile loses nothing), and a failure puts it back.
    textRef.current = "";
    setTextState("");
    setSendingIds(submittedIds);
    setSendingQuote(draftQuote);
    try {
      const sent = await onSend(message, how, readyFiles.length > 0 ? readyFiles : undefined, draftQuote && { quote: draftQuote });
      if (sent) {
        if (draftKey) {
          draftStore.clearSubmitted(draftKey, raw, submittedIds, draftQuote);
        }
        if (mountedRef.current && !draftKey) {
          for (const url of submittedPreviews) URL.revokeObjectURL(url);
          setLocalItems((prev) => prev.filter((it) => !submittedIds.has(it.id)));
        }
      } else {
        // Put back only into an empty composer (anything typed meanwhile stays), and into the draft store too, so it is
        // there even if the conversation was left meanwhile.
        if (draftKey && !draftStore.getText(draftKey)) draftStore.setText(draftKey, raw);
        if (mountedRef.current && !textRef.current) {
          textRef.current = raw;
          setTextState(raw);
        }
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setSendingIds(EMPTY_IDS);
        setSendingQuote(undefined);
        setBusy(false);
        input.current?.focus();
      }
    }
  };

  // ArrowUp in an empty composer pops the latest queued message into edit mode.
  const onArrowUp = () => {
    if (isEditingQueue || text || items.length > 0 || !onEditLastQueued) return false;
    onEditLastQueued();
    return true;
  };

  const onEnter = ({ steer }: { readonly steer: boolean }) => {
    if (isEditingQueue) {
      void saveEdit();
      return;
    }
    // Default while AI is running: queue (follow_up); Cmd/Ctrl+Enter: urgent steer (插话). Option+Enter still works.
    void submit(running ? (steer ? "steer" : "follow_up") : "prompt");
  };

  // While a turn runs the placeholder names both ways to send, with the shortcut drawn as a key chip.
  const runningHint = running && !isEditingQueue && placeholder === undefined ? t("composer.placeholderRunning", { keys: "\0" }).split("\0") : null;

  const openAttachmentLightbox = (clickedId: string) => {
    const gallery: LightboxImage[] = items.flatMap((it) => {
      if (!it.isImage || it.status !== "ready") return [];
      const fullUrl = it.uploaded ? fileResolver.fileUrl(it.uploaded.id) : undefined;
      const thumbUrl = it.uploaded ? fileResolver.thumbUrl(it.uploaded.id) : undefined;
      const url = fullUrl ?? it.previewUrl;
      if (!url) return [];
      return [
        {
          id: it.id,
          url,
          ...(thumbUrl && fullUrl ? { thumbUrl } : {}),
          name: it.name,
          alt: it.name,
          hostPath: it.uploaded?.sourcePath,
          oversized: isOversizedImage(it.uploaded?.width, it.uploaded?.height),
        },
      ];
    });
    if (gallery.length === 0) return;
    const activeId = gallery.some((g) => g.id === clickedId) ? clickedId : gallery[0]!.id;
    setPreviewLightbox({ items: gallery, activeId });
  };

  return (
    <div ref={rootRef} {...stylex.props(composerStyles.wrap, embedded ? composerStyles.wrapEmbedded : composerStyles.wrapFade)}>
      <div {...stylex.props(composerStyles.composer)}>
        {(above || foot) && (
          <div {...stylex.props(composerStyles.shelf)}>
            {foot && <div {...stylex.props(composerStyles.foot)}>{foot}</div>}
            {above}
          </div>
        )}
        <div {...stylex.props(composerStyles.write)} onPointerDown={(e) => e.target === e.currentTarget && input.current?.focus()}>
          {notice && <ComposerNotice text={notice} onDismiss={clearNotice} />}
          <ComposerQuote quote={editingQueueItem ? editingQueueItem.quote : draftQuote} onRemove={editingQueueItem ? undefined : removeQuote} />
          <ComposerAttachments items={items} busy={busy} client={client} onPreview={openAttachmentLightbox} onRetry={retryItem} onRemove={removeItem} />

          <div {...stylex.props(composerStyles.inputWrap)}>
            {runningHint && !text && (
              <div {...stylex.props(composerStyles.hint)} aria-hidden="true">
                {runningHint[0]}
                <Kbd keys={["mod", "enter"]} xstyle={composerStyles.hintKbd} />
                {runningHint[1]}
              </div>
            )}
            {!runningHint && !text && (
              <div {...stylex.props(composerStyles.hint)} aria-hidden="true">
                {placeholder ?? t("composer.placeholder")}
              </div>
            )}
            <ComposerEditor
              ref={input}
              className={stylex.props(composerStyles.input, embedded && composerStyles.inputEmbedded).className}
              value={text}
              ariaLabel={runningHint ? `${runningHint[0]}⌘↵${runningHint[1] ?? ""}` : (placeholder ?? t("composer.placeholder"))}
              disabled={disabled}
              onChange={(value) => updateText(value)}
              onEnter={onEnter}
              onArrowUp={onArrowUp}
              onPasteFiles={onUploadFile ? enqueueFiles : undefined}
              onPasteText={onPasteText}
            />
          </div>
          <div {...stylex.props(composerStyles.tools)}>
            {onUploadFile && (
              <ComposerAttachTrigger
                disabled={disabled}
                onFiles={(files) => {
                  enqueueFiles(files);
                  focusInput();
                }}
              />
            )}
            {models.models.length > 0 && onModel && current && (
              <div {...stylex.props(composerStyles.meta)}>
                <ModelPicker
                  models={models.models}
                  value={current}
                  returnFocus={() => focusInput()}
                  onChange={(id) => {
                    onModel(
                      id,
                      clampThinking(
                        thinking,
                        models.models.find((m) => m.id === id),
                      ),
                    );
                  }}
                  thinking={picker.thinking}
                  onThinkingChange={(on) => {
                    onModel(current, toLevel(on, picker.effort, currentModel));
                  }}
                  effort={picker.effort}
                  onEffortChange={(effort) => {
                    onModel(current, toLevel(true, effort, currentModel));
                  }}
                  side={pickerSide}
                />
              </div>
            )}
            {leading}
            <span {...stylex.props(composerStyles.spacer)} aria-hidden="true" />
            {isEditingQueue ? (
              <>
                <button type="button" {...stylex.props(composerStyles.editBtn, composerStyles.editCancel)} onClick={cancelQueueEdit}>
                  {t("composer.cancelEdit")}
                </button>
                <Tooltip content={hasPayload ? t("composer.saveEdit") : t("composer.deleteEmptyEdit")} shortcut="↵" side="top" disabled={!canSaveEdit}>
                  <button
                    type="button"
                    {...stylex.props(composerStyles.editBtn, composerStyles.editSave, !canSaveEdit && composerStyles.editSaveDisabled)}
                    disabled={!canSaveEdit}
                    onClick={() => void saveEdit()}
                  >
                    {hasPayload ? t("composer.updateShort") : t("composer.deleteShort")}
                  </button>
                </Tooltip>
              </>
            ) : (
              <>
                {showStop && onStop && (
                  <Tooltip content={t("composer.stop")} shortcut="Esc" side="top">
                    <button
                      type="button"
                      {...stylex.props(composerStyles.send, canSend ? composerStyles.sendSecondary : composerStyles.sendReady)}
                      onClick={onStop}
                      aria-label={t("composer.stop")}
                    >
                      <Icon icon={IconStopFill} size={14} />
                    </button>
                  </Tooltip>
                )}
                {(canSend || (!running && !(showStop && onStop))) && (
                  <Tooltip content={running ? t("composer.queue") : t("composer.send")} shortcut="↵" side="top" disabled={!canSend}>
                    <button
                      type="button"
                      {...stylex.props(
                        composerStyles.send,
                        running && canSend && composerStyles.sendPill,
                        canSend ? composerStyles.sendReady : composerStyles.sendDisabled,
                      )}
                      disabled={!canSend}
                      aria-busy={busy || undefined}
                      onClick={() => void submit(running ? "follow_up" : "prompt")}
                      aria-label={busy ? t("composer.sending") : running ? t("composer.queue") : t("composer.send")}
                    >
                      {busy ? (
                        <>
                          <span {...stylex.props(composerStyles.sendBusyArrow)}>
                            <Icon icon={IconArrowUp} size={16} />
                          </span>
                          <span {...stylex.props(composerStyles.sendBusySpinner)}>
                            <Spinner size={14} />
                          </span>
                        </>
                      ) : (
                        <Icon icon={IconArrowUp} size={running && canSend ? 14 : 16} />
                      )}
                      {running && canSend && <span>{t("composer.queue")}</span>}
                    </button>
                  </Tooltip>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      {note && <div {...stylex.props(composerStyles.note)}>{note}</div>}
      {previewLightbox && client && (
        <ImageLightbox
          open
          onOpenChange={(open) => !open && setPreviewLightbox(null)}
          client={client}
          items={previewLightbox.items}
          activeId={previewLightbox.activeId}
          onActiveIdChange={(nextId) => setPreviewLightbox((prev) => (prev ? { ...prev, activeId: nextId } : null))}
        />
      )}
    </div>
  );
});
