// The mark of a session in a mixed list, and the assistants' avatars with their unread dot.

import * as stylex from "@stylexjs/stylex";
import { Avatar, type AvatarSize } from "@/components/ui/Avatar";
import { WithDot } from "@/components/ui/Dot";
import { Spinner } from "@/components/ui/Spinner";
import { IconConsole } from "@/icons/central";
import { colors } from "@/theme/tokens.stylex";
import type { TaskInfo } from "../../../../src/protocol.ts";
import type { AvatarSpec, ConversationInfo } from "../client.ts";
import { Icon } from "../icon.tsx";
import { isGookoId } from "../navigation.ts";
import { sessionMark } from "../views/tasks/sidebarTasks.ts";
import { ALERT_TONE } from "../views/tasks/TaskRow.tsx";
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

/** A session in a mixed list (search): a spinner while it runs, otherwise the session mark with the dot it has in the sidebar. */
export function SessionGlyph({ info, task }: { info?: ConversationInfo; task?: TaskInfo }) {
  const mark = sessionMark(info, task);
  return (
    <span {...stylex.props(styles.mark)}>
      {mark === "running" ? (
        <Spinner size={12} />
      ) : (
        <WithDot icon tone={ALERT_TONE[mark]}>
          <Icon icon={IconConsole} size={15} />
        </WithDot>
      )}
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
