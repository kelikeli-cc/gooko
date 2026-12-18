import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { moveQueueId } from "../apps/desktop/src/queueOrder.ts";

describe("moveQueueId", () => {
  const ids = ["a", "b", "c", "d"];

  it("moves an item down to the slot before a later item", () => {
    assert.deepEqual(moveQueueId(ids, "a", 3), ["b", "c", "a", "d"]);
  });

  it("moves an item up and to either end", () => {
    assert.deepEqual(moveQueueId(ids, "d", 1), ["a", "d", "b", "c"]);
    assert.deepEqual(moveQueueId(ids, "c", 0), ["c", "a", "b", "d"]);
    assert.deepEqual(moveQueueId(ids, "a", 4), ["b", "c", "d", "a"]);
  });

  it("keeps the order when dropped on its own slots or when the id is unknown", () => {
    assert.deepEqual(moveQueueId(ids, "b", 1), ids);
    assert.deepEqual(moveQueueId(ids, "b", 2), ids);
    assert.deepEqual(moveQueueId(ids, "x", 0), ids);
  });
});
