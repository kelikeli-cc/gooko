// Settings → Integrations: the services most people connect, one card each. Connect opens the form already filled in,
// so the person only checks it and saves; a service already added leaves the grid.
import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/Button";
import { colors, radii, shadows } from "@/theme/tokens.stylex";
import type { McpServerConfig } from "../../client.ts";
import { useT } from "../../i18n.ts";
import { SettingsSectionHeader } from "../settings/SettingsHeader.tsx";
import { IntegrationLogo } from "./IntegrationLogo.tsx";
import { REMOTE_PRESETS, type RemotePreset } from "./presets.ts";

const added = (preset: RemotePreset, servers: readonly McpServerConfig[]) => servers.some((s) => s.name === preset.name || s.url === preset.url);

export function McpPresetGrid({ servers, onPick }: { servers: readonly McpServerConfig[]; onPick: (preset: RemotePreset) => void }) {
  const t = useT();
  const left = REMOTE_PRESETS.filter((preset) => !added(preset, servers));
  if (left.length === 0) return null;
  return (
    <>
      <SettingsSectionHeader title={t("mcp.presetsTitle")} />
      <ul {...stylex.props(styles.grid)} aria-label={t("mcp.presetsTitle")}>
        {left.map((preset) => (
          <li key={preset.name} {...stylex.props(styles.card)}>
            <IntegrationLogo server={preset} />
            <span {...stylex.props(styles.text)}>
              <b {...stylex.props(styles.title)}>{preset.label}</b>
              <small {...stylex.props(styles.desc)}>{t(`mcp.preset.${preset.name}`)}</small>
            </span>
            <Button size="sm" variant="secondary" aria-label={t("mcp.presetConnect", { name: preset.label })} onClick={() => onPick(preset)}>
              {t("mcp.connect")}
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}

const styles = stylex.create({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
    gap: 8,
    marginTop: 12,
    marginBottom: 0,
    marginInline: 0,
    padding: 0,
    listStyle: "none",
  },
  card: {
    display: "flex",
    alignItems: "center",
    gap: 12,
    minWidth: 0,
    paddingBlock: 12,
    paddingInline: 12,
    borderRadius: radii.md,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
  },
  text: {
    display: "grid",
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    fontSize: 13,
    fontWeight: 500,
    color: colors.strong,
  },
  desc: {
    overflow: "hidden",
    fontSize: 12,
    lineHeight: "16px",
    color: colors.muted,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});
