// What the video player reads from its <video> element, and what its keys and its time line do to it.
import { useEffect, useState } from "react";
import { formatClock } from "../format.ts";

/** How far an arrow key goes, in seconds. */
const SKIP_S = 5;
export const PLAYBACK_RATES = [0.5, 1, 1.5, 2] as const;

type Playable = Pick<HTMLVideoElement, "currentTime" | "duration" | "paused" | "muted" | "play" | "pause">;

export interface VideoState {
  readonly paused: boolean;
  /** Nothing to show yet, or it ran out of what has been loaded. */
  readonly waiting: boolean;
  readonly muted: boolean;
  readonly rate: number;
  /** In seconds; 0 while unknown (still loading, or a recording that does not say). */
  readonly duration: number;
  /** Up to where it is loaded, in seconds. */
  readonly loaded: number;
  /** Its own size; 0 until known. */
  readonly width: number;
  readonly height: number;
  readonly sound: boolean;
}

const INITIAL: VideoState = { paused: false, waiting: true, muted: false, rate: 1, duration: 0, loaded: 0, width: 0, height: 0, sound: false };

const EVENTS = [
  "loadedmetadata",
  "loadeddata",
  "durationchange",
  "play",
  "playing",
  "pause",
  "ended",
  "waiting",
  "canplay",
  "seeked",
  "progress",
  "timeupdate",
  "volumechange",
  "ratechange",
] as const;

const lengthOf = (video: Playable) => (Number.isFinite(video.duration) ? video.duration : 0);

function loadedTo(video: HTMLVideoElement): number {
  const { buffered, currentTime } = video;
  for (let i = 0; i < buffered.length; i += 1) {
    if (buffered.start(i) <= currentTime + 0.1 && buffered.end(i) >= currentTime) return buffered.end(i);
  }
  return 0;
}

const read = (video: HTMLVideoElement): VideoState => ({
  paused: video.paused,
  waiting: video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || (!video.paused && video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA),
  muted: video.muted,
  rate: video.playbackRate,
  duration: lengthOf(video),
  loaded: loadedTo(video),
  width: video.videoWidth,
  height: video.videoHeight,
  // Chromium's only word on whether there is a sound track.
  sound: ((video as { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount ?? 1) > 0,
});

export function useVideoState(video: HTMLVideoElement | null): VideoState {
  const [state, setState] = useState(INITIAL);
  useEffect(() => {
    if (!video) return setState(INITIAL);
    const update = () =>
      setState((was) => {
        const now = read(video);
        // Most `timeupdate`s change nothing here, and the whole player would be drawn again.
        return (Object.keys(now) as (keyof VideoState)[]).every((key) => now[key] === was[key]) ? was : now;
      });
    update();
    for (const event of EVENTS) video.addEventListener(event, update);
    return () => {
      for (const event of EVENTS) video.removeEventListener(event, update);
    };
  }, [video]);
  return state;
}

/** Where it is; while it `plays` and the time line is `shown` on every frame: `timeupdate` comes four times a second, a jump in a short video. */
export function useVideoTime(video: HTMLVideoElement, plays: boolean, shown: boolean): number {
  const [time, setTime] = useState(video.currentTime);
  useEffect(() => {
    const update = () => setTime(video.currentTime);
    update();
    if (!plays || !shown) {
      video.addEventListener("seeking", update);
      return () => video.removeEventListener("seeking", update);
    }
    let frame = requestAnimationFrame(function next() {
      update();
      frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [video, plays, shown]);
  return time;
}

/** `0:05` for all of its sixth second, so the count reaches the length only at the end. */
export const clockAt = (seconds: number) => formatClock(Math.floor(seconds + 0.001) * 1000);

export function togglePlay(video: Playable): void {
  // Refused when it is closed or paused before it could start.
  if (video.paused) video.play().catch(() => undefined);
  else video.pause();
}

/** Does what `key` says; false for a key that is not the video's. Held down (`repeat`), it only seeks on. */
export function pressVideoKey(video: Playable, key: string, repeat = false): boolean {
  const duration = lengthOf(video);
  const seek = (to: number) => {
    if (duration) video.currentTime = Math.min(duration, Math.max(0, to));
  };
  switch (key) {
    case " ":
      if (!repeat) togglePlay(video);
      return true;
    case "ArrowLeft":
      seek(video.currentTime - SKIP_S);
      return true;
    case "ArrowRight":
      seek(video.currentTime + SKIP_S);
      return true;
    case "Home":
      seek(0);
      return true;
    case "End":
      seek(duration);
      return true;
    case "m":
    case "M":
      if (!repeat) video.muted = !video.muted;
      return true;
    default:
      return false;
  }
}

/** For dragging along the time line: the picture stands still, and what is returned lets it play on from there. */
export function holdStill(video: Playable): () => void {
  const played = !video.paused;
  video.pause();
  return () => {
    // At the very end, playing on would start it over.
    if (played && video.currentTime < lengthOf(video) - 0.05) togglePlay(video);
  };
}
