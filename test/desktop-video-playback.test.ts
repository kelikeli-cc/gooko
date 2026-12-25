import assert from "node:assert/strict";
import { test } from "node:test";
import { clockAt, holdStill, pressVideoKey } from "../apps/desktop/src/components/videoPlayback.ts";

/** As a <video> does it: playing on from the end starts over, and a time that is not a number throws. */
function fakeVideo({ duration = 24, currentTime = 0, paused = false } = {}) {
  return {
    duration,
    paused,
    muted: false,
    at: currentTime,
    get currentTime() {
      return this.at;
    },
    set currentTime(to: number) {
      if (!Number.isFinite(to)) throw new TypeError("non-finite");
      this.at = Math.min(this.duration, Math.max(0, to));
    },
    play() {
      if (this.at >= this.duration) this.at = 0;
      this.paused = false;
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
    },
  };
}

test("dragging the time line holds the video still, then plays on only if it was playing and is not at its end", () => {
  const playing = fakeVideo();
  const letGo = holdStill(playing);
  assert.equal(playing.paused, true);
  playing.currentTime = 12;
  letGo();
  assert.deepEqual([playing.paused, playing.currentTime], [false, 12]);

  const letGoAtEnd = holdStill(playing);
  playing.currentTime = 24;
  letGoAtEnd();
  assert.deepEqual([playing.paused, playing.currentTime], [true, 24], "let go at the end, it must not start over");

  const still = fakeVideo({ paused: true });
  holdStill(still)();
  assert.equal(still.paused, true);
});

test("the arrow keys stay inside the video, and do nothing to one whose length is not known", () => {
  const video = fakeVideo({ currentTime: 22 });
  pressVideoKey(video, "ArrowRight");
  assert.equal(video.currentTime, 24);
  pressVideoKey(video, "Home");
  pressVideoKey(video, "ArrowLeft");
  assert.equal(video.currentTime, 0);
  for (const duration of [Number.NaN, Number.POSITIVE_INFINITY]) {
    const unknown = fakeVideo({ duration, currentTime: 3 });
    for (const key of ["ArrowRight", "End", "Home"]) assert.equal(pressVideoKey(unknown, key), true);
    assert.equal(unknown.currentTime, 3);
  }
  assert.equal(pressVideoKey(video, "Tab"), false, "Tab still moves the focus");
});

test("the count reaches the length only at the end", () => {
  assert.deepEqual([0, 5.9, 6, 59.99, 3600].map(clockAt), ["0:00", "0:05", "0:06", "0:59", "1:00:00"]);
});

test("a key held down does not make the video start and stop, or its sound come and go", () => {
  const video = fakeVideo();
  for (const key of [" ", "m"]) for (const repeat of [false, true, true]) pressVideoKey(video, key, repeat);
  assert.deepEqual([video.paused, video.muted], [true, true]);
  pressVideoKey(video, "ArrowRight", true);
  assert.ok(video.currentTime > 0);
});
