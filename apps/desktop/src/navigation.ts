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
  /** The task page: what waits on the person, and what waits to be started. `done` brings what was finished into view. */
  | { kind: "tasks"; done?: boolean }
  /** `title`: what to call it until the server said what it is (one that is not in the list of conversations). */
  | { kind: "conversation"; id: string; jumpSeq?: number; jumpNonce?: number; title?: string }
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
