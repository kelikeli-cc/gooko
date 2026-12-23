// The right half of the welcome screen: what Gooko does, as three short scenes in turn. Each is one thing asked and the
// work that comes of it, drawn as itself and not as the app's window: two tasks at once, a document on the computer summed
// up on the phone, and what runs by itself every morning. They need nothing set up but an account, and are told as one
// story: what the first scene did is in the last one's list. What follows is timed to its cause: a card waits for a yes
// once its last step is done, a file comes over once it is found. A picture, not controls: hidden from screen readers, and
// gone in a narrow window.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { Spinner } from "@/components/ui/Spinner";
import { IconArrowUp, IconCheckCircle2, IconClock, IconFileText, IconFolder1 } from "@/icons/central";
import { DEFAULT_GOOKO } from "../../components/GookoIdentity.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon, type IconComponent } from "../../icon.tsx";
import { sceneStyles as styles } from "./WelcomeScenes.styles.ts";

const SCENES = [TogetherScene, AwayScene, DailyScene];
/** Time to watch one through and read it, then the fade before the next. */
const SCENE_MS = 8_000;
const FADE_MS = 240;

/** The scene playing, and whether it is on its way out. Under reduced motion the first one stays, finished. */
function useScene(): { index: number; leaving: boolean } {
  const [index, setIndex] = useState(0);
  const [leaving, setLeaving] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new scene starts its own time
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const out = setTimeout(() => setLeaving(true), SCENE_MS);
    const next = setTimeout(() => {
      setLeaving(false);
      setIndex((i) => (i + 1) % SCENES.length);
    }, SCENE_MS + FADE_MS);
    return () => {
      clearTimeout(out);
      clearTimeout(next);
    };
  }, [index]);
  return { index, leaving };
}

export function WelcomeScenes() {
  const { index, leaving } = useScene();
  const Scene = SCENES[index]!;
  return (
    <div inert aria-hidden="true" {...stylex.props(styles.stage)}>
      <div key={index} {...stylex.props(styles.scene, leaving && styles.gone)}>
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
            { key: "onboarding.preview.loginStep1", doneAt: 1500 },
            { key: "onboarding.preview.loginStep2", doneAt: 2400 },
            { key: "onboarding.preview.testStep", doneAt: 3000 },
          ]}
        />
        <Task
          title={t("onboarding.preview.darkTitle")}
          steps={[
            { key: "onboarding.preview.darkStep1", doneAt: 1950 },
            { key: "onboarding.preview.darkStep2", doneAt: 2800 },
            { key: "onboarding.preview.testStep", doneAt: 3500 },
          ]}
        />
      </div>
      <Reply at={3950}>{t("onboarding.preview.togetherReply")}</Reply>
    </>
  );
}

/** One of the tasks: a step comes as the one before it ends, and after the last the card waits for the person. */
function Task({ title, steps }: { title: string; steps: readonly { key: PlainMessageKey; doneAt: number }[] }) {
  const t = useT();
  const over = steps.at(-1)!.doneAt + 150;
  return (
    <span {...stylex.props(styles.task)}>
      <span {...stylex.props(styles.taskBody)}>
        <span {...stylex.props(styles.taskTitle)}>{title}</span>
        {steps.map(({ key, doneAt }, i) => (
          <Step key={key} at={i > 0 ? steps[i - 1]!.doneAt - 80 : undefined} doneAt={doneAt}>
            {t(key)}
          </Step>
        ))}
      </span>
      <span {...stylex.props(styles.taskFoot)}>
        <span {...stylex.props(styles.status, styles.busy, styles.at(over))}>
          <span {...stylex.props(styles.mark, styles.flush)}>
            <span {...stylex.props(styles.statusDot)} />
          </span>
          {t("onboarding.preview.working")}
        </span>
        <span {...stylex.props(styles.status, styles.waiting, styles.fadeIn, styles.at(over))}>
          <span {...stylex.props(styles.mark, styles.flush)}>
            <span {...stylex.props(styles.statusDot, styles.warn)} />
          </span>
          {t("onboarding.preview.review")}
        </span>
      </span>
    </span>
  );
}

