// What the bridge adds at the end of a turn: where the person writes from (client context) and the language they are
// answered in. Both arrive as hidden messages appended to the conversation, so the cached prefix stays. Also the
// host's clock as the notes Gooko is handed state it.

export interface ClientContextSnapshot {
  /** The language the person is answered in (src/reply-language.ts), when known. */
  readonly replyLanguage?: string;
  /** Name of the peer assistant that delegated this turn with automatic completion receipt (`follow_up_on_complete`). */
  readonly delegatedFollowUp?: string;
  readonly host?: {
    readonly name: string;
    readonly platform: string;
    readonly lanAddresses: readonly string[];
  };
  readonly sender?: {
    readonly deviceId: string;
    readonly deviceName: string;
    readonly isLocal: boolean;
    readonly platform: string;
  };
  readonly onlineDevices?: readonly {
    readonly deviceId: string;
    readonly deviceName: string;
    readonly isLocal: boolean;
    readonly platform: string;
  }[];
}

/** Today on the host, as a person there would say it (the model has no clock of its own). */
function today(now = new Date()): string {
  const date = now.toLocaleDateString("en-CA");
  const weekday = now.toLocaleDateString("en-US", { weekday: "long" });
  return `${date} (${weekday}), ${now.toTimeString().slice(0, 5)} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
}

/** Now on the host, for the notes Gooko is handed: each note carries its own, earlier time. */
export function formatLocalNow(): string {
  const now = new Date();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // en-CA writes dates as 2026-12-04, which reads the same in any language.
  const formatted = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  }).format(now);
  return tz ? `${formatted}, ${tz}` : formatted;
}

/**
 * The line at the end of every turn naming the person's language, so tool output, notes and summaries around the reply
 * (often English) do not pull it into another language. Plain words: emphatic rules make models overreact.
 *
 * Every turn, not once: measured with a real model (spikes/reply-language.ts, 2026-12-13, a person set to Simplified
 * Chinese, messages in English). With the line on every turn, 45 of 45 replies were in Chinese. Given once and again
 * after a compaction, 2 of 6 conversations slipped on the first message written in English (one answered in English,
 * one opened by talking about the instruction); the other 52 replies held. It costs about 40 tokens a turn.
 */
export function replyLanguageLine(language: string | undefined): string {
  return language
    ? `Reply language (what you write to your person): ${language}, unless they ask for another. Tool output, notes, reports and summaries don't change it.`
    : "Reply language (what you write to your person): the one they write in themselves; tool output, notes, reports and summaries don't change it.";
}

/** Tells a delegated assistant that its final reply automatically returns to the delegator, avoiding a redundant `send_to_assistant` call. */
export function delegatedFollowUpLine(delegator: string | undefined): string | undefined {
  if (!delegator) return undefined;
  return `Delegation receipt: this turn's final reply is sent back to @${delegator} automatically when you finish; put your conclusion in your final reply and do not call send_to_assistant to report back to @${delegator}.`;
}

/** What the client context says, minus the clock: it is sent again only when this changes (device, host LAN or date). */
export function clientSignature(info: ClientContextSnapshot, now = new Date()): string | undefined {
  if (!info.sender) return undefined;
  return `${info.sender.deviceId}|${info.sender.isLocal ? "1" : "0"}|${info.sender.platform}|${info.host?.name ?? ""}|${(info.host?.lanAddresses ?? []).join(",")}|${now.toLocaleDateString("en-CA")}`;
}

/**
 * The signature of the client context this conversation was last given since its last compaction, read back from its
 * entries, so a conversation started again (an idle one is stopped after an hour) does not repeat what it already has.
 */
export function lastClientSignature(
  entries: readonly { readonly type: string; readonly customType?: string; readonly details?: unknown }[],
): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type === "compaction") return undefined;
    if (entry.type !== "custom_message" || entry.customType !== "gooko-client-context") continue;
    const sig = (entry.details as { sig?: unknown } | undefined)?.sig;
    return typeof sig === "string" ? sig : undefined;
  }
  return undefined;
}

export function formatClientContext(info: ClientContextSnapshot): string {
  const hostName = info.host?.name ?? "host";
  const hostPlatform = info.host?.platform ?? "unknown";
  const lan = info.host?.lanAddresses?.length ? `, LAN: ${info.host.lanAddresses.join(", ")}` : "";
  const lines: string[] = [`[Gooko client context]`, `Today: ${today()}`, `Execution host: ${hostName} (${hostPlatform}${lan})`];
  if (info.sender) {
    const mode = info.sender.isLocal ? "local on this host" : "remote";
    const plat = info.sender.platform && info.sender.platform !== "unknown" ? `, ${info.sender.platform}` : "";
    lines.push(`Your person is messaging from: ${info.sender.deviceName} (${mode}${plat})`);
  }
  const others = (info.onlineDevices ?? []).filter((d) => d.deviceId !== info.sender?.deviceId);
  if (others.length > 0) {
    const desc = others.map((d) => `${d.deviceName} (${d.isLocal ? "local" : "remote"})`).join(", ");
    lines.push(`Other online devices: ${desc}`);
  }
  if (info.sender && !info.sender.isLocal) {
    const primaryLan = info.host?.lanAddresses?.[0];
    const urlHint = primaryLan ? `http://${primaryLan}:PORT` : `the host's LAN IP`;
    lines.push(
      `Guidance (remote): they cannot open \`localhost\` or see windows on ${hostName}; share ${urlHint} for local web servers and screenshots for what is on screen.`,
    );
  } else if (info.sender?.isLocal) {
    lines.push(`Guidance (local): Your person is directly at ${hostName}; \`localhost\` URLs, local paths, and host windows are directly accessible.`);
  }
  return lines.join("\n");
}
