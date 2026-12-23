// The right half of the welcome screen: what Gooko does, as three short scenes in turn. Each is one thing asked and the
// work that comes of it, drawn as itself and not as the app's window: a folder sorted, a file fetched to a phone, two
// documents written. What follows is timed to its cause: folders are counted as the step about them runs, a file comes over
// once it is found. A picture, not controls: hidden from screen readers, and gone in a narrow window.

import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useState } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { Spinner } from "@/components/ui/Spinner";
import { IconArrowUp, IconCheckCircle2, IconFileText, IconFolder1 } from "@/icons/central";
import { DEFAULT_GOOKO } from "../../components/GookoIdentity.tsx";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon, type IconComponent } from "../../icon.tsx";
import { sceneStyles as styles } from "./WelcomeScenes.styles.ts";

const SCENES = [TidyScene, AwayScene, WritingScene];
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

/** `at`: when its files are in it, as the step says so. With the duplicates they make the 128. */
const FOLDERS: readonly { name: PlainMessageKey; count: number; at: number }[] = [
  { name: "onboarding.preview.folderImages", count: 56, at: 2050 },
  { name: "onboarding.preview.folderDocs", count: 41, at: 2210 },
  { name: "onboarding.preview.folderInstallers", count: 17, at: 2340 },
];

function TidyScene() {
  const t = useT();
  return (
    <>
      <Ask at={150}>{t("onboarding.preview.ask")}</Ask>
      <div {...stylex.props(styles.card, styles.arrive, styles.at(650))}>
        <span {...stylex.props(styles.cardHead)}>
          <Face size={22} />
          {t("onboarding.preview.tidyTitle")}
        </span>
        <span {...stylex.props(styles.steps)}>
          <Step doneAt={1700}>{t("onboarding.preview.step1")}</Step>
          <Step at={1620} doneAt={2700}>
            {t("onboarding.preview.step2")}
          </Step>
          <Step at={2620} doneAt={3500}>
            {t("onboarding.preview.step3")}
          </Step>
        </span>
        <span {...stylex.props(styles.folders)}>
          {FOLDERS.map(({ name, count, at }) => (
            <span key={name} {...stylex.props(styles.folder)}>
              <Icon icon={IconFolder1} size={18} className={stylex.props(styles.quiet, styles.flush).className} />
              <span {...stylex.props(styles.folderText)}>
                <span {...stylex.props(styles.folderName)}>{t(name)}</span>
                <span {...stylex.props(styles.count, styles.fadeIn, styles.at(at))}>{count}</span>
              </span>
            </span>
          ))}
        </span>
      </div>
      <Reply at={3800}>{t("onboarding.preview.reply")}</Reply>
    </>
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
              <Icon icon={IconFileText} size={16} />
            </span>
            <span {...stylex.props(styles.fileName)}>{t("onboarding.preview.awayFile")}</span>
          </span>
          <FileRow icon={IconFileText} width={96} />
          <FileRow icon={IconFileText} width={58} />
          <FileRow icon={IconFileText} width={84} />
        </span>
      </div>
      <div {...stylex.props(styles.phone, styles.arrive, styles.at(80))}>
        <span {...stylex.props(styles.phoneScreen)}>
          <span {...stylex.props(styles.phoneHead)}>
            <Face size={28} />
            {DEFAULT_GOOKO.name}
          </span>
          <Ask at={750}>{t("onboarding.preview.awayAsk")}</Ask>
          <Step at={1300} doneAt={2300}>
            {t("onboarding.preview.awayStep")}
          </Step>
          <span {...stylex.props(styles.attachment, styles.comeOver, styles.at(2480))}>
            <Icon icon={IconFileText} size={16} className={stylex.props(styles.quiet).className} />
            {t("onboarding.preview.awayFile")}
          </span>
          <Reply at={3100}>{t("onboarding.preview.awayReply")}</Reply>
          <span {...stylex.props(styles.phoneComposer)}>
            {t("composer.placeholder")}
            <span {...stylex.props(styles.phoneSend)}>
              <Icon icon={IconArrowUp} size={12} />
            </span>
          </span>
        </span>
      </div>
    </div>
  );
}

