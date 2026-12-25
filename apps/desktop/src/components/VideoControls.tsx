// The video player's one bar: play, the time line, speed, sound, full screen, then what can be done with the file.
import { Slider } from "@base-ui/react/slider";
import * as stylex from "@stylexjs/stylex";
import { type PointerEvent as ReactPointerEvent, useRef, useState } from "react";
import { DropdownMenu, type MenuItem } from "@/components/ui/Menu";
import { sx } from "@/components/ui/sx";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconArrowDownWall, IconExpand45, IconMinimize45, IconPause, IconPlay, IconVolume, IconVolumeOff } from "@/icons/central";
import { formatClock } from "../format.ts";
import { useT } from "../i18n.ts";
import { overlay, radii } from "../theme/tokens.stylex.ts";
import { lightboxStyles } from "./ImageLightbox.styles.ts";
import { BarButton, BarMore } from "./ViewerBar.tsx";
import { clockAt, holdStill, PLAYBACK_RATES, togglePlay, useVideoTime, type VideoState } from "./videoPlayback.ts";

export interface VideoControlsProps {
  /** Null when it cannot be played here: then only the file's own actions are left. */
  readonly video: HTMLVideoElement | null;
  readonly state: VideoState;
  /** False once the bar has faded out. */
  readonly shown: boolean;
  readonly fullScreen: boolean;
  readonly onToggleFullScreen: () => void;
  readonly onDownload: () => void;
  readonly moreItems: () => MenuItem[];
  readonly onMenuOpenChange: (open: boolean) => void;
}

export function VideoControls({ video, state, shown, fullScreen, onToggleFullScreen, onDownload, moreItems, onMenuOpenChange }: VideoControlsProps) {
  const t = useT();
  return (
    <div {...stylex.props(lightboxStyles.bar, video && styles.bar)}>
      {video && (
        <>
          <BarButton
            icon={state.paused ? IconPlay : IconPause}
            label={state.paused ? t("media.play") : t("media.pause")}
            shortcut="Space"
            onClick={() => togglePlay(video)}
          />
          <TimeLine video={video} state={state} shown={shown} />
          <DropdownMenu
            align="end"
            side="top"
            aria-label={t("media.speed")}
            items={PLAYBACK_RATES.map((rate) => ({
              label: `${rate}×`,
              checked: state.rate === rate,
              onSelect: () => {
                video.playbackRate = rate;
              },
            }))}
            onOpenChange={onMenuOpenChange}
            trigger={({ triggerProps }) => (
              <Tooltip content={t("media.speed")} side="top">
                <button {...triggerProps} type="button" {...stylex.props(lightboxStyles.pct, styles.rate)} aria-label={`${t("media.speed")} ${state.rate}×`}>
                  {state.rate}×
                </button>
              </Tooltip>
            )}
          />
          {state.sound ? (
            <BarButton
              icon={state.muted ? IconVolumeOff : IconVolume}
              label={state.muted ? t("media.unmute") : t("media.mute")}
              shortcut="M"
              onClick={() => {
                video.muted = !video.muted;
              }}
            />
          ) : (
            <BarButton icon={IconVolumeOff} label={t("media.noSound")} disabled />
          )}
          <BarButton
            icon={fullScreen ? IconMinimize45 : IconExpand45}
            label={fullScreen ? t("media.exitFullScreen") : t("media.fullScreen")}
            shortcut="F"
            onClick={onToggleFullScreen}
          />
          <span {...stylex.props(lightboxStyles.sep)} aria-hidden="true" />
        </>
      )}
      <BarButton icon={IconArrowDownWall} label={t("media.downloadVideo")} onClick={onDownload} />
      <BarMore items={moreItems()} onOpenChange={onMenuOpenChange} />
    </div>
  );
}

/** Where it is, the line to drag, and how long it is. Pointing at the line shows the time there. */
function TimeLine({ video, state: { paused, duration, loaded }, shown }: { video: HTMLVideoElement; state: VideoState; shown: boolean }) {
  const t = useT();
  const time = useVideoTime(video, shown && !paused);
  /** While the line is dragged: lets the video go on. */
  const release = useRef<(() => void) | null>(null);
  /** 0 to 1 along the line, while the pointer is on it. */
  const [pointed, setPointed] = useState<number | null>(null);
  const point = (e: ReactPointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setPointed(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)));
  };
  const length = formatClock(duration * 1000);
  return (
    <>
      <span {...stylex.props(styles.time, styles.timeNow)} aria-hidden="true">
        {clockAt(time)}
      </span>
      <Slider.Root
        value={Math.min(time, duration)}
        min={0}
        max={duration || 1}
        step={0.01}
        disabled={!duration}
        onValueChange={(value) => {
          release.current ??= holdStill(video);
          video.currentTime = value;
        }}
        onValueCommitted={() => {
          release.current?.();
          release.current = null;
        }}
        className={sx(styles.slider)}
      >
        <Slider.Control className={sx(styles.control)} onPointerMove={point} onPointerLeave={() => setPointed(null)}>
          <Slider.Track className={sx(styles.track)}>
            <span {...stylex.props(styles.loaded)} style={{ transform: `scaleX(${duration ? loaded / duration : 0})` }} />
            <Slider.Indicator className={sx(styles.played)} />
            <Slider.Thumb
              aria-label={t("media.position")}
              getAriaValueText={(_, value) => t("media.positionOf", { time: clockAt(value), length })}
              className={sx(styles.thumb)}
            />
          </Slider.Track>
          {pointed !== null && duration > 0 && (
            <span {...stylex.props(styles.pointed)} style={{ left: `${pointed * 100}%` }} aria-hidden="true">
              {clockAt(pointed * duration)}
            </span>
          )}
        </Slider.Control>
      </Slider.Root>
      <span {...stylex.props(styles.time)} aria-hidden="true">
        {duration ? length : "–:––"}
      </span>
    </>
  );
}

const styles = stylex.create({
  bar: { width: "min(640px, calc(100vw - 32px))" },
  rate: { minWidth: 36 },
  time: {
    flexShrink: 0,
    paddingInline: 6,
    fontSize: 12,
    fontVariantNumeric: "tabular-nums",
    color: overlay.inkMuted,
  },
  timeNow: { color: overlay.ink },
  slider: { flex: 1, minWidth: 40, marginInline: 4 },
  control: { position: "relative", display: "flex", alignItems: "center", height: 32, touchAction: "none", userSelect: "none" },
  track: { position: "relative", width: "100%", height: 4, borderRadius: radii.pill, backgroundColor: overlay.track },
  loaded: {
    position: "absolute",
    inset: 0,
    borderRadius: radii.pill,
    backgroundColor: overlay.trackLoaded,
    transformOrigin: "left",
  },
  played: { height: "100%", borderRadius: radii.pill, backgroundColor: overlay.ink },
  thumb: {
    width: 12,
    height: 12,
    borderRadius: radii.pill,
    backgroundColor: overlay.ink,
    outline: { default: "none", ":has(:focus-visible)": `2px solid ${overlay.ink}` },
    outlineOffset: 2,
  },
  pointed: {
    position: "absolute",
    bottom: "calc(100% + 8px)",
    transform: "translateX(-50%)",
    paddingBlock: 2,
    paddingInline: 7,
    borderRadius: radii.xs,
    backgroundColor: overlay.buttonHover,
    fontSize: 11,
    fontVariantNumeric: "tabular-nums",
    color: overlay.ink,
    pointerEvents: "none",
  },
});
