// How a wake-up's line is worded. What it says is the server's (src/shared/system-trigger.ts); this only puts it in the
// reader's language, as apps/ios/Gooko/Store/TimelinePolicy.swift does on iOS.
// Pure: the root tests import this file, so no `@/` alias here.

import type { InputDetails } from "../../../../../src/protocol.ts";
import type { SystemTrigger, TriggerLine } from "../../../../../src/shared/system-trigger.ts";
import type { Translate } from "../../i18n.ts";

/** A wake-up as it is drawn: a stored `trigger` entry, or a waiting message's `trigger` with its details. */
export interface TriggerView extends SystemTrigger {
  readonly lines?: readonly TriggerLine[];
  readonly details?: InputDetails;
}

function lineWords(line: TriggerLine, t: Translate): string {
  switch (line.label) {
    case "job": {
      const { name, code } = line;
      if (name === undefined) return t("chat.fromJobs");
      if (!line.failed) return t("chat.triggerJobEnded", { name });
      return code !== undefined ? t("chat.triggerJobFailedCode", { name, code }) : t("chat.triggerJobFailed", { name });
    }
    case "jobs":
      return t(line.failed ? "chat.triggerJobsFailed" : "chat.triggerJobsEnded", { count: line.count });
    case "pr":
      return line.number !== undefined ? t("chat.triggerPrFollowNumber", { number: line.number }) : t("chat.fromPrFollow");
    case "prs":
      return t("chat.triggerPrFollowMany", { count: line.count });
    case "handover": {
      const said = t("chat.triggerTaskHandover", { title: line.name });
      return line.project ? `${said} · ${line.project}` : said;
    }
    case "secret":
      return t("chat.triggerSecretAuthorized", { name: line.name });
    case "secret_cancelled":
      return t("chat.triggerSecretCancelled", { name: line.name });
    case "secrets":
      return t("chat.triggerSecretsUpdated", { count: line.count });
    case "named":
      return line.name;
  }
}

/** One wake-up's line, or what several say together. */
export function triggerWords(lines: readonly TriggerLine[], t: Translate): string {
  return lines.map((line) => lineWords(line, t)).join(" · ");
}

/** What the wake-ups a turn began with say together: the server joined them on the last one. */
export function turnLines(triggers: readonly TriggerView[]): readonly TriggerLine[] {
  const last = triggers.at(-1);
  return last ? (last.lines ?? [last.line]) : [];
}

/** Whether one of them did not end well: marked with a dot. */
export const anyFailed = (lines: readonly TriggerLine[]): boolean => lines.some((line) => "failed" in line && line.failed);
