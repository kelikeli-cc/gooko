// The logo of the service an integration belongs to (assets/brands), in its own colors on a white tile, like an app
// icon, in light and dark; one of a service we have no logo for gets the first letter of its name on the same tile.
import * as stylex from "@stylexjs/stylex";
import { colors } from "@/theme/tokens.stylex";
import { integrationBrand } from "../../../../../src/shared/integration-brand.ts";
import type { McpServerConfig } from "../../client.ts";
import { settingsStyles } from "../settings/settings.styles.ts";

const FILES = import.meta.glob<string>("../../assets/brands/*.svg", { eager: true, import: "default" });

export function IntegrationLogo({ server, off = false }: { server: Pick<McpServerConfig, "name" | "url" | "command" | "args">; off?: boolean }) {
  const brand = integrationBrand(server);
  const logo = brand && FILES[`../../assets/brands/${brand}.svg`];
  return (
    <span aria-hidden="true" {...stylex.props(settingsStyles.logo, styles.tile, off && styles.off)}>
      {logo ? <img src={logo} alt="" draggable={false} {...stylex.props(styles.image)} /> : /[\p{L}\p{N}]/u.exec(server.name)?.[0].toUpperCase()}
    </span>
  );
}

const styles = stylex.create({
  tile: {
    backgroundColor: colors.brandPaper,
    boxShadow: `inset 0 0 0 0.5px ${colors.lineStrong}`,
    color: colors.brandInk,
    fontSize: 13,
    fontWeight: 500,
  },
  image: { display: "block", width: 18, height: 18, objectFit: "contain" },
  off: { opacity: 0.45 },
});
