// The line under an assistant turn that says how it ended when that matters: stopped, cut off, failed, or waiting
// for the owner to do something (the to-do its last message ended with), or the one or two quick replies the turn
// offered (`Dock.next`; a tap sends the label as the owner's message). Replies stand in for the to-do line: the reply
// above already asks, the buttons answer, and the to-do still marks the task as waiting on the owner. The first reply
// is the one the agent recommends: a solid button, the other an outlined one. Only the latest turn says "send a message".
// A failure says what went wrong in plain words (src/shared/model-error.ts); what the provider said is one click away, behind the
// same trailing chevron as the conversation's other quiet lines. A network failure offers the owner the proxy setting,
// a sign-in failure the model sign-ins.
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { IconChevronRightMedium } from "@/icons/central";
import { turnHeadMarker } from "@/theme/markers.stylex";
import { colors, layout, radii, typography } from "@/theme/tokens.stylex";
import type { ModelErrorKind } from "../../../../src/protocol.ts";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import type { TurnStop } from "../turnFolding.ts";

const ERROR_I18N_KEY: Record<ModelErrorKind, "quota" | "tooLong" | "rateLimit" | "overloaded" | "auth" | "timeout" | "network" | "server" | "rejected"> = {
  quota: "quota",
  context_length: "tooLong",
  rate_limit: "rateLimit",
  overloaded: "overloaded",
  auth: "auth",
  timeout: "timeout",
  network: "network",
  server: "server",
  rejected: "rejected",
};

export function TurnEndLine({
  stop,
  todo,
  latest,
  replies,
  onReply,
  hasProcess = false,
  onOpenSettings,
}: {
  stop?: TurnStop;
  todo?: string;
  latest: boolean;
  /** The quick replies the turn offers while a tap still answers it (`Dock.next`); the latest turn only. */
  replies?: readonly string[];
  /** Sends a reply's label; resolves false when it was not sent, which makes the buttons usable again. */
  onReply?: (label: string) => Promise<boolean>;
  /** True when the turn has a visible TurnProcess header that already carries historical stopped/cut/truncated labels. */
  hasProcess?: boolean;
  /** The owner's way to the proxy setting or the sign-ins; none for a member. */
  onOpenSettings?: (section: "general" | "models") => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // The offer a reply was sent for: a later offer (a new `Dock.next`) is a new list, open again.
  const [sentFor, setSentFor] = useState<readonly string[]>();
  let text: string | undefined;
  let details: string | undefined;
  let network = false;
  let auth = false;
  if (stop?.kind === "error") {
    if (stop.errorKind) {
      const i18nKey = ERROR_I18N_KEY[stop.errorKind];
      const title = t(`chat.modelError.${i18nKey}`);
      text = latest ? t("chat.modelErrorLine", { title, hint: t(`chat.modelErrorHint.${i18nKey}`) }) : title;
      details = stop.raw;
      network = latest && (stop.errorKind === "network" || stop.errorKind === "timeout");
      auth = latest && stop.errorKind === "auth";
    } else {
      const rawMessage = stop.message.replace(/[.。]+$/, "").trim();
      const message = rawMessage || t("chat.error");
      text = latest ? t("chat.resumeAfterError", { message }) : message;
      if (stop.raw && stop.raw !== stop.message) details = stop.raw;
    }
  } else if (stop?.kind === "aborted" && stop.leakedToolCall) {
    text = t(latest ? "chat.resumeLeakedToolCall" : "chat.leakedToolCall");
  } else if (stop && latest) {
    text = stop.kind === "aborted" ? t("chat.resumeStopped") : stop.kind === "length" ? t("chat.resumeTruncated") : t("chat.resumeCut");
  } else if (stop && !hasProcess) {
    text = stop.kind === "aborted" ? t("chat.stoppedShort") : stop.kind === "length" ? t("chat.truncatedShort") : t("chat.cutShort");
  }
  const offered = !stop && latest && onReply && replies?.length ? replies : undefined;
  if (!stop && latest && todo && !offered) text = t("chat.ownerTodo", { todo });
  if (!text && !offered) return null;
  const reply = (label: string) => {
    setSentFor(replies);
    void onReply?.(label).then((ok) => !ok && setSentFor(undefined));
  };
  if (offered) {
    return (
      <div {...stylex.props(styles.wrap, styles.replies)}>
        {offered.map((label, i) => (
          <Button
            key={label}
            size="sm"
            variant={i === 0 ? "primary" : "ghost"}
            xstyle={i === 0 ? undefined : styles.outline}
            disabled={sentFor === replies}
            onClick={() => reply(label)}
          >
            {label}
          </Button>
        ))}
      </div>
    );
  }
  const body = (
    <>
      <span {...stylex.props(styles.dot, stop?.kind === "error" && styles.dotError)} aria-hidden="true" />
      <span {...stylex.props(styles.text)}>
        {text}
        {details && <Icon icon={IconChevronRightMedium} size={12} className={stylex.props(styles.chevron, open && styles.chevronOpen).className} />}
      </span>
    </>
  );
  return (
    <div {...stylex.props(styles.wrap)}>
      {details ? (
        <button type="button" {...stylex.props(styles.line, styles.lineButton, turnHeadMarker)} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {body}
        </button>
      ) : (
        <div {...stylex.props(styles.line)} role="status">
          {body}
        </div>
      )}
      {details && open && <div {...stylex.props(styles.details)}>{details}</div>}
      {network && onOpenSettings && (
        <button type="button" {...stylex.props(styles.link)} onClick={() => onOpenSettings("general")}>
          {t("chat.checkProxy")}
        </button>
      )}
      {auth && onOpenSettings && (
        <button type="button" {...stylex.props(styles.link)} onClick={() => onOpenSettings("models")}>
          {t("chat.signInAgain")}
        </button>
      )}
    </div>
  );
}

const styles = stylex.create({
  wrap: {
    marginTop: 6,
  },
  line: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    fontSize: 13,
    lineHeight: 1.6,
    color: colors.text,
  },
  dot: {
    flexShrink: 0,
    width: 7,
    height: 7,
    borderRadius: radii.pill,
    backgroundColor: colors.warn,
    transform: "translateY(-1px)",
  },
  dotError: {
    backgroundColor: colors.danger,
  },
  // Under the reply, flush with its text; the second takes the next line when both do not fit.
  replies: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
  },
  // The reply the agent does not recommend: a ghost button with a hairline edge, so it still reads as a button.
  outline: {
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.line, ":hover:not(:disabled)": colors.lineStrong },
  },
  text: {
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  lineButton: {
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "start",
    fontFamily: "inherit",
  },
  chevron: {
    display: "inline-block",
    marginLeft: 5,
    verticalAlign: "-1px",
    color: {
      default: colors.faint,
      [stylex.when.ancestor(":hover", turnHeadMarker)]: colors.muted,
    },
    transitionProperty: "rotate, color",
    transitionDuration: "200ms, 140ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  chevronOpen: {
    rotate: "90deg",
  },
  link: {
    marginTop: 2,
    marginLeft: 15,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    fontFamily: "inherit",
    fontSize: 12.5,
    color: {
      default: colors.muted,
      ":hover": colors.text,
    },
    textDecoration: "underline",
    textUnderlineOffset: 2,
  },
  // What the provider said, as it said it: selectable for a bug report, out of the way otherwise.
  details: {
    marginTop: 4,
    marginLeft: 15,
    fontFamily: typography.mono,
    fontSize: 11.5,
    lineHeight: 1.55,
    color: colors.muted,
    overflowWrap: "anywhere",
    whiteSpace: "pre-wrap",
    userSelect: "text",
  },
});
