// Which conversations may use a tool: the main chat, tasks, routines. For an integration, a Mac app, and browser or
// computer control.
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import type { McpRoleScope } from "../client.ts";
import { type Translate, useT } from "../i18n.ts";

const ROLES = ["main", "session", "run"] as const satisfies readonly (keyof McpRoleScope)[];

const ROLE_KEY = { main: "mcp.scopeMain", session: "mcp.scopeSession", run: "mcp.scopeRun" } as const;

/** The scopes in words, where the toggle itself is a press away. */
export const scopeText = (t: Translate, scopes: McpRoleScope): string =>
  ROLES.filter((role) => scopes[role])
    .map((role) => t(ROLE_KEY[role]))
    .join(t("common.listJoin")) || t("mcp.scopeNone");

interface ScopeToggleProps {
  scopes: McpRoleScope;
  onChange: (scopes: McpRoleScope) => void;
  disabled?: boolean;
  /** Says what the scopes are of, where the words beside it do not. */
  label?: string;
}

export function ScopeToggle({ scopes, onChange, disabled, label }: ScopeToggleProps) {
  const t = useT();
  return (
    <ToggleGroup<keyof McpRoleScope>
      size="sm"
      aria-label={label ?? t("mcp.scopeLabel")}
      disabled={disabled}
      value={ROLES.filter((role) => scopes[role])}
      onChange={(on) => onChange({ main: on.includes("main"), session: on.includes("session"), run: on.includes("run") })}
      items={ROLES.map((role) => ({ value: role, label: t(ROLE_KEY[role]) }))}
    />
  );
}