function AwayScene() {
  const t = useT();
  return (
    <div {...stylex.props(styles.away)}>
      <div {...stylex.props(styles.desktop, styles.fadeIn, styles.at(0))}>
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
            <span {...stylex.props(styles.found, styles.fadeIn, styles.at(2300))} />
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
      <div {...stylex.props(styles.phone, styles.arrive, styles.at(80))}>
        <span {...stylex.props(styles.phoneHead)}>
          <Face size={28} />
          {DEFAULT_GOOKO.name}
        </span>
        <Ask at={750}>{t("onboarding.preview.awayAsk")}</Ask>
        <Step at={1300} doneAt={2300}>
          {t("onboarding.preview.awayStep")}
        </Step>
        <span {...stylex.props(styles.attachment, styles.comeOver, styles.at(2480))}>
          <span {...stylex.props(styles.attachmentName)}>
            <span {...stylex.props(styles.mark, styles.quiet)}>
              <Icon icon={IconFileText} size={15} />
            </span>
            {t("onboarding.preview.awayFile")}
          </span>
          <Points of={["onboarding.preview.point1", "onboarding.preview.point2", "onboarding.preview.point3"]} at={2800} />
        </span>
        <Reply at={3600}>{t("onboarding.preview.awayReply")}</Reply>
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

function DailyScene() {
  const t = useT();
  return (
    <>
      <Ask at={150}>{t("onboarding.preview.dailyAsk")}</Ask>
      <div {...stylex.props(styles.card, styles.arrive, styles.at(650))}>
        <span {...stylex.props(styles.cardHead)}>
          <Face size={22} />
          {t("onboarding.preview.dailyTitle")}
          <span {...stylex.props(styles.when)}>
            <Icon icon={IconClock} size={14} />
            {t("onboarding.preview.dailyTime")}
          </span>
        </span>
        <Step underFace doneAt={1800}>
          {t("onboarding.preview.dailyStep")}
        </Step>
        <span {...stylex.props(styles.list, styles.fadeIn, styles.at(1950))}>
          <Points underFace of={["onboarding.preview.change1", "onboarding.preview.change2", "onboarding.preview.change3"]} at={2000} />
        </span>
      </div>
      <Reply at={2900}>{t("onboarding.preview.dailyReply")}</Reply>
    </>
  );
}

/** Three short lines, each a little sooner after the last. */
function Points({ of, at, underFace }: { of: readonly [PlainMessageKey, PlainMessageKey, PlainMessageKey]; at: number; underFace?: boolean }) {
  const t = useT();
  return of.map((key, i) => (
    <span key={key} {...stylex.props(styles.point, styles.arrive, styles.at(at + [0, 180, 320][i]!))}>
      <span {...stylex.props(styles.mark, underFace && styles.underFace)}>
        <span {...stylex.props(styles.dot)} />
      </span>
      {t(key)}
    </span>
  ));
}

const Face = ({ size }: { size: number }) => <Avatar name={DEFAULT_GOOKO.name} seed="gooko" shape="square" size={size} src={DEFAULT_GOOKO.src} />;

const Ask = ({ at, children }: { at: number; children: ReactNode }) => <span {...stylex.props(styles.ask, styles.send, styles.at(at))}>{children}</span>;

function Reply({ at, children }: { at: number; children: ReactNode }) {
  return <span {...stylex.props(styles.reply, styles.arrive, styles.at(at))}>{children}</span>;
}

/** With no `at` it is there with what holds it. */
function Step({ at, doneAt, underFace, children }: { at?: number; doneAt: number; underFace?: boolean; children: ReactNode }) {
  return (
    <span {...stylex.props(styles.step, at !== undefined && styles.arrive, at !== undefined && styles.at(at))}>
      <Mark at={doneAt} underFace={underFace} />
      {children}
    </span>
  );
}

/** A spinner until `at`, then a check in its place. */
function Mark({ at, underFace }: { at: number; underFace?: boolean }) {
  return (
    <span {...stylex.props(styles.mark, underFace ? styles.underFace : styles.flush)}>
      <span {...stylex.props(styles.marked, styles.busy, styles.at(at))}>
        <Spinner size={14} />
      </span>
      <span {...stylex.props(styles.marked, styles.done, styles.at(at))}>
        <Icon icon={IconCheckCircle2} size={15} />
      </span>
    </span>
  );
}
