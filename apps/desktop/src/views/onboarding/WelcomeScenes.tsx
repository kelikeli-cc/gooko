// The right half of the welcome screen: what Gooko does, as three short scenes in turn. Each is one thing asked and the
// work that comes of it, drawn as itself and not as the app's window: two tasks at once, a document on the computer summed
// up on the phone, and what it looks after by itself every night. What they have in common is that nobody is asked along
// the way: a test that fails is put right and run again, a problem found at night is fixed by the morning. They need
// nothing set up but an account. What follows is timed to its cause: a card is done once its last step is, a file comes
// over once it is found. A picture, not controls: hidden from screen readers, and
// gone in a narrow window.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { Spinner } from "@/components/ui/Spinner";
import type { XStyle } from "@/components/ui/sx";
import { IconArrowUp, IconCheckCircle2, IconCircleX, IconClock, IconFileText, IconFolder1 } from "@/icons/central";
import { DEFAULT_GOOKO } from "../../components/GookoIdentity.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon, type IconComponent } from "../../icon.tsx";
import { sceneStyles as styles } from "./WelcomeScenes.styles.ts";

const SCENES = [TogetherScene, AwayScene, NightScene];

/**
 * A scene's last animation is its own way out, and the next one follows it: the time is the animations' own, so a hidden
 * window, which holds them, holds the scene too. Under reduced motion there is none, and the first scene stays, finished.
 */
export function WelcomeScenes() {
  const [index, setIndex] = useState(0);
  const Scene = SCENES[index]!;
  return (
    <div inert aria-hidden="true" {...stylex.props(styles.stage)}>
      <div
        key={index}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) setIndex((i) => (i + 1) % SCENES.length);
        }}
        {...stylex.props(styles.scene)}
      >
        <Scene />
      </div>
    </div>
  );
}

function TogetherScene() {
  const t = useT();
  return (
    <>
      <Ask at={150}>{t("onboarding.preview.togetherAsk")}</Ask>
      <div {...stylex.props(styles.pair, styles.arrive, styles.at(650))}>
        <Task
          title={t("onboarding.preview.loginTitle")}
          steps={[
            { key: "onboarding.preview.loginStep1", doneAt: 1400 },
            { key: "onboarding.preview.testStep", doneAt: 2250, failed: "onboarding.preview.testFailed" },
            { key: "onboarding.preview.testAgain", doneAt: 4000 },
          ]}
        />
        <Task
          title={t("onboarding.preview.darkTitle")}
          steps={[
            { key: "onboarding.preview.darkStep1", doneAt: 1700 },
            { key: "onboarding.preview.darkStep2", doneAt: 2500 },
            { key: "onboarding.preview.testStep", doneAt: 3250 },
          ]}
        />
      </div>
      <Reply at={4450}>{t("onboarding.preview.togetherReply")}</Reply>
    </>
  );
}

/** `failed`: what the step says instead once it ended badly; the next one puts it right. */
interface TaskStep {
  readonly key: PlainMessageKey;
  readonly doneAt: number;
  readonly failed?: PlainMessageKey;
}

/** One of the tasks: a step comes as the one before it ends; one that failed is seen for a moment first. */
function Task({ title, steps }: { title: string; steps: readonly TaskStep[] }) {
  const t = useT();
  const over = steps.at(-1)!.doneAt + 150;
  return (
    <span {...stylex.props(styles.task)}>
      <span {...stylex.props(styles.taskBody)}>
        <span {...stylex.props(styles.taskTitle)}>{title}</span>
        {steps.map(({ key, doneAt, failed }, i) => {
          const before = steps[i - 1];
          return (
            <Step key={key} at={before && before.doneAt + (before.failed ? 350 : -80)} doneAt={doneAt} failed={failed && t(failed)}>
              {t(key)}
            </Step>
          );
        })}
      </span>
      <span {...stylex.props(styles.taskFoot)}>
        <span {...stylex.props(styles.status, styles.busy, styles.at(over))}>{t("onboarding.preview.working")}</span>
        <span {...stylex.props(styles.status, styles.over, styles.fadeIn, styles.at(over + 90))}>{t("onboarding.preview.finished")}</span>
      </span>
    </span>
  );
}

function AwayScene() {
  const t = useT();
  return (
    <div {...stylex.props(styles.away, styles.fadeIn, styles.asOne)}>
      <div {...stylex.props(styles.desktop, styles.settle)}>
        <span {...stylex.props(styles.desktopHead)}>
          <span {...stylex.props(styles.lights)}>
            <span {...stylex.props(styles.light)} />
            <span {...stylex.props(styles.light)} />
            <span {...stylex.props(styles.light)} />
          </span>
          {t("onboarding.preview.desktop")}
        </span>
        <span {...stylex.props(styles.files)}>
          <FileRow icon={IconFolder1} width={72} />
          <span {...stylex.props(styles.fileRow)}>
            <span {...stylex.props(styles.found, styles.fadeIn, styles.at(1700))} />
            <span {...stylex.props(styles.fileArt)}>
              <Icon icon={IconFileText} size={15} />
            </span>
            <span {...stylex.props(styles.fileName)}>{t("onboarding.preview.awayFile")}</span>
          </span>
          <FileRow icon={IconFileText} width={96} />
          <FileRow icon={IconFileText} width={58} />
          <FileRow icon={IconFileText} width={84} />
        </span>
      </div>
      <div {...stylex.props(styles.phone, styles.settle, styles.near)}>
        <span {...stylex.props(styles.phoneHead)}>
          <Face size={28} />
          {DEFAULT_GOOKO.name}
        </span>
        <Ask at={750} xstyle={styles.phoneAsk}>
          {t("onboarding.preview.awayAsk")}
        </Ask>
        <span {...stylex.props(styles.phoneStep)}>
          <Step at={1300} doneAt={2300}>
            {t("onboarding.preview.awayStep")}
          </Step>
          <span {...stylex.props(styles.attachment, styles.comeOver, styles.at(2480))}>
            <span {...stylex.props(styles.attachmentName)}>
              {t("onboarding.preview.awayFile")}
              <span {...stylex.props(styles.mark, styles.quiet)}>
                <Icon icon={IconFileText} size={15} />
              </span>
            </span>
            <Points of={["onboarding.preview.point1", "onboarding.preview.point2", "onboarding.preview.point3"]} />
          </span>
        </span>
        <Reply at={3100}>{t("onboarding.preview.awayReply")}</Reply>
        <span {...stylex.props(styles.phoneComposer)}>
          {t("composer.placeholder")}
          <span {...stylex.props(styles.phoneSend)}>
            <Icon icon={IconArrowUp} size={12} />
          </span>
        </span>
      </div>
    </div>
  );
}

