// Lightweight FIFO async semaphore shared across sips (max 4) and ffmpeg/ffprobe (max 2) workers.
// Uses direct slot handoff on release so concurrent microtasks can never exceed `max`.
export function createSemaphore(max: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiters: (() => void)[] = [];

  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= max) {
      await new Promise<void>((resolve) => waiters.push(resolve));
      // Slot was handed off directly by the releasing caller (`active` stayed incremented).
    } else {
      active += 1;
    }
    try {
      return await fn();
    } finally {
      const next = waiters.shift();
      if (next) {
        next();
      } else {
        active -= 1;
      }
    }
  };
}

/** Shared macOS `sips` concurrency cap (thumbnails, HEIC conversion, avatar cropping). */
export const withSipsSlot = createSemaphore(4);

/** Shared `ffmpeg` / `ffprobe` concurrency cap (video probing, posters, keyframes). */
export const withFfmpegSlot = createSemaphore(2);