const FileRow = ({ icon, width }: { icon: IconComponent; width: number }) => (
  <span {...stylex.props(styles.fileRow)}>
    <span {...stylex.props(styles.fileArt)}>
      <Icon icon={icon} size={16} />
    </span>
    <span {...stylex.props(styles.line, styles.wide(`${width}px`))} />
  </span>
);

/** The lines of a page, in percent of its width (0 is a blank one). Each is written as the one before ends, a long one for longer. */
const LINES = [46, 100, 92, 97, 64, 0, 38, 100, 88, 74].map((width, i, all) => {
  const takes = (percent: number) => 70 + percent * 1.5;
  return { width, at: all.slice(0, i).reduce((at, before) => at + takes(before), 1100), ms: takes(width) };
});
/** A row of the sheet comes at once, each a little sooner after the last. */
const ROWS = [0, 340, 640, 900, 1130, 1340, 1530, 1700];

function WritingScene() {
  const t = useT();
  return (
    <>
      <Ask at={150}>{t("onboarding.preview.bothAsk")}</Ask>
      <div {...stylex.props(styles.pair, styles.arrive, styles.at(650))}>
        <Written name={t("onboarding.preview.bothFile1")} doneAt={2950}>
          <span {...stylex.props(styles.page)}>
            {LINES.map(({ width, at, ms }, i) => (
              <span
                key={at}
                {...stylex.props(styles.line, i === 0 && styles.heading, styles.write, styles.at(at), styles.lasts(ms), styles.wide(`${width}%`))}
              />
            ))}
          </span>
        </Written>
        <Written name={t("onboarding.preview.bothFile2")} doneAt={3350}>
          <span {...stylex.props(styles.sheet)}>
            {ROWS.map((at, row) =>
              [0, 1, 2].map((column) => (
                <span key={`${at}-${column}`} {...stylex.props(styles.cell, row === 0 && styles.cellHead, column === 2 && styles.cellLast)}>
                  <span
                    {...stylex.props(
                      styles.line,
                      row === 0 && styles.heading,
                      styles.write,
                      styles.at(1300 + at + column * 40),
                      styles.wide(`${50 + (((row * 3 + column) * 37) % 45)}%`),
                    )}
                  />
                </span>
              )),
            )}
          </span>
        </Written>
      </div>
      <Reply at={3650}>{t("onboarding.preview.bothReply")}</Reply>
    </>
  );
}

function Written({ name, doneAt, children }: { name: string; doneAt: number; children: ReactNode }) {
  return (
    <span {...stylex.props(styles.document)}>
      {children}
      <span {...stylex.props(styles.documentFoot)}>
        <span {...stylex.props(styles.documentName)}>{name}</span>
        <Mark at={doneAt} />
      </span>
    </span>
  );
}

const Face = ({ size }: { size: number }) => <Avatar name={DEFAULT_GOOKO.name} seed="gooko" shape="square" size={size} src={DEFAULT_GOOKO.src} />;

const Ask = ({ at, children }: { at: number; children: ReactNode }) => <span {...stylex.props(styles.ask, styles.send, styles.at(at))}>{children}</span>;

function Reply({ at, children }: { at: number; children: ReactNode }) {
  return <span {...stylex.props(styles.reply, styles.arrive, styles.at(at))}>{children}</span>;
}

/** With no `at` it is there with what holds it. */
function Step({ at, doneAt, children }: { at?: number; doneAt: number; children: ReactNode }) {
  return (
    <span {...stylex.props(styles.step, at !== undefined && styles.arrive, at !== undefined && styles.at(at))}>
      <Mark at={doneAt} />
      {children}
    </span>
  );
}

/** A spinner until `at`, then a check in its place. */
function Mark({ at }: { at: number }) {
  return (
    <span {...stylex.props(styles.mark)}>
      <span {...stylex.props(styles.marked, styles.busy, styles.at(at))}>
        <Spinner size={14} />
      </span>
      <span {...stylex.props(styles.marked, styles.done, styles.at(at))}>
        <Icon icon={IconCheckCircle2} size={16} />
      </span>
    </span>
  );
}
