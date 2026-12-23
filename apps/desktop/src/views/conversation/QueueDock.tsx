// Queue shelf inside the composer's gray shell: one quiet row per queued follow-up (drag handle, one line of text,
// attachment chip, edit / delete / send now), then the ones still on their way to the agent (nothing to edit yet).

import * as stylex from "@stylexjs/stylex";
import { type DragEvent, type KeyboardEvent, memo, useRef, useState } from "react";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowCornerUpLeft, IconCrossMedium, IconDotGrid2x3, IconPaperclip1, IconPencil, IconTrashCan } from "@/icons/central";
import { buildSystemTrigger, isSystemSender, isTriggerIntent } from "../../../../../src/shared/timeline-events.ts";
import type { QueuedMessage } from "../../client.ts";
import { SenderAvatar } from "../../components/SenderAvatar.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { moveQueueId } from "../../queueOrder.ts";
import { rowHoverMarker } from "../../theme/markers.stylex.ts";
import { queueDockStyles as styles } from "./QueueDock.styles.ts";
import { formatTriggerHeadline } from "./systemTriggers.tsx";

const DRAG_TYPE = "application/x-gooko-queue";

export interface QueueDockProps {
  /** Queued follow-ups in display order. */
  queue: readonly QueuedMessage[];
  /** Follow-ups the host holds that the agent does not have yet, with what they wait for. */
  waiting?: readonly QueuedMessage[];
  waitingLabel?: string;
  editingId?: string;
  busyItemId?: string | null;
  onSteerNow: (item: QueuedMessage) => void;
  onEdit: (item: QueuedMessage) => void;
  onDelete: (item: QueuedMessage) => void;
  onReorder: (itemIds: string[]) => void;
  onClearAll?: () => void;
}

