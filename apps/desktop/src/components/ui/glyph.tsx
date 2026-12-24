import { isValidElement, type ReactNode } from "react";
import { Icon, type IconComponent, type IconSize } from "@/icon";

/** An icon slot's content: an element (an inline SVG, an image) or an icon component from `@/icons/central`. */
export type GlyphSource = ReactNode | IconComponent;

const isIconComponent = (icon: unknown): icon is IconComponent =>
  typeof icon === "function" || (typeof icon === "object" && icon !== null && "$$typeof" in icon && !isValidElement(icon));

/** Draws an icon component at `size`; anything else is shown as it is. */
export function Glyph({ icon, size }: { icon: GlyphSource; size: IconSize }) {
  if (isIconComponent(icon)) return <Icon icon={icon} size={size} />;
  return <>{icon}</>;
}
