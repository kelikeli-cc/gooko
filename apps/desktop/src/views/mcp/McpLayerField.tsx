// Whose an integration is, their own or everyone's, with what that means. For the owner, with others on the host: a
// member's are always their own.
import * as stylex from "@stylexjs/stylex";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { type GookoClient, useClient } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { sharedScopeOffered } from "../settings/settingsRules.ts";
import { useHasOtherPeople } from "../settings/useHasOtherPeople.ts";
import { mcpStyles } from "./mcp.styles.ts";

export type McpLayer = "personal" | "shared";

export function McpLayerField({
  client,
  value,
  saved = "personal",
  onChange,
}: {
  client: GookoClient;
  value: McpLayer;
  /** Where the one being changed is now. */
  saved?: McpLayer;
  onChange: (layer: McpLayer) => void;
}) {
  const t = useT();
  const owner = useClient(client, () => client.selfInfo?.user.role !== "member");
  const hasOthers = useHasOtherPeople(client);
  if (!owner || !sharedScopeOffered(hasOthers, saved)) return null;
  return (
    <div {...stylex.props(mcpStyles.formField)}>
      <span {...stylex.props(mcpStyles.fieldLabel)}>{t("mcp.layer")}</span>
      <SegmentedControl<McpLayer>
        variant="tray"
        size="md"
        fullWidth
        aria-label={t("mcp.layer")}
        value={value}
        onChange={onChange}
        options={[
          { value: "personal", label: t("mcp.layerPersonal") },
          { value: "shared", label: t("mcp.layerShared") },
        ]}
      />
      <small {...stylex.props(mcpStyles.fieldHint)}>
        {t(value === "shared" ? "mcp.sharedSubOwner" : saved === "shared" ? "mcp.layerUnshareHint" : "mcp.personalSub")}
      </small>
    </div>
  );
}
