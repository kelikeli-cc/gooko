// What the bars of the image viewer and the video player are made of: a button with its tooltip, and the "···" menu.
import * as stylex from "@stylexjs/stylex";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconDotGrid1x3Horizontal } from "@/icons/central";
import { useT } from "../i18n.ts";
import { Icon, type IconComponent } from "../icon.tsx";
import { lightboxStyles } from "./ImageLightbox.styles.ts";

export interface BarButtonProps {
  readonly icon: IconComponent;
  readonly label: string;
  readonly shortcut?: string;
  readonly disabled?: boolean;
  readonly onClick?: () => void;
}

export function BarButton({ icon, label, shortcut, disabled, onClick }: BarButtonProps) {
  return (
    <Tooltip content={label} shortcut={shortcut} side="top">
      <button type="button" {...stylex.props(lightboxStyles.btn)} disabled={disabled} aria-label={label} onClick={onClick}>
        <Icon icon={icon} />
      </button>
    </Tooltip>
  );
}

/** What else can be done with the file, under its `facts` (size in pixels and bytes); nothing when there is nothing. */
export function BarMore({ facts, items, onOpenChange }: { facts?: string; items: MenuItem[]; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  if (items.length === 0) return null;
  return (
    <DropdownMenu
      align="end"
      side="top"
      title={facts || undefined}
      aria-label={facts || t("session.more")}
      items={items}
      onOpenChange={onOpenChange}
      trigger={({ triggerProps }) => (
        <Tooltip content={t("session.more")} side="top">
          <button {...triggerProps} type="button" {...stylex.props(lightboxStyles.btn)} aria-label={t("session.more")}>
            <Icon icon={IconDotGrid1x3Horizontal} />
          </button>
        </Tooltip>
      )}
    />
  );
}
