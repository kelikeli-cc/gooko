// The right half of first-run setup: Gooko's window as it will be. On the welcome screen it plays one example, so a
// new person sees what this is for; during setup it fills in with what is done and what is next. A picture, not
// controls: hidden from screen readers, and gone in a narrow window.

import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { IconArrowUp, IconCheckCircle2, IconFolderAddRight, IconInbox, IconPencil } from "@/icons/central";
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
const EXAMPLE_STEPS: readonly PlainMessageKey[] = ["onboarding.preview.step1", "onboarding.preview.step2", "onboarding.preview.step3"];

export function WorkspacePreview({ state }: { state: PreviewState }) {
  const t = useT();
  const example = state.scene === "example";
  const gooko = (state.scene === "setup" && state.gooko) || DEFAULT_GOOKO;
  const awake = example || state.host === "done";
  return (
    <div inert aria-hidden="true" {...stylex.props(styles.stage)}>
      <p {...stylex.props(styles.caption)}>{t(example ? "onboarding.preview.exampleCaption" : "onboarding.preview.setupCaption")}</p>
      <div {...stylex.props(styles.window)}>
        <div {...stylex.props(styles.sidebar)}>
          <span {...stylex.props(styles.lights)}>
            <span {...stylex.props(styles.light)} />
            <span {...stylex.props(styles.light)} />
            <span {...stylex.props(styles.light)} />
          </span>
          <span {...stylex.props(styles.navRow)}>
            <Icon icon={IconInbox} size={14} />
            {t("nav.inbox")}
          </span>
          <span {...stylex.props(styles.navRow)}>
            <Icon icon={IconPencil} size={14} />
            {t("tasks.new")}
          </span>
          <span {...stylex.props(styles.navTitle)}>{t("nav.assistant")}</span>
          <span {...stylex.props(styles.assistant)}>
            <Avatar name={gooko.name} seed="gooko" shape="square" size={24} src={gooko.src} xstyle={[styles.avatar, !awake && styles.asleep]} />
            <span {...stylex.props(styles.assistantName, !awake && styles.later)}>{gooko.name}</span>
          </span>
          <span {...stylex.props(styles.navTitle)}>{t("nav.projects")}</span>
          <span {...stylex.props(styles.navRow, styles.later)}>
            <Icon icon={IconFolderAddRight} size={14} />
            {t("new.addProject")}
          </span>
        </div>
        <div {...stylex.props(styles.chat)}>
          <span {...stylex.props(styles.header)}>{gooko.name}</span>
          {example ? (
            <div key="example" {...stylex.props(styles.thread)}>
              <span {...stylex.props(styles.bubble, styles.enter)}>{t("onboarding.preview.ask")}</span>
              <span {...stylex.props(styles.work)}>
                {EXAMPLE_STEPS.map((key, i) => (
                  <span key={key} {...stylex.props(styles.item, styles.enter, STEP_DELAYS[i])}>
                    <Icon icon={IconCheckCircle2} size={15} className={stylex.props(styles.done).className} />
                    {t(key)}
                  </span>
                ))}
              </span>
              <span {...stylex.props(styles.reply, styles.enter, styles.delayReply)}>{t("onboarding.preview.reply")}</span>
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
    </div>
  );
}

const STEP_DELAYS = [styles.delay1, styles.delay2, styles.delay3];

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
