// The logo of the service an integration belongs to (assets/brands), in its own colors on a white tile, like an app
// icon, in light and dark; one of a service we have no logo for gets the plug on the neutral tile.
import * as stylex from "@stylexjs/stylex";
import { IconPlugin1 } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import { integrationBrand } from "../../../../../src/shared/integration-brand.ts";
import type { McpServerConfig } from "../../client.ts";
import { Icon } from "../../icon.tsx";
import { settingsStyles } from "../settings/settings.styles.ts";

const FILES = import.meta.glob<string>("../../assets/brands/*.svg", { eager: true, import: "default" });

export function IntegrationLogo({ server, off = false }: { server: Pick<McpServerConfig, "name" | "url" | "command" | "args">; off?: boolean }) {
  const brand = integrationBrand(server);
  const logo = brand && FILES[`../../assets/brands/${brand}.svg`];
  return (
    <span aria-hidden="true" {...stylex.props(settingsStyles.logo, logo !== undefined && styles.brand, off && styles.off)}>
      {logo ? <img src={logo} alt="" draggable={false} {...stylex.props(styles.image)} /> : <Icon icon={IconPlugin1} size={15} />}
    </span>
  );
}

const styles = stylex.create({
  brand: { backgroundColor: colors.brandPaper, boxShadow: `inset 0 0 0 0.5px ${colors.lineStrong}` },
  image: { display: "block", width: 18, height: 18, objectFit: "contain" },
  off: { opacity: 0.45 },
});
