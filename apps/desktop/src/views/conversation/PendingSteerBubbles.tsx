// Steer messages sent but not yet delivered to the model, shown at the tail of the conversation right away as the
// messages they will be (their pictures and files too). One in the agent's queue goes in once the step running now
// ends; one still on its way (`waitingIds`) says so, or that it waits for the conversation's memory to be organized.
import type { ReactNode } from "react";
import type { ProjectedEntry } from "../../../../../src/protocol.ts";
import { buildSystemTrigger, isSystemSender, isTriggerIntent } from "../../../../../src/shared/timeline-events.ts";
import type { GookoClient, QueuedMessage } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { sendingEntry } from "./sendingEcho.ts";
import { StandaloneTriggerLine } from "./systemTriggers.tsx";

export function PendingSteerBubbles({
  client,
  items,
  waitingIds,
  held,
  render,
}: {
  readonly client: GookoClient;
  readonly items: readonly QueuedMessage[];
  readonly waitingIds?: ReadonlySet<string>;
  /** The conversation compacts: what is on its way waits for that. */
  readonly held: boolean;
  /** Draws a message not with the agent yet: its id, the entry it will be, the line under it. */
  readonly render: (itemId: string, entry: Extract<ProjectedEntry, { kind: "user" }>, note: string) => ReactNode;
}) {
  const t = useT();
  return items.map((item) =>
    isSystemSender(item.sender) || isTriggerIntent(item.intent) ? (
      <StandaloneTriggerLine
        key={`steer-${item.id}`}
        trigger={buildSystemTrigger({ intent: item.intent, name: item.sender?.name, details: item.details, rawBody: item.text })}
        client={client}
        itemId={`steer-${item.id}`}
      />
    ) : (
      render(
        `steer-${item.id}`,
        sendingEntry({
          key: item.id,
          conversation: "",
          text: item.text,
          files: item.files,
          quote: item.quote,
          sender: item.sender,
          intent: item.intent,
          details: item.details,
          answers: item.answers,
          afterSeq: 0,
          queuedIds: [],
        }),
        !waitingIds?.has(item.id) ? t("queue.steerPending") : held ? t("queue.afterCompaction") : t("queue.sending"),
      )
    ),
  );
}
