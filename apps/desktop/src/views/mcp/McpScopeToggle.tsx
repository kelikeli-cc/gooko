// Which conversations may use an integration: the main chat, tasks, routines. On its card and in its form.
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import type { McpRoleScope } from "../../client.ts";
import { useT } from "../../i18n.ts";

const ROLES = ["main", "session", "run"] as const satisfies readonly (keyof McpRoleScope)[];

export function McpScopeToggle({ scopes, onChange }: { scopes: McpRoleScope; onChange: (scopes: McpRoleScope) => void }) {
  const t = useT();
  return (
    <ToggleGroup<keyof McpRoleScope>
      size="sm"
      aria-label={t("mcp.scopeLabel")}
      value={ROLES.filter((role) => scopes[role])}
      onChange={(on) => onChange({ main: on.includes("main"), session: on.includes("session"), run: on.includes("run") })}
      items={[
        { value: "main", label: t("mcp.scopeMain") },
        { value: "session", label: t("mcp.scopeSession") },
        { value: "run", label: t("mcp.scopeRun") },
      ]}
    />
  );
}
