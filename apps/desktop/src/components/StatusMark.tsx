// Shared conversation status indicator and Gooko's mascot avatar.

import * as stylex from "@stylexjs/stylex";
import { Avatar, type AvatarSize } from "@/components/ui/Avatar";
import { type DotTone, WithDot } from "@/components/ui/Dot";
import { Spinner } from "@/components/ui/Spinner";
import { IconConsole } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { AvatarSpec, ConversationInfo } from "../client.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { isGookoId } from "../navigation.ts";
import { avatarSrc, useGookoIdentity } from "./GookoIdentity.tsx";

const styles = stylex.create({
  mark: {
    flexShrink: 0,
    width: 16,
    height: 16,
    display: "grid",
    placeItems: "center",
    color: colors.muted,
  },
});

/** What a session at rest says with a dot, the most urgent first; nothing when there is nothing to say. */
function toneOf(info: ConversationInfo | undefined): DotTone | undefined {
  if (!info) return undefined;
  if (info.setup === "failed") return "fail";
  // The first message was not delivered after setup; the composer waits for a resend.
  if (info.setup === "ready" && (info.unsentMessage || info.unsentFiles?.length)) return "wait";
  return info.unread ? "new" : undefined;
}

/** A session in a mixed list (search): running or preparing spins as everywhere; otherwise the session mark, with a dot. */
export function SessionGlyph({ info }: { info?: ConversationInfo }) {
  if (info?.running)
    return (
      <span {...stylex.props(styles.mark)}>
        <Spinner size={12} />
      </span>
    );
  // Setting up looks like running (busy, nothing to do), but says so to screen readers: the row has no text for it.
  if (info?.setup === "preparing") return <PreparingMark />;
  return (
    <span {...stylex.props(styles.mark)}>
      <WithDot icon tone={toneOf(info)}>
        <Icon icon={IconConsole} size={15} />
      </WithDot>
    </span>
  );
}

function PreparingMark() {
  const t = useT();
  return (
    <span {...stylex.props(styles.mark)}>
      <Spinner size={12} label={t("nav.preparing")} />
    </span>
  );
}

const DEFAULT_AVATAR_SIZE: AvatarSize = 32;

/** Avatar for Gooko: the Peep Lime mascot by default, in the Avatar frame with an unread badge. */
export function AssistantAvatar({ src, unread, size = DEFAULT_AVATAR_SIZE }: { src?: string; unread?: boolean; size?: AvatarSize }) {
  const own = useGookoIdentity();
  return (
    <WithDot tone={unread ? "new" : undefined}>
      <Avatar name={own.name} seed="gooko" shape="square" size={size} src={src ?? own.src} aria-hidden="true" />
    </WithDot>
  );
}

/** The picture an assistant shows as (Gooko's own, or the avatar chosen for it); none means a monogram. */
export function assistantAvatarSrc({ conversationId, avatar }: { conversationId?: string; avatar?: AvatarSpec }): string | undefined {
  return avatarSrc(avatar, isGookoId(conversationId) ? "main" : "assistant");
}

/** Avatar for specialist assistants: the one chosen for it, else its monogram. */
export function SpecialistAvatar({
  id,
  name,
  avatar,
  unread,
  size = DEFAULT_AVATAR_SIZE,
}: {
  id: string;
  name: string;
  avatar?: AvatarSpec;
  unread?: boolean;
  size?: AvatarSize;
}) {
  const src = assistantAvatarSrc({ avatar });
  return (
    <WithDot tone={unread ? "new" : undefined}>
      <Avatar name={name} seed={id} shape="square" size={size} src={src} aria-hidden="true" />
    </WithDot>
  );
}
