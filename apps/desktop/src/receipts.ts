// A turn's "learning & maintenance receipts" (profile, memory, project, action, skill and scheduled-task writes) as the
// desktop shows them. What each call changed comes from the server with the call's result (`tool_result.receipt`,
// src/shared/receipts.ts); here a project's id becomes its name, each receipt gets the settings page it opens, and its words.
import type { ReceiptKind, ReceiptPreview, ToolReceipt } from "../../../src/shared/receipts.ts";
import type { useT } from "./i18n.ts";
import type { SettingsSection } from "./navigation.ts";

export interface MaintenanceReceipt {
  readonly key: string;
  readonly kind: ReceiptKind;
  readonly target: string;
  readonly detail?: string;
  readonly section?: SettingsSection;
  readonly preview?: ReceiptPreview;
}

function sectionOf(receipt: ToolReceipt): SettingsSection | undefined {
  switch (receipt.kind) {
    case "profile":
      return "general";
    case "memory":
      return undefined;
    case "project":
    case "action":
    case "action-delete":
      return receipt.project ? `project:${receipt.project}` : undefined;
    case "skill":
    case "skill-delete":
      return "skills";
    case "schedule":
    case "schedule-delete":
      return "routines";
  }
}

/** Whether a turn's strip shows a receipt: not the memory notes the assistant keeps as it goes (a line under nearly every
 * turn is noise). iOS leaves them out too (`ChatRowLayout` `receipts`). */
export function isShownInTurn(receipt: ToolReceipt): boolean {
  return receipt.kind !== "memory";
}

/** A turn's receipts (already joined, `mergeReceipts`) as shown: a changed project by its name, an action with its project's name. */
export function shownReceipts(receipts: readonly ToolReceipt[], projectTitle: (id: string) => string): MaintenanceReceipt[] {
  return receipts.map((receipt) => {
    const section = sectionOf(receipt);
    const ofProject = receipt.kind !== "project" && receipt.project ? projectTitle(receipt.project) : undefined;
    const detail = ofProject ?? receipt.detail;
    return {
      key: receipt.key,
      kind: receipt.kind,
      target: receipt.kind === "project" ? projectTitle(receipt.project ?? receipt.target) : receipt.target,
      ...(detail ? { detail } : {}),
      ...(section ? { section } : {}),
      ...(receipt.preview ? { preview: receipt.preview } : {}),
    };
  });
}

/** The receipt pill's words. */
export function receiptLabel(t: ReturnType<typeof useT>, r: MaintenanceReceipt): string {
  switch (r.kind) {
    case "profile":
      return t("receipt.profile");
    case "memory":
      return t("receipt.memory", { path: r.target });
    case "project":
      return t("receipt.project", { project: r.target });
    case "action":
      return t("receipt.action", { name: r.target });
    case "action-delete":
      return t("receipt.actionDelete", { name: r.target });
    case "skill":
      return t("receipt.skill", { name: r.target });
    case "skill-delete":
      return t("receipt.skillDelete", { name: r.target });
    case "schedule":
      return t("receipt.schedule", { name: r.target });
    case "schedule-delete":
      return t("receipt.scheduleDelete", { name: r.target });
  }
}