export const QueueDock = memo(function QueueDock({
  queue,
  waiting = [],
  waitingLabel,
  editingId,
  busyItemId,
  onSteerNow,
  onEdit,
  onDelete,
  onReorder,
  onClearAll,
}: QueueDockProps) {
  const t = useT();
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropSlot, setDropSlot] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const count = queue.length + waiting.length;
  if (count === 0) return null;

  // Only items without a sender tag belong to the person: drag-reorder, edit, delete, steer-now, and clear-all apply only to them.
  const ownItems = queue.filter((item) => !item.sender);
  const ids = ownItems.map((item) => item.id);
  const canReorder = ownItems.length >= 2 && !busyItemId;

  const slotAt = (clientY: number): number => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-queue-row]") ?? []);
    const idx = rows.findIndex((row) => {
      const rect = row.getBoundingClientRect();
      return clientY < rect.top + rect.height / 2;
    });
    return idx === -1 ? rows.length : idx;
  };
  const endDrag = () => {
    setDragId(null);
    setDropSlot(null);
  };
  const commit = (id: string, slot: number) => {
    const next = moveQueueId(ids, id, slot);
    if (next.some((other, i) => other !== ids[i])) onReorder(next);
  };
  const onListDragOver = (e: DragEvent) => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropSlot(slotAt(e.clientY));
  };
  const onListDrop = (e: DragEvent) => {
    if (!dragId) return;
    e.preventDefault();
    commit(dragId, slotAt(e.clientY));
    endDrag();
  };
  const onHandleKey = (e: KeyboardEvent, ownIdx: number) => {
    if (!canReorder || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const slot = e.key === "ArrowUp" ? ownIdx - 1 : ownIdx + 2;
    if (slot >= 0 && slot <= ids.length) commit(ids[ownIdx]!, slot);
  };

  let ownCursor = 0;

  return (
    <section {...stylex.props(styles.dock)} aria-label={t("queue.regionLabel")}>
      {count > 0 && (
        <>
          <div {...stylex.props(styles.header)}>
            <span {...stylex.props(styles.headerTitle)}>{editingId ? t("queue.editingTitle") : t("queue.title", { count })}</span>
            {onClearAll && !editingId && ownItems.length > 0 && (
              <Tooltip content={t("queue.clearAll")} side="top">
                <button
                  type="button"
                  {...stylex.props(styles.actionBtn, Boolean(busyItemId) && styles.actionBtnDisabled)}
                  disabled={Boolean(busyItemId)}
                  aria-label={t("queue.clearAll")}
                  onClick={onClearAll}
                >
                  <Icon icon={IconCrossMedium} size={16} />
                </button>
              </Tooltip>
            )}
          </div>
          {/* While one message is edited the shelf is just its title: the message itself is in the input card below. */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target for reordering; rows also reorder with arrow keys on the handle */}
          <div ref={listRef} {...stylex.props(styles.list, Boolean(editingId) && styles.listHidden)} onDragOver={onListDragOver} onDrop={onListDrop}>
            {queue.map((item) => {
              const isOwn = !item.sender;
              const isBusy = busyItemId === item.id || busyItemId === "__all__";
              const attachmentCount = item.files?.length ?? 0;
              const firstAttachment = item.files?.[0];
              const isSystem = isSystemSender(item.sender) || isTriggerIntent(item.intent);
              const displayText = isSystem
                ? formatTriggerHeadline(buildSystemTrigger({ intent: item.intent, name: item.sender?.name, details: item.details, rawBody: item.text }), t)
                : item.text;
              if (!isOwn) {
                const label = displayText || (!isSystem && attachmentCount > 0 ? t("queue.attachments", { count: attachmentCount }) : t("queue.emptyText"));
                return (
                  <div key={item.id} {...stylex.props(styles.row, styles.rowWaiting)}>
                    {item.sender && !isSystem ? (
                      <SenderAvatar sender={item.sender} size={20} />
                    ) : (
                      <span {...stylex.props(styles.waitingMark)} aria-hidden="true" />
                    )}
                    <span {...stylex.props(styles.text, styles.textWaiting)} title={label || undefined}>
                      {label}
                    </span>
                    {firstAttachment && item.text && !isSystem && (
                      <span {...stylex.props(styles.attachmentChip)} title={item.files?.map((att) => att.name).join("\n")}>
                        <Icon icon={IconPaperclip1} size={14} className={stylex.props(styles.attachmentIcon).className} />
                        <span {...stylex.props(styles.attachmentName)}>{firstAttachment.name}</span>
                        {attachmentCount > 1 && <span>+{attachmentCount - 1}</span>}
                      </span>
                    )}
                  </div>
                );
              }
              const ownIdx = ownCursor++;
              return (
                <div
                  key={item.id}
                  data-queue-row=""
                  {...stylex.props(
                    rowHoverMarker,
                    styles.row,
                    dragId === item.id && styles.rowDragging,
                    dropSlot === ownIdx && styles.dropBefore,
                    dropSlot === ownItems.length && ownIdx === ownItems.length - 1 && styles.dropAfter,
                  )}
                >
                  <button
                    type="button"
                    {...stylex.props(styles.handle, !canReorder && styles.handleDisabled)}
                    draggable={canReorder}
                    aria-label={t("queue.dragHandle")}
                    aria-disabled={!canReorder || undefined}
                    onKeyDown={(e) => onHandleKey(e, ownIdx)}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData(DRAG_TYPE, item.id);
                      const row = e.currentTarget.parentElement;
                      if (row) e.dataTransfer.setDragImage(row, 16, row.offsetHeight / 2);
                      setDragId(item.id);
                    }}
                    onDragEnd={endDrag}
                  >
                    <Icon icon={IconDotGrid2x3} size={16} />
                  </button>
                  <button type="button" {...stylex.props(styles.textBtn)} title={item.text || undefined} disabled={isBusy} onClick={() => onEdit(item)}>
                    <span {...stylex.props(styles.text, !item.text && styles.textEmpty)}>
                      {item.text || (attachmentCount > 0 ? t("queue.attachments", { count: attachmentCount }) : t("queue.emptyText"))}
                    </span>
                  </button>
                  {item.quote && (
                    <span {...stylex.props(styles.attachmentChip)} title={item.quote.text}>
                      <Icon icon={IconArrowCornerUpLeft} size={14} className={stylex.props(styles.attachmentIcon).className} />
                      <span {...stylex.props(styles.attachmentName)}>“{item.quote.text}”</span>
                    </span>
                  )}
                  {firstAttachment && item.text && (
                    <span {...stylex.props(styles.attachmentChip)} title={item.files?.map((att) => att.name).join("\n")}>
                      <Icon icon={IconPaperclip1} size={14} className={stylex.props(styles.attachmentIcon).className} />
                      <span {...stylex.props(styles.attachmentName)}>{firstAttachment.name}</span>
                      {attachmentCount > 1 && <span>+{attachmentCount - 1}</span>}
                    </span>
                  )}
                  <div {...stylex.props(styles.actions)}>
                    <Tooltip content={t("queue.edit")} side="top">
                      <button
                        type="button"
                        {...stylex.props(styles.actionBtn, isBusy && styles.actionBtnDisabled)}
                        disabled={isBusy}
                        aria-label={t("queue.edit")}
                        onClick={() => onEdit(item)}
                      >
                        <Icon icon={IconPencil} size={16} />
                      </button>
                    </Tooltip>
                    <Tooltip content={t("queue.delete")} side="top">
                      <button
                        type="button"
                        {...stylex.props(styles.actionBtn, styles.actionBtnDanger, isBusy && styles.actionBtnDisabled)}
                        disabled={isBusy}
                        aria-label={t("queue.delete")}
                        onClick={() => onDelete(item)}
                      >
                        <Icon icon={IconTrashCan} size={16} />
                      </button>
                    </Tooltip>
                    <Tooltip content={t("queue.steerNow")} side="top">
                      <button
                        type="button"
                        {...stylex.props(styles.actionBtn, isBusy && styles.actionBtnDisabled)}
                        disabled={isBusy}
                        aria-label={t("queue.steerNow")}
                        onClick={() => onSteerNow(item)}
                      >
                        <Icon icon={IconArrowCornerUpLeft} size={16} />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              );
            })}
            {waiting.map((item) => {
              const waitingAttachments = item.files?.length ?? 0;
              const displayText =
                isSystemSender(item.sender) || isTriggerIntent(item.intent)
                  ? formatTriggerHeadline(buildSystemTrigger({ intent: item.intent, name: item.sender?.name, details: item.details, rawBody: item.text }), t)
                  : item.text || (waitingAttachments > 0 ? t("queue.attachments", { count: waitingAttachments }) : t("queue.emptyText"));
              return (
                <div key={item.id} {...stylex.props(styles.row, styles.rowWaiting)}>
                  <span {...stylex.props(styles.waitingMark)}>
                    <Spinner size={13} />
                  </span>
                  <span {...stylex.props(styles.text, styles.textWaiting)} title={displayText || undefined}>
                    {displayText}
                  </span>
                  <span {...stylex.props(styles.waitingStatus)} role="status">
                    {waitingLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
});
