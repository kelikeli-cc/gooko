// Pure desktop navigation types shared between Sidebar, App, and Node-tested helpers (no React/JSX imports).
import { isMainId } from "../../../src/shared/conversation-ids.ts";
export type SettingsSection =
  | "general"
  | "notifications"
  | "models"
  | "assistants"
  | "projects"
  | "routines"
  | "skills"
  | "mcp"
  | "secrets"
  | "automation"
  | "usage"
  | "devices"
  | "members"
  | "about"
  | `project:${string}`;

export type Page =
  /** The task page: suggestions and what was recently done. `task` opens that task's card; `done` brings what was done into view. */
  | { kind: "tasks"; task?: string; done?: boolean }
  | { kind: "conversation"; id: string; jumpSeq?: number; jumpNonce?: number; archived?: boolean; archivedTitle?: string }
  | { kind: "settings"; section: SettingsSection };

/** A routine run's conversation (`run-…` on the server): opened read-only, followed live while it runs. */
export const isRunConversation = (id: string) => id.startsWith("run-");

export const projectSectionId = (section: SettingsSection): string | undefined =>
  section.startsWith("project:") ? section.slice("project:".length) : undefined;

/** Someone's own Gooko conversation, from its id alone (`main_<user>`, src/shared/conversation-ids.ts). */
export const isGookoId = (id: string | undefined): boolean => Boolean(id && isMainId(id));

/** This person's own Gooko among their conversations; empty until the list arrives. */
export const homeIdOf = (conversations: readonly { readonly id: string; readonly kind: string }[]): string =>
  conversations.find((c) => c.kind === "main")?.id ?? "";
