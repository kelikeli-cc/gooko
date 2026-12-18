// Shared conversation status indicator and Gooko's mascot avatar.

import * as stylex from "@stylexjs/stylex";
import { Avatar, type AvatarSize } from "@/components/ui/Avatar";
import { Spinner } from "@/components/ui/Spinner";
import { IconConsole } from "@/icons/central";
import { rowHoverMarker } from "@/theme/markers.stylex";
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
  toneUnread: {
    color: colors.muted,
  },
  toneFailed: {
    color: colors.danger,
  },
  // The first message was not delivered after setup; the composer waits for a resend.
  toneUnsent: {
    color: colors.warn,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    backgroundColor: "currentColor",
  },
  // A session where a list mixes kinds (search): the session mark, with its state as a dot on the corner.
  glyph: {
    position: "relative",
    flexShrink: 0,
    display: "grid",
    placeItems: "center",
    width: 16,
    height: 16,
    color: colors.muted,
  },
  glyphDot: {
    position: "absolute",
    top: -1,
    right: -2,
    width: 6,
    height: 6,
    borderRadius: "50%",
    boxShadow: `0 0 0 1.5px ${colors.panel}`,
  },
  glyphUnread: {
    backgroundColor: colors.accent,
  },
  glyphFailed: {
    backgroundColor: colors.danger,
  },
  glyphUnsent: {
    backgroundColor: colors.warn,
  },
  avatarWrap: {
    position: "relative",
    display: "inline-flex",
    flexShrink: 0,
  },
  avatarWrapUnread: {
    "::after": {
      content: '""',
      position: "absolute",
      top: -1,
      right: -1,
      width: 7,
      height: 7,
      borderRadius: "50%",
      backgroundColor: colors.accent,
    },
  },
  avatarWrapUnreadRing: {
    "::after": {
      boxShadow: {
        default: `0 0 0 2px ${colors.page}`,
        [stylex.when.ancestor(":hover", rowHoverMarker)]: `0 0 0 2px ${colors.navAssistantHover}`,
      },
    },
  },
  avatarWrapUnreadSelected: {
    "::after": {
      boxShadow: `0 0 0 2px ${colors.navAssistantSelect}`,
    },
  },
});

export function StatusMark({ info }: { info: ConversationInfo }) {
  if (info.running)
    return (
      <span {...stylex.props(styles.mark)} data-tone="running">
        <Spinner size={12} />
      </span>
    );
  // Setting up looks like running (busy, nothing to do), but says so to screen readers: the row has no text for it.
  if (info.setup === "preparing") return <PreparingMark />;
  const tone =
    info.setup === "failed"
      ? "failed"
      : info.setup === "ready" && (info.unsentMessage || info.unsentFiles?.length)
        ? "unsent"
        : info.unread
          ? "unread"
          : "idle";
  // Idle shows nothing (the slot stays, so titles line up).
  return (
    <span
      {...stylex.props(styles.mark, tone === "unread" && styles.toneUnread, tone === "failed" && styles.toneFailed, tone === "unsent" && styles.toneUnsent)}
      data-tone={tone}
    >
      {tone !== "idle" && <span {...stylex.props(styles.dot)} />}
    </span>
  );
}

/** A session in a mixed list: running or preparing spins as everywhere; otherwise the session mark, with a dot. */
export function SessionGlyph({ info }: { info?: ConversationInfo }) {
  if (info && (info.running || info.setup === "preparing")) return <StatusMark info={info} />;
  const tone = !info
    ? "idle"
    : info.setup === "failed"
      ? "failed"
      : info.setup === "ready" && (info.unsentMessage || info.unsentFiles?.length)
        ? "unsent"
        : info.unread
          ? "unread"
          : "idle";
  return (
    <span {...stylex.props(styles.glyph)} data-tone={tone}>
      <Icon icon={IconConsole} size={15} />
      {tone !== "idle" && (
        <span
          {...stylex.props(
            styles.glyphDot,
            tone === "unread" && styles.glyphUnread,
            tone === "failed" && styles.glyphFailed,
            tone === "unsent" && styles.glyphUnsent,
          )}
        />
      )}
    </span>
  );
}

function PreparingMark() {
  const t = useT();
  return (
    <span {...stylex.props(styles.mark)} data-tone="preparing">
      <Spinner size={12} label={t("nav.preparing")} />
    </span>
  );
}

const DEFAULT_AVATAR_SIZE: AvatarSize = 32;

/** Avatar for Gooko: the Peep Lime mascot by default, in the Avatar frame with an unread badge. */
export function AssistantAvatar({
  src,
  unread,
  selected,
  size = DEFAULT_AVATAR_SIZE,
}: {
  src?: string;
  unread?: boolean;
  selected?: boolean;
  size?: AvatarSize;
}) {
  const own = useGookoIdentity();
  return (
    <span
      {...stylex.props(
        styles.avatarWrap,
        unread && styles.avatarWrapUnread,
        unread && !selected && styles.avatarWrapUnreadRing,
        unread && selected && styles.avatarWrapUnreadSelected,
      )}
      data-unread={unread || undefined}
      aria-hidden="true"
    >
      <Avatar name={own.name} seed="gooko" shape="square" size={size} src={src ?? own.src} aria-hidden="true" />
    </span>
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
  selected,
  size = DEFAULT_AVATAR_SIZE,
}: {
  id: string;
  name: string;
  avatar?: AvatarSpec;
  unread?: boolean;
  selected?: boolean;
  size?: AvatarSize;
}) {
  const src = assistantAvatarSrc({ avatar });
  return (
    <span
      {...stylex.props(
        styles.avatarWrap,
        unread && styles.avatarWrapUnread,
        unread && !selected && styles.avatarWrapUnreadRing,
        unread && selected && styles.avatarWrapUnreadSelected,
      )}
      data-unread={unread || undefined}
      aria-hidden="true"
    >
      <Avatar name={name} seed={id} shape="square" size={size} src={src} aria-hidden="true" />
    </span>
  );
}
