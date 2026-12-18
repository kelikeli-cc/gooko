// Facts about folders on a possibly slow volume (src/projects/disk-facts.ts): read once, then answered from memory and
// refreshed off the event loop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { diskFact, forgetDiskFacts, setDiskFact } from "../src/projects/disk-facts.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a fact is read from the disk once, then answered from memory and refreshed in the background", async () => {
  forgetDiskFacts("t1:");
  let onDisk = false;
  let syncReads = 0;
  let asyncReads = 0;
  const changes: boolean[] = [];
  const ask = (now: number) =>
    diskFact("t1:a", {
      maxAgeMs: 100,
      now,
      readSync: () => {
        syncReads += 1;
        return onDisk;
      },
      read: async () => {
        asyncReads += 1;
        return onDisk;
      },
      onChange: (value) => changes.push(value),
    });
  assert.equal(ask(0), false);
  onDisk = true;
  // Still fresh: memory, no read of any kind.
  assert.equal(ask(50), false);
  assert.deepEqual([syncReads, asyncReads], [1, 0]);
  // Stale: answered with what is known, a background read started (one, however often it is asked meanwhile).
  assert.equal(ask(150), false);
  assert.equal(ask(151), false);
  assert.deepEqual([syncReads, asyncReads], [1, 1]);
  await settle();
  assert.deepEqual(changes, [true]);
  assert.equal(ask(Date.now()), true);
  assert.equal(syncReads, 1);
});

test("what the server itself changed is known at once; a refresh that started before it does not undo it", async () => {
  forgetDiskFacts("t2:");
  let finish: (value: boolean) => void = () => undefined;
  const options = { maxAgeMs: 0, readSync: () => false, read: () => new Promise<boolean>((resolve) => (finish = resolve)) };
  assert.equal(diskFact("t2:a", { ...options, now: 0 }), false);
  assert.equal(diskFact("t2:a", { ...options, now: 10 }), false);
  setDiskFact("t2:a", true);
  finish(false);
  await settle();
  assert.equal(diskFact("t2:a", { ...options, maxAgeMs: 60_000 }), true);
});

test("a background read that fails keeps what is known", async () => {
  forgetDiskFacts("t3:");
  let reads = 0;
  const options = {
    maxAgeMs: 60_000,
    readSync: () => true,
    read: () => {
      reads += 1;
      return Promise.reject(new Error("volume gone"));
    },
  };
  assert.equal(diskFact("t3:a", { ...options, now: 0 }), true);
  assert.equal(diskFact("t3:a", { ...options, now: 70_000 }), true);
  await settle();
  assert.equal(reads, 1);
  // The failed read counts as a look: the next one waits out the age again instead of retrying on every ask.
  assert.equal(diskFact("t3:a", options), true);
  await settle();
  assert.equal(reads, 1);
});