const FileRow = ({ icon, width }: { icon: IconComponent; width: number }) => (
  <span {...stylex.props(styles.fileRow)}>
    <span {...stylex.props(styles.fileArt)}>
      <Icon icon={icon} size={15} />
    </span>
    <span {...stylex.props(styles.line, styles.wide(`${width}px`))} />
  </span>
);

function NightScene() {
  const t = useT();
  return (
    <>
      <Ask at={150}>{t("onboarding.preview.nightAsk")}</Ask>
      <div {...stylex.props(styles.card, styles.arrive, styles.at(650))}>
        <span {...stylex.props(styles.cardHead)}>
          {t("onboarding.preview.nightTitle")}
          <span {...stylex.props(styles.when)}>
            <Icon icon={IconClock} size={14} />
            {t("onboarding.preview.nightTime")}
          </span>
        </span>
        <Step doneAt={1500}>{t("onboarding.preview.nightStep")}</Step>
        <span {...stylex.props(styles.list, styles.arrive, styles.at(1650))}>
          <Problem fixedAt={2600}>{t("onboarding.preview.problem1")}</Problem>
          <Problem fixedAt={3250}>{t("onboarding.preview.problem2")}</Problem>
        </span>
        <Step at={3350} doneAt={4150}>
          {t("onboarding.preview.nightTest")}
        </Step>
      </div>
      <Reply at={4600}>{t("onboarding.preview.nightReply")}</Reply>
    </>
  );
}

/** Something it found, and what became of it. */
function Problem({ fixedAt, children }: { fixedAt: number; children: ReactNode }) {
  const t = useT();
  return (
    <span {...stylex.props(styles.problem)}>
      {children}
      <span {...stylex.props(styles.outcome)}>
        <span {...stylex.props(styles.status, styles.busy, styles.at(fixedAt))}>{t("onboarding.preview.fixing")}</span>
        <span {...stylex.props(styles.status, styles.over, styles.fadeIn, styles.at(fixedAt + 90))}>{t("onboarding.preview.fixed")}</span>
      </span>
    </span>
  );
}

/** Three short lines; they come with what holds them. */
function Points({ of }: { of: readonly [PlainMessageKey, PlainMessageKey, PlainMessageKey] }) {
  const t = useT();
  return of.map((key) => (
    <span key={key} {...stylex.props(styles.point)}>
      {t(key)}
    </span>
  ));
}

const Face = ({ size }: { size: number }) => <Avatar name={DEFAULT_GOOKO.name} seed="gooko" shape="square" size={size} src={DEFAULT_GOOKO.src} />;

const Ask = ({ at, xstyle, children }: { at: number; xstyle?: XStyle; children: ReactNode }) => (
  <span {...stylex.props(styles.ask, xstyle, styles.send, styles.at(at))}>{children}</span>
);

function Reply({ at, children }: { at: number; children: ReactNode }) {
  return <span {...stylex.props(styles.reply, styles.arrive, styles.at(at))}>{children}</span>;
}

/** With no `at` it is there with what holds it. `failed`: how it ended, where that was badly. */
function Step({ at, doneAt, failed, children }: { at?: number; doneAt: number; failed?: string; children: ReactNode }) {
  return (
    <span {...stylex.props(styles.step, at !== undefined && styles.arrive, at !== undefined && styles.at(at))}>
      <Mark at={doneAt} failed={failed !== undefined} />
      {failed === undefined ? (
        children
      ) : (
        <span {...stylex.props(styles.turn)}>
          <span {...stylex.props(styles.status, styles.busy, styles.at(doneAt))}>{children}</span>
          <span {...stylex.props(styles.status, styles.strong, styles.fadeIn, styles.at(doneAt + 90))}>{failed}</span>
        </span>
      )}
    </span>
  );
}

/** A spinner until `at`, then how it ended in its place. */
function Mark({ at, failed }: { at: number; failed: boolean }) {
  return (
    <span {...stylex.props(styles.mark, styles.flush)}>
      <span {...stylex.props(styles.marked, styles.busy, styles.at(at))}>
        <Spinner size={14} />
      </span>
      <span {...stylex.props(styles.marked, styles.done, failed && styles.failed, styles.at(at))}>
        <Icon icon={failed ? IconCircleX : IconCheckCircle2} size={15} />
      </span>
    </span>
  );
}
