// Streaming chat column: owns useConversationView(client, id), drag/drop, SetupProgressCard, Conversation,
// DecisionCard, and Composer — isolating 60fps streaming updates from ConversationHeader and SessionDetails.

import * as stylex from "@stylexjs/stylex";
import { type DragEvent, type ReactNode, type RefObject, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { mediaStyles } from "@/components/media.styles";
import { toast } from "@/components/ui/Toaster";
import { IconArrowUpWall } from "@/icons/central";
import { sharedStyles } from "@/theme/shared.styles";
import type { AnswerItem } from "../../../../../src/protocol.ts";
import { isLongTermId } from "../../../../../src/shared/conversation-ids.ts";
import {
  type AvatarSpec,
  type ConversationInfo,
  type FileObject,
  type GookoClient,
  type HandoffMessage,
  type McpSignInNotice,
  type QueuedMessage,
  type SetupProgress,
  useClient,
  useConversationView,
} from "../../client.ts";
import { dockDecisionOf, dockMcpSignInsOf, dockRoutineSecretsOf, dockSecretOf } from "../../clientLive.ts";
import { DecisionCard } from "../../components/DecisionCard.tsx";
import { NoModelNotice, noModelAvailable } from "../../components/NoModelNotice.tsx";
import { SetupProgressCard } from "../../components/SetupProgressCard.tsx";
import { draftStore } from "../../drafts.ts";
import { isRenderableInlineImageMime, isVideoMime } from "../../files/resolver.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import type { ModelChoices } from "../../models.ts";
import { isRunConversation } from "../../navigation.ts";
import { Composer, type ComposerHandle, type SendHow } from "../Composer.tsx";
import { Conversation, type ConversationHandle } from "../Conversation.tsx";
import { McpSignInDock } from "../mcp/McpSignInDock.tsx";
import { RoutineSecretWarning } from "../routines/RoutineSecretWarning.tsx";
import type { SettingsSection } from "../Sidebar.tsx";
import { conversationStyles } from "./conversation.styles.ts";
import { QueueDock } from "./QueueDock.tsx";
import { SecretRequestCard } from "./SecretRequestCard.tsx";
import { lastSeq, type SendingMessage, stillSending, withHandoff } from "./sendingEcho.ts";
import { useDecisionDock } from "./useDecisionDock.ts";

const EMPTY_QUEUE: readonly QueuedMessage[] = [];
const EMPTY_HANDOFF: readonly HandoffMessage[] = [];
const NO_IDS: ReadonlySet<string> = new Set();
const NO_SIGN_INS: readonly McpSignInNotice[] = [];

/** A message the host holds, as the queue shows one (it is not in the agent's queue yet: nothing to edit). */
const waitingItem = (item: HandoffMessage): QueuedMessage => ({
  id: item.id,
  mode: item.mode === "steer" ? "steer" : "follow_up",
  text: item.text,
  ...(item.files?.length ? { files: item.files } : {}),
  ...(item.sender ? { sender: item.sender } : {}),
  ...(item.intent ? { intent: item.intent } : {}),
  ...(item.details ? { details: item.details } : {}),
  ...(item.answers?.length ? { answers: item.answers } : {}),
  createdAt: item.createdAt,
});

/** Sends whose answer was lost, per conversation: resending the same text reuses the key, so it never runs twice. */
const lostSends = new Map<string, { text: string; key: string }>();
const sendsInFlight = new Map<string, { text: string; result: Promise<boolean> }>();

/** Clears retained retry keys (called on unpair). */
export function clearLostSends(): void {
  lostSends.clear();
}

export interface ChatColumnHandle {
  send(message: string, how: SendHow, files?: FileObject[]): Promise<boolean>;
  focus(): void;
}

export interface ConversationChatColumnProps {
  chatHandleRef?: RefObject<ChatColumnHandle | null>;
  client: GookoClient;
  id: string;
  info?: ConversationInfo;
  assistantAvatar?: AvatarSpec;
  archived?: boolean;
  jumpSeq?: number;
  jumpNonce?: number;
  searchBar?: ReactNode;
  models: ModelChoices;
  setupProgress?: SetupProgress;
  onRefreshSessionQuiet: () => void;
  onOpenArchive: () => void;
  onOpenSettings?: (section: SettingsSection) => void;
  onSelectConversation?: (id: string) => void;
}

export function ConversationChatColumn({
  chatHandleRef,
  client,
  id,
  info,
  assistantAvatar,
  archived,
  jumpSeq,
  jumpNonce,
  searchBar,
  models,
  setupProgress,
  onRefreshSessionQuiet,
  onOpenArchive,
  onOpenSettings,
  onSelectConversation,
}: ConversationChatColumnProps) {
  const t = useT();
  // Subscribing here isolates 60fps streaming token deltas from ConversationHeader, ResizablePanelGroup, and SessionDetails.
  const view = useConversationView(client, id);
  const isTask = useClient(client, () => client.tasks.some((task) => task.sessionId === id && task.attention !== "done"));
  const [notice, setNotice] = useState("");
  const [dragDepth, setDragDepth] = useState(0);
  const [setupBusy, setSetupBusy] = useState<"retry" | "skip" | "cancel" | null>(null);
  const [editingQueueItem, setEditingQueueItem] = useState<QueuedMessage | null>(null);
  const [busyQueueId, setBusyQueueId] = useState<string | null>(null);
  // Optimistic queue state: ids steered locally before the server confirms, and a local order while a reorder is in flight.
  const [steeringIds, setSteeringIds] = useState<readonly string[]>([]);
  const [localOrder, setLocalOrder] = useState<readonly string[] | null>(null);
  const [sendingAll, setSendingAll] = useState<readonly SendingMessage[]>([]);
  const composerRef = useRef<ComposerHandle>(null);
  const conversationRef = useRef<ConversationHandle>(null);
  const activeIdRef = useRef(id);
  useLayoutEffect(() => {
    activeIdRef.current = id;
  }, [id]);

  // Clear drag indicator if drag ends outside the window or Esc is pressed.
  const dragActive = dragDepth > 0;
  useEffect(() => {
    if (!dragActive) return;
    const clear = () => setDragDepth(0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDragDepth(0);
    };
    window.addEventListener("blur", clear);
    window.addEventListener("dragend", clear);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("blur", clear);
      window.removeEventListener("dragend", clear);
      window.removeEventListener("keydown", onKey);
    };
  }, [dragActive]);

  const uploadFile = useCallback((file: File, onProgress: (p: number) => void) => client.uploadFile(id, file, onProgress), [client, id]);
  const isArchived = Boolean(archived || info?.setup === "archived" || view.archivedInfo?.setup === "archived");
  const canAttach = !isArchived && info?.setup !== "preparing" && info?.setup !== "failed";
  const running = !isArchived && (view.state.streaming || Boolean(info?.running));
  const dock = view.draft.dock;
  const queuedItems = dock?.queue ?? EMPTY_QUEUE;
  // Taken by the host, not by the agent yet (`HandoffMessage`): each shows where it will be, waiting.
  const handoff = dock?.handoff ?? EMPTY_HANDOFF;
  const pendingDecision = useMemo(() => dockDecisionOf(dock), [dock]);
  const pendingSecretRequest = useMemo(() => dockSecretOf(dock), [dock]);
  const routineSecretNotices = useMemo(() => dockRoutineSecretsOf(dock), [dock]);
  const mcpSignIns = useMemo(() => dockMcpSignInsOf(dock), [dock]);
  // Stop also ends a compaction and drops what waits on the way. A long-term conversation's compaction (after its run)
  // shows only while something waits on it, and so does Stop.
  const longTerm = info?.kind ? info.kind === "main" || info.kind === "assistant" : isLongTermId(id);
  const stoppable = !isArchived && (handoff.length > 0 || (Boolean(view.state.compacting) && !longTerm));
  const handoffSteers = useMemo(() => handoff.filter((item) => item.mode === "steer").map(waitingItem), [handoff]);
  const handoffFollowUps = useMemo(() => handoff.filter((item) => item.mode === "follow_up").map(waitingItem), [handoff]);
  // On their way to the agent rather than in its queue: what is held here, and follow-ups being sent now.
  const waitingIds = useMemo(
    () => (handoff.length + steeringIds.length === 0 ? NO_IDS : new Set([...handoff.map((item) => item.id), ...steeringIds])),
    [handoff, steeringIds],
  );

  useEffect(() => {
    if (!editingQueueItem) return;
    if (!queuedItems.some((item) => item.id === editingQueueItem.id)) {
      setEditingQueueItem(null);
      toast.info(t("queue.alreadySent"));
    }
  }, [editingQueueItem, queuedItems, t]);

  const pendingSteers = useMemo(
    () => (isArchived ? [] : [...queuedItems.filter((item) => item.mode === "steer" || steeringIds.includes(item.id)), ...handoffSteers]),
    [isArchived, queuedItems, steeringIds, handoffSteers],
  );
  const followUps = useMemo(() => {
    const rest = queuedItems.filter((item) => item.mode === "follow_up" && !steeringIds.includes(item.id));
    if (!localOrder) return rest;
    // Pin non-person rows in place while optimistically reordering only the person's own slots (mirrors server personOnly reorder).
    const own = rest.filter((item) => !item.sender);
    const rank = (item: QueuedMessage) => {
      const idx = localOrder.indexOf(item.id);
      return idx === -1 ? localOrder.length : idx;
    };
    const orderedOwn = [...own].sort((x, y) => rank(x) - rank(y));
    let cursor = 0;
    return rest.map((item) => (item.sender ? item : orderedOwn[cursor++]!));
  }, [localOrder, queuedItems, steeringIds]);

  const handleQueueSteerNow = useCallback(
    (item: QueuedMessage) => {
      setSteeringIds((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
      if (editingQueueItem?.id === item.id) setEditingQueueItem(null);
      conversationRef.current?.scrollToBottom();
      void client
        .updateQueue(id, { action: "steer_now", itemId: item.id })
        .then((res) => {
          if (res.alreadySent) toast.info(t("queue.alreadySent"));
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          // The server's queue now carries the item as a steer (or it failed and returns to the queue).
          if (activeIdRef.current === id) setSteeringIds((prev) => prev.filter((other) => other !== item.id));
        });
    },
    [client, editingQueueItem?.id, id, t],
  );

  const reorderSeq = useRef(0);
  const handleQueueReorder = useCallback(
    (itemIds: string[]) => {
      const seq = ++reorderSeq.current;
      setLocalOrder(itemIds);
      void client
        .updateQueue(id, { action: "reorder", itemIds })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (reorderSeq.current === seq) setLocalOrder(null);
        });
    },
    [client, id],
  );

  const handleQueueDelete = useCallback(
    (item: QueuedMessage) => {
      if (busyQueueId) return;
      setBusyQueueId(item.id);
      if (editingQueueItem?.id === item.id) setEditingQueueItem(null);
      void client
        .updateQueue(id, { action: "delete", itemId: item.id })
        .then((res) => {
          if (res.alreadySent) toast.info(t("queue.alreadySent"));
        })
        .catch((err) => {
          toast.error(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          setBusyQueueId(null);
        });
    },
    [busyQueueId, client, editingQueueItem?.id, id, t],
  );

  const restoreItemsToDraft = useCallback(
    (items: readonly { readonly id: string; readonly text: string; readonly files?: readonly FileObject[] }[], prefix: string) => {
      for (const item of items) {
        for (const [idx, file] of (item.files ?? []).entries()) {
          draftStore.appendAttachment(id, {
            id: `${prefix}-${item.id}-${idx}`,
            name: file.name,
            size: file.size,
            isImage: isRenderableInlineImageMime(file.mediaType),
            ...(isVideoMime(file.mediaType) ? { isVideo: true } : {}),
            status: "ready",
            uploaded: file,
          });
        }
      }
      const words = items
        .map((item) => item.text.trim())
        .filter(Boolean)
        .join("\n\n");
      if (activeIdRef.current === id && composerRef.current) composerRef.current.appendText(words);
      else if (words) {
        const before = draftStore.getText(id).trimEnd();
        draftStore.setText(id, before ? `${before}\n\n${words}` : words);
      }
    },
    [id],
  );

  const handleQueueClearAll = useCallback(() => {
    if (busyQueueId) return;
    setBusyQueueId("__all__");
    setEditingQueueItem(null);
    void client
      // Steers already show in the conversation as sending; clearing the shelf must not drop them.
      .updateQueue(id, { action: "clear_all", keepSteer: true })
      .then((res) => {
        // What the server took out (not what this window showed): an item Pi took meanwhile is not sent twice.
        // Only the person's own messages (no sender tag) may be restored as user follow-ups.
        const cleared = (res.removed ?? []).filter((item) => item.mode === "follow_up" && !item.sender);
        if (cleared.length === 0) return;
        // No confirmation before clearing: the toast puts the messages back in their old order instead.
        const restore = async () => {
          const liveView = client.view(id);
          const liveInfo = client.conversations.find((c) => c.id === id);
          const stillRunning = liveView.state.streaming || Boolean(liveInfo?.running);
          // If the turn already settled (or is waiting on a decision card), restore to composer draft instead of starting an unintended turn.
          if (!stillRunning || dockDecisionOf(liveView.draft.dock)) {
            restoreItemsToDraft(cleared, "undo");
            return;
          }
          for (const item of cleared) {
            const fileIds = item.files?.map((f) => ({ id: f.id, name: f.name }));
            const result = await client.command(id, {
              type: "follow_up",
              message: item.text,
              ...(fileIds?.length ? { fileIds } : {}),
            });
            if (result.status !== "accepted" && result.status !== "duplicate") {
              toast.error(result.error ? t("composer.notSentWhy", { error: result.error }) : t("composer.notSent"));
              return;
            }
          }
        };
        toast(t("queue.cleared", { count: cleared.length }), {
          action: { label: t("queue.undo"), onClick: () => void restore() },
        });
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        setBusyQueueId(null);
      });
  }, [busyQueueId, client, id, restoreItemsToDraft, t]);

  const handleEditLastQueued = useCallback(() => {
    const last = [...followUps].reverse().find((item) => !item.sender);
    if (last && !busyQueueId) setEditingQueueItem(last);
  }, [busyQueueId, followUps]);

  const handleCancelQueueEdit = useCallback(() => setEditingQueueItem(null), []);
  const handleOpenModels = useMemo(() => (onOpenSettings ? () => onOpenSettings("models") : undefined), [onOpenSettings]);
  const hasModels = !noModelAvailable(models);

  const queueShelf = useMemo(
    () =>
      followUps.length + handoffFollowUps.length > 0 ? (
        <QueueDock
          queue={followUps}
          waiting={handoffFollowUps}
          waitingLabel={view.state.compacting ? t("queue.afterCompaction") : t("queue.sending")}
          editingId={editingQueueItem?.id}
          busyItemId={busyQueueId}
          onSteerNow={handleQueueSteerNow}
          onEdit={setEditingQueueItem}
          onDelete={handleQueueDelete}
          onReorder={handleQueueReorder}
          onClearAll={handleQueueClearAll}
        />
      ) : null,
    [
      followUps,
      handoffFollowUps,
      view.state.compacting,
      t,
      editingQueueItem?.id,
      busyQueueId,
      handleQueueSteerNow,
      handleQueueDelete,
      handleQueueReorder,
      handleQueueClearAll,
    ],
  );

  const composerAbove = useMemo(
    () =>
      !hasModels ? (
        <>
          <NoModelNotice client={client} onOpenModels={handleOpenModels} />
          {queueShelf}
        </>
      ) : (
        queueShelf
      ),
    [hasModels, client, handleOpenModels, queueShelf],
  );

  const hasUnsent = Boolean(info?.unsentMessage || info?.unsentFiles?.length);
  const composerNote = useMemo(
    () => (notice ? <span {...stylex.props(sharedStyles.noteError)}>{notice}</span> : hasUnsent ? t("composer.unsent") : undefined),
    [notice, hasUnsent, t],
  );

  const handleSaveQueueEdit = useCallback(
    async (itemId: string, nextText: string, nextFiles: FileObject[]): Promise<"saved" | "already_sent" | "failed"> => {
      setBusyQueueId(itemId);
      try {
        const fileIds = nextFiles.map((f) => ({ id: f.id, name: f.name }));
        const res = await client.updateQueue(id, { action: "edit", itemId, text: nextText, fileIds });
        setEditingQueueItem(null);
        return res.alreadySent ? "already_sent" : "saved";
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return "failed";
      } finally {
        setBusyQueueId(null);
      }
    },
    [client, id],
  );

  // Archived sessions are not WS-subscribed: load their latest window once if no jumpSeq was provided.
  useEffect(() => {
    if (!isArchived || jumpSeq || view.loaded) return;
    void client.loadHistoryAround(id, 0, 60, 0).catch(() => undefined);
  }, [client, id, isArchived, jumpSeq, view.loaded]);

  // The ones still on their way in this conversation; the rest are forgotten once a render has seen them land.
  const sending = useMemo(
    () =>
      stillSending(
        sendingAll.filter((item) => item.conversation === id),
        view.entries,
        queuedItems,
      ),
    [sendingAll, id, view.entries, queuedItems],
  );
  const sendingCount = sendingAll.filter((item) => item.conversation === id).length;
  useEffect(() => {
    if (sendingCount === sending.length) return;
    const keep = new Set(sending.map((item) => item.key));
    setSendingAll((prev) => prev.filter((item) => item.conversation !== id || keep.has(item.key)));
  }, [id, sending, sendingCount]);
  // One the host listed and then let go (queued, stopped, refused, stored) is not drawn from here any longer.
  const listedBefore = useRef<{ readonly id: string; readonly keys: readonly string[] }>({ id, keys: [] });
  useEffect(() => {
    const before = listedBefore.current;
    const keys = handoff.map((item) => item.key);
    listedBefore.current = { id, keys };
    const gone = before.id === id ? before.keys.filter((key) => !keys.includes(key)) : [];
    if (gone.length > 0) setSendingAll((prev) => prev.filter((item) => item.conversation !== id || !gone.includes(item.key)));
  }, [id, handoff]);
  // At the tail: these, and what the host holds that starts a turn (sent from any device), each until it is stored.
  const outgoing = useMemo(
    () => stillSending(withHandoff(sending, handoff, id, queuedItems), view.entries, queuedItems),
    [sending, handoff, id, queuedItems, view.entries],
  );

  const sendStateRef = useRef({
    running,
    outgoingLen: outgoing.length,
    handoffLen: handoff.length,
    anchorHasNewer: view.anchorHasNewer,
    entries: view.entries,
    queuedItems,
  });
  useLayoutEffect(() => {
    sendStateRef.current = {
      running,
      outgoingLen: outgoing.length,
      handoffLen: handoff.length,
      anchorHasNewer: view.anchorHasNewer,
      entries: view.entries,
      queuedItems,
    };
  }, [running, outgoing.length, handoff.length, view.anchorHasNewer, view.entries, queuedItems]);

  const sendOnce = useCallback(
    async (message: string, sig: string, how: SendHow, files?: FileObject[], next?: string) => {
      const targetId = id;
      const pending = lostSends.get(targetId);
      const retry = pending?.text === sig ? pending.key : undefined;
      const snap = sendStateRef.current;
      // Drawn at once when it starts a turn here: not mid-turn or behind one still on its way (it queues: the host
      // shows it in the queue), not a "/" command (it may never become a message), not a retry (the first attempt may
      // already be there). While the conversation compacts it waits, drawn as waiting.
      const echo: SendingMessage | undefined =
        how === "prompt" && !retry && !snap.running && snap.outgoingLen === 0 && snap.handoffLen === 0 && !snap.anchorHasNewer && !message.startsWith("/")
          ? {
              key: crypto.randomUUID(),
              conversation: targetId,
              text: message,
              files,
              afterSeq: lastSeq(snap.entries),
              queuedIds: snap.queuedItems.map((item) => item.id),
            }
          : undefined;
      if (echo) setSendingAll((prev) => [...prev, echo]);
      const dropEcho = () => echo && setSendingAll((prev) => prev.filter((item) => item.key !== echo.key));
      // Head down at once, not after the round trip: the glide meets the message as it lands.
      conversationRef.current?.scrollToBottom();
      const fileIds = files?.map((f) => ({ id: f.id, name: f.name }));
      // The echo's key is the command's: the host lists it under that key, and this window draws it once.
      const command = { type: how, message, ...(fileIds?.length ? { fileIds } : {}), ...(next && how === "prompt" ? { next } : {}) };
      const result = await client.command(targetId, command, retry ?? echo?.key);
      if (result.status === "accepted" || result.status === "duplicate") {
        lostSends.delete(targetId);
        if (activeIdRef.current === targetId) {
          setNotice("");
        }
        // Accepted without becoming a message (an extension handled it): don't leave it drawn.
        if (echo) window.setTimeout(dropEcho, 8000);
        return true;
      }
      dropEcho();
      if (result.status === "unknown" || (retry && result.status === "failed" && result.unsent)) {
        lostSends.set(targetId, { text: sig, key: retry ?? result.key });
        if (activeIdRef.current === targetId) setNotice(t("composer.unknown"));
      } else {
        lostSends.delete(targetId);
        if (activeIdRef.current === targetId) {
          setNotice(result.error ? t("composer.notSentWhy", { error: result.error }) : t("composer.notSent"));
        }
      }
      return false;
    },
    [client, id, t],
  );
  const send = useCallback(
    (message: string, how: SendHow, files?: FileObject[], next?: string) => {
      const sig = files?.length ? `${message}\0${files.map((a) => `${a.id}:${a.name}`).join("|")}` : message;
      // A send can wait out a restart; the same text sent again meanwhile (its draft is back after leaving) is that send.
      const waiting = sendsInFlight.get(id);
      if (waiting?.text === sig) return waiting.result;
      const result = sendOnce(message, sig, how, files, next).finally(() => sendsInFlight.get(id)?.result === result && sendsInFlight.delete(id));
      sendsInFlight.set(id, { text: sig, result });
      return result;
    },
    [id, sendOnce],
  );
  const onQuickReply = useCallback((label: string, callId: string) => send(label, "prompt", undefined, callId), [send]);
  useImperativeHandle(
    chatHandleRef,
    () => ({
      send,
      focus: () => composerRef.current?.focus(),
    }),
    [send],
  );

  const onModel = useCallback(
    (model: string, thinking?: string) => {
      void client
        .request("set_model", { conversation: id, model, thinking })
        .catch((reason) => client.showError(reason instanceof Error ? reason.message : String(reason)));
    },
    [client, id],
  );

  const onStop = useCallback(() => {
    // A queued message being edited goes with the run, and comes back below as it was queued.
    if (editingQueueItem) composerRef.current?.cancelQueueEdit();
    void client.command(id, { type: "abort" }).then((result) => {
      if (result.status === "failed" || result.status === "unknown") {
        client.showError(result.error);
        return;
      }
      // What was still waiting went with the run: back into this conversation's input, words and attachments, also when
      // another conversation is open by now.
      const dropped = ("dropped" in result && result.dropped) || [];
      if (dropped.length === 0) return;
      restoreItemsToDraft(dropped, "stopped");
    });
  }, [client, editingQueueItem, id, restoreItemsToDraft]);

  const handleSetupAction = async (action: "retry" | "skip" | "cancel") => {
    if (setupBusy) return;
    setSetupBusy(action);
    try {
      await client.request("session_setup_action", { conversation: id, action });
      if (activeIdRef.current === id) onRefreshSessionQuiet();
    } catch (reason) {
      if (activeIdRef.current === id) toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSetupBusy(null);
    }
  };

  const sendAnswer = useCallback(
    async (request: string, answers: readonly AnswerItem[]): Promise<boolean> => {
      const targetId = id;
      const snap = sendStateRef.current;
      const echo: SendingMessage | undefined =
        !snap.running && snap.outgoingLen === 0 && snap.handoffLen === 0 && !snap.anchorHasNewer
          ? {
              key: crypto.randomUUID(),
              conversation: targetId,
              text: "",
              intent: "answer",
              answers,
              afterSeq: lastSeq(snap.entries),
              queuedIds: snap.queuedItems.map((item) => item.id),
            }
          : undefined;
      if (echo) setSendingAll((prev) => [...prev, echo]);
      const dropEcho = () => echo && setSendingAll((prev) => prev.filter((item) => item.key !== echo.key));
      conversationRef.current?.scrollToBottom();
      const result = await client.command(targetId, { type: "answer", request, answers }, echo?.key);
      if (result.status === "accepted" || result.status === "duplicate") {
        if (activeIdRef.current === targetId) setNotice("");
        if (echo) window.setTimeout(dropEcho, 8000);
        return true;
      }
      dropEcho();
      if (activeIdRef.current === targetId) {
        setNotice(result.error ? t("composer.notSentWhy", { error: result.error }) : t("composer.notSent"));
      }
      return false;
    },
    [client, id, t],
  );

  const { pendingBatch, dockedDecisions, activeBatchAnswers, revealTick, decisionResetTick, onRevealDecision, onDecide } = useDecisionDock({
    id,
    pendingDecision,
    running,
    canAttach,
    sendAnswer,
    confirmUpdate: async (request) => {
      try {
        await client.request("server_update", { op: "start", request });
      } catch (error) {
        toast.error(t("serverUpdate.notStarted", { error: error instanceof Error ? error.message : String(error) }));
        throw error;
      }
    },
  });

  const hasFiles = (e: DragEvent) => canAttach && Array.from(e.dataTransfer?.types ?? []).includes("Files");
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
    if (e.dataTransfer.files?.length) {
      composerRef.current?.addFiles(e.dataTransfer.files);
    }
  };

  const isSetupStage = (info?.setup === "preparing" || info?.setup === "failed") && view.entries.length === 0;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: file drop target wrapping the chat column
    <div
      {...stylex.props(conversationStyles.pageCol)}
      data-chat-column=""
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {searchBar}
      {isSetupStage ? (
        <div {...stylex.props(conversationStyles.setupStage)}>
          <SetupProgressCard
            key={id}
            setup={info.setup === "failed" ? "failed" : "preparing"}
            error={info.error}
            unsentMessage={info.unsentMessage}
            progress={setupProgress}
            busyAction={setupBusy}
            onAction={(action) => void handleSetupAction(action)}
            onArchive={info.setup === "failed" ? onOpenArchive : undefined}
            isTask={isTask}
          />
        </div>
      ) : (
        <>
          <Conversation
            conversationRef={conversationRef}
            id={id}
            kind={info?.kind ?? view.archivedInfo?.kind}
            assistantAvatar={assistantAvatar}
            view={view}
            client={client}
            empty={t("chat.empty")}
            pendingAskCallId={dockedDecisions.length > 0 ? pendingBatch?.callId : undefined}
            pendingSteers={pendingSteers}
            waitingIds={waitingIds}
            sending={outgoing}
            runStartedAt={info?.running ? info.runStartedAt : undefined}
            jumpSeq={jumpSeq}
            jumpNonce={jumpNonce}
            onQuickReply={onQuickReply}
            onRevealDecision={onRevealDecision}
            onOpenSettings={onOpenSettings}
            onSelectConversation={onSelectConversation}
            onRestoreInterrupted={
              !archived
                ? (text) => {
                    composerRef.current?.appendText(text);
                    client.dismissInterrupted(id);
                  }
                : undefined
            }
          />
          {dragDepth > 0 && canAttach && (
            <div {...stylex.props(mediaStyles.dropOverlay)} aria-hidden="true">
              <div {...stylex.props(mediaStyles.dropFrame)}>
                <div {...stylex.props(mediaStyles.dropHint)}>
                  <span {...stylex.props(mediaStyles.dropHintIcon)}>
                    <Icon icon={IconArrowUpWall} size={20} />
                  </span>
                  <b {...stylex.props(mediaStyles.dropHintTitle)}>{t("composer.attach")}</b>
                  <span {...stylex.props(mediaStyles.dropHintDesc)}>{t("composer.dropHint")}</span>
                </div>
              </div>
            </div>
          )}
          {!isArchived &&
            routineSecretNotices.map((notice) => (
              <div key={notice.routine} {...stylex.props(conversationStyles.decisionDock)}>
                <RoutineSecretWarning client={client} routine={notice.routine} name={notice.name} secrets={notice.secrets} />
              </div>
            ))}
          {!isArchived && <McpSignInDock client={client} conversationId={id} notices={mcpSignIns.length ? mcpSignIns : NO_SIGN_INS} />}
          {!isArchived && pendingSecretRequest && (
            <div {...stylex.props(conversationStyles.decisionDock)}>
              <SecretRequestCard key={pendingSecretRequest.id} client={client} conversationId={id} request={pendingSecretRequest} />
            </div>
          )}
          {pendingBatch && (
            <div
              {...stylex.props(conversationStyles.decisionDock, dockedDecisions.length === 0 && conversationStyles.decisionDockEmpty)}
              data-empty={dockedDecisions.length === 0 || undefined}
            >
              <DecisionCard
                key={`${pendingBatch.callId}:${decisionResetTick}`}
                questions={dockedDecisions}
                answers={activeBatchAnswers}
                reveal={revealTick}
                onDecide={(qId, answer) => void onDecide(qId, answer)}
              />
            </div>
          )}
          {isArchived ? (
            <div {...stylex.props(conversationStyles.archivedBar)} role="status">
              <span>{isRunConversation(id) ? t("routines.runReadOnly") : t("search.archivedReadOnly")}</span>
            </div>
          ) : info?.setup === "preparing" || info?.setup === "failed" ? (
            <SetupProgressCard
              key={id}
              setup={info.setup}
              error={info.error}
              unsentMessage={info.unsentMessage}
              progress={setupProgress}
              busyAction={setupBusy}
              onAction={(action) => void handleSetupAction(action)}
              onArchive={info.setup === "failed" ? onOpenArchive : undefined}
              isTask={isTask}
            />
          ) : (
            <Composer
              key={id}
              client={client}
              draftKey={id}
              autoFocus={!jumpSeq}
              focusIfDraft={!jumpSeq}
              composerRef={composerRef}
              running={running}
              stoppable={stoppable}
              models={models}
              model={view.state.model ?? info?.model}
              thinking={view.state.thinkingLevel ?? models.thinking}
              initialText={info?.unsentMessage}
              initialFiles={info?.unsentFiles}
              above={composerAbove}
              editingQueueItem={editingQueueItem}
              onSaveQueueEdit={handleSaveQueueEdit}
              onCancelQueueEdit={handleCancelQueueEdit}
              onEditLastQueued={followUps.some((item) => !item.sender) ? handleEditLastQueued : undefined}
              onModel={onModel}
              onUploadFile={uploadFile}
              onSend={send}
              onStop={onStop}
              note={composerNote}
            />
          )}
        </>
      )}
    </div>
  );
}
