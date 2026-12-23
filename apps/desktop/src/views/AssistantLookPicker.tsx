// How an assistant looks, as one picture in its dialog: pressing it opens the avatars and the colors of its chat. They
// stay out of sight otherwise, so the form is not a wall of colors for someone who came to change a name.
import { Popover } from "@base-ui/react/popover";
import * as stylex from "@stylexjs/stylex";
import type { ComponentProps } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { away, floatingStyles } from "@/components/ui/floating";
import { sx } from "@/components/ui/sx";
import { IconPencil } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import { AvatarPicker } from "../components/AvatarPicker.tsx";
import { avatarSrc } from "../components/GookoIdentity.tsx";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { AssistantColorPicker } from "./AssistantColorPicker.tsx";

type AvatarProps = Omit<ComponentProps<typeof AvatarPicker>, "owner">;

const SIZE = 56;

export function AssistantLookPicker({
  conversationId,
  color,
  onColorChange,
  ...avatar
}: AvatarProps & {
  conversationId: string | undefined;
  color: string | undefined;
  onColorChange: ComponentProps<typeof AssistantColorPicker>["onChange"];
}) {
  const t = useT();
  const { name, seed, value } = avatar;
  const src = value?.kind === "upload" ? value.url : avatarSrc(value, "assistant");
  const label = t("assistants.look");
  return (
    <Popover.Root>
      <Popover.Trigger aria-label={label} title={label} className={() => sx(styles.trigger)}>
        <Avatar name={name || "A"} seed={seed} shape="square" size={SIZE} src={src} aria-hidden="true" />
        <span {...stylex.props(styles.badge)}>
          <Icon icon={IconPencil} size={11} />
        </span>
      </Popover.Trigger>
      {/* Kept mounted: the picker holds the picture just cut until the dialog saves it. */}
      <Popover.Portal keepMounted>
        <Popover.Positioner side="bottom" align="start" sideOffset={8} collisionPadding={8} className={() => sx(floatingStyles.positioner)}>
          <Popover.Popup aria-label={label} className={(s) => sx(floatingStyles.surface, styles.popup, away(s) && floatingStyles.away)}>
            <AvatarPicker owner="assistant" {...avatar} />
            <AssistantColorPicker conversationId={conversationId} avatar={value} name={name} seed={seed} src={src} value={color} onChange={onColorChange} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const styles = stylex.create({
  trigger: {
    position: "relative",
    flex: "none",
    display: "block",
    width: SIZE,
    height: SIZE,
    padding: 0,
    borderWidth: 0,
    borderRadius: SIZE / 4,
    backgroundColor: "transparent",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
  },
  badge: {
    position: "absolute",
    right: -5,
    bottom: -5,
    display: "grid",
    placeItems: "center",
    width: 22,
    height: 22,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.lineStrong,
    backgroundColor: colors.popover,
    color: colors.ink,
  },
  // Six avatars to a row.
  popup: { width: 352, maxWidth: "calc(100vw - 16px)", padding: 14, gap: 16, overflowY: "auto" },
});
