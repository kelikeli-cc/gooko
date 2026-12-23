// The right half of first-run setup: Gooko's window as it will be. On the welcome screen it plays a few examples in
// turn, so a new person sees what this is for; during setup it fills in with what is done and what is next. A picture, not
// controls: hidden from screen readers, and gone in a narrow window.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { IconArrowUp, IconCheckCircle2, IconFileText, IconFolder1, IconFolderAddRight, IconInbox, IconPencil } from "@/icons/central";
import { DEFAULT_GOOKO, type GookoIdentityValue } from "../../components/GookoIdentity.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { previewStyles as styles } from "./WorkspacePreview.styles.ts";

export type PreviewProgress = "pending" | "busy" | "done";

export type PreviewState =
  | { readonly scene: "example" }
  | {
      readonly scene: "setup";
      /** The host is another Mac this one pairs with. */
      readonly remote?: boolean;
      readonly host: PreviewProgress;
      readonly account: PreviewProgress;
      /** The provider signed in to, by name. */
      readonly provider?: string;
      /** A model answered: Gooko says hello. */
      readonly ready?: boolean;
      readonly gooko?: GookoIdentityValue;
    };

const HOST_TEXT: Record<"local" | "remote", Record<PreviewProgress, PlainMessageKey>> = {
  local: { pending: "onboarding.preview.hostPending", busy: "onboarding.preview.hostBusy", done: "onboarding.preview.hostDone" },
  remote: { pending: "onboarding.preview.remotePending", busy: "onboarding.preview.remoteBusy", done: "onboarding.preview.remoteDone" },
};
interface Example {
  readonly caption: PlainMessageKey;
  readonly ask: PlainMessageKey;
  readonly steps: readonly PlainMessageKey[];
  readonly file?: PlainMessageKey;
  readonly reply: PlainMessageKey;
}
/** What Gooko does with the computer it lives on, from another device, and with several things at once. */
const EXAMPLES: readonly Example[] = [
  {
    caption: "onboarding.preview.tidyCaption",
    ask: "onboarding.preview.ask",
    steps: ["onboarding.preview.step1", "onboarding.preview.step2", "onboarding.preview.step3"],
    reply: "onboarding.preview.reply",
  },
  {
    caption: "onboarding.preview.awayCaption",
    ask: "onboarding.preview.awayAsk",
    steps: ["onboarding.preview.awayStep"],
    file: "onboarding.preview.awayFile",
    reply: "onboarding.preview.awayReply",
  },
  {
    caption: "onboarding.preview.bothCaption",
    ask: "onboarding.preview.bothAsk",
    steps: ["onboarding.preview.bothStep1", "onboarding.preview.bothStep2"],
    reply: "onboarding.preview.bothReply",
  },
];
/** Time to read one through, then the fade before the next. */
const EXAMPLE_MS = 8_000;
const FADE_MS = 240;

