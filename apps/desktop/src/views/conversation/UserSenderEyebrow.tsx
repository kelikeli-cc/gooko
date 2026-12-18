// Right-aligned eyebrow badge shown above user-side messages sent by another assistant (e.g. Gooko, Starlight)
// or by Gooko itself (the PR follow-up, a background command that ended).

import * as stylex from "@stylexjs/stylex";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconConsole, IconPullRequest } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import type { QueuedSender } from "../../client.ts";
import { SenderAvatar } from "../../components/SenderAvatar.tsx";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";

const styles = stylex.create({
  eyebrow: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    fontSize: 11.5,
    fontWeight: 500,
    color: colors.muted,
    paddingBlock: 2,
    paddingInline: 4,
    borderRadius: radii.xs,
    userSelect: "none",
  },
  eyebrowBtn: {
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  name: {
    lineHeight: 1.2,
  },
});

export function UserSenderEyebrow({ sender, onSelectConversation }: { sender: QueuedSender; onSelectConversation?: (conversationId: string) => void }) {
  const t = useT();
  if (sender.kind === "system") {
    return (
      <div {...stylex.props(styles.eyebrow)}>
        <Icon icon={sender.id === "jobs" ? IconConsole : IconPullRequest} size={14} />
        <span {...stylex.props(styles.name)}>
          {sender.id === "pr-follow" ? t("chat.fromPrFollow") : sender.id === "jobs" ? t("chat.fromJobs") : sender.name}
        </span>
      </div>
    );
  }
  const avatar = <SenderAvatar sender={sender} size={16} />;
  const label = <span {...stylex.props(styles.name)}>{t("chat.fromAssistant", { name: sender.name })}</span>;

  if (onSelectConversation && sender.conversationId) {
    return (
      <Tooltip content={t("chat.openAssistant", { name: sender.name })} side="top">
        <button type="button" {...stylex.props(styles.eyebrow, styles.eyebrowBtn)} onClick={() => onSelectConversation(sender.conversationId)}>
          {avatar}
          {label}
        </button>
      </Tooltip>
    );
  }
  return (
    <div {...stylex.props(styles.eyebrow)}>
      {avatar}
      {label}
    </div>
  );
}