/** The example playing, and whether it is on its way out. Under reduced motion the first one stays. */
function useExample(playing: boolean): { index: number; leaving: boolean } {
  const [index, setIndex] = useState(0);
  const [leaving, setLeaving] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new example starts its own time
  useEffect(() => {
    if (!playing || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const out = setTimeout(() => setLeaving(true), EXAMPLE_MS);
    const next = setTimeout(() => {
      setLeaving(false);
      setIndex((i) => (i + 1) % EXAMPLES.length);
    }, EXAMPLE_MS + FADE_MS);
    return () => {
      clearTimeout(out);
      clearTimeout(next);
      setLeaving(false);
    };
  }, [playing, index]);
  return { index, leaving };
}

export function WorkspacePreview({ state }: { state: PreviewState }) {
  const t = useT();
  const example = state.scene === "example";
  const gooko = (state.scene === "setup" && state.gooko) || DEFAULT_GOOKO;
  const awake = example || state.host === "done";
  const { index, leaving } = useExample(example);
  const shown = EXAMPLES[index]!;
  return (
    <div inert aria-hidden="true" {...stylex.props(styles.stage)}>
      <div {...stylex.props(styles.window)}>
        <div {...stylex.props(styles.sidebar)}>
          <span {...stylex.props(styles.lights)}>
            <span {...stylex.props(styles.light)} />
            <span {...stylex.props(styles.light)} />
            <span {...stylex.props(styles.light)} />
          </span>
          <span {...stylex.props(styles.navRow)}>
            <span {...stylex.props(styles.slot)}>
              <Icon icon={IconInbox} size={15} />
            </span>
            {t("nav.inbox")}
          </span>
          <span {...stylex.props(styles.navRow)}>
            <span {...stylex.props(styles.slot)}>
              <Icon icon={IconPencil} size={15} />
            </span>
            {t("tasks.new")}
          </span>
          <span {...stylex.props(styles.navTitle)}>{t("nav.assistant")}</span>
          <span {...stylex.props(styles.assistant)}>
            <Avatar name={gooko.name} seed="gooko" shape="square" size={20} src={gooko.src} xstyle={[styles.avatar, !awake && styles.asleep]} />
            <span {...stylex.props(styles.assistantName, !awake && styles.later)}>{gooko.name}</span>
          </span>
          <span {...stylex.props(styles.navTitle)}>{t("nav.projects")}</span>
          <span {...stylex.props(styles.navRow, !example && styles.later)}>
            <span {...stylex.props(styles.slot)}>
              <Icon icon={example ? IconFolder1 : IconFolderAddRight} size={15} />
            </span>
            {t(example ? "onboarding.preview.project" : "new.addProject")}
          </span>
        </div>
        <div {...stylex.props(styles.chat)}>
          <span {...stylex.props(styles.header)}>{gooko.name}</span>
          {example ? (
            <div key={shown.ask} {...stylex.props(styles.thread, styles.fades, leaving && styles.gone)}>
              <span {...stylex.props(styles.bubble, styles.enter)}>{t(shown.ask)}</span>
              <span {...stylex.props(styles.work)}>
                {shown.steps.map((key, i) => (
                  <span key={key} {...stylex.props(styles.item, styles.enter, STEP_DELAYS[i])}>
                    <Icon icon={IconCheckCircle2} size={15} className={stylex.props(styles.done).className} />
                    {t(key)}
                  </span>
                ))}
              </span>
              {shown.file && (
                <span {...stylex.props(styles.file, styles.enter, styles.delay2)}>
                  <Icon icon={IconFileText} size={16} className={stylex.props(styles.fileIcon).className} />
                  {t(shown.file)}
                </span>
              )}
              <span {...stylex.props(styles.reply, styles.enter, REPLY_DELAYS[shown.steps.length - 1])}>{t(shown.reply)}</span>
            </div>
          ) : (
            <div key="setup" {...stylex.props(styles.thread)}>
              <span {...stylex.props(styles.timeline)}>
                <Milestone progress={state.host}>{t(HOST_TEXT[state.remote ? "remote" : "local"][state.host])}</Milestone>
                <Milestone progress={state.account}>
                  {state.account === "pending" || !state.provider
                    ? t("onboarding.preview.accountPending")
                    : t(state.account === "busy" ? "onboarding.preview.accountBusy" : "onboarding.preview.accountDone", { name: state.provider })}
                </Milestone>
                <Milestone progress={state.ready ? "done" : "pending"}>
                  {state.ready ? t("setup.readyTitle", { name: gooko.name }) : t("onboarding.preview.chatPending")}
                </Milestone>
              </span>
              {state.ready && (
                <span {...stylex.props(styles.hello, styles.enter, styles.delay1)}>
                  <Avatar name={gooko.name} seed="gooko" shape="square" size={24} src={gooko.src} />
                  <span {...stylex.props(styles.reply)}>{t("onboarding.preview.hello", { name: gooko.name })}</span>
                </span>
              )}
            </div>
          )}
          <span {...stylex.props(styles.composer)}>
            {t("composer.placeholder")}
            <span {...stylex.props(styles.send, (example || state.ready) && styles.sendReady)}>
              <Icon icon={IconArrowUp} size={13} />
            </span>
          </span>
        </div>
      </div>
      <p key={example ? shown.caption : "setup"} {...stylex.props(styles.caption, styles.fades, styles.captionIn, leaving && styles.gone)}>
        {t(example ? shown.caption : "onboarding.preview.setupCaption")}
      </p>
    </div>
  );
}

const STEP_DELAYS = [styles.delay1, styles.delay2, styles.delay3];
/** The reply comes after the last step, or the file: one, two or three steps. */
const REPLY_DELAYS = [styles.delay3, styles.delay3, styles.delayReply];

function Milestone({ progress, children }: { progress: PreviewProgress; children: ReactNode }) {
  return (
    <span {...stylex.props(styles.item, progress === "pending" && styles.later)}>
      {progress === "done" ? (
        <Icon icon={IconCheckCircle2} size={15} className={stylex.props(styles.done, styles.pop).className} />
      ) : (
        <span {...stylex.props(styles.ring, progress === "busy" && styles.ringBusy)} />
      )}
      {children}
    </span>
  );
}
