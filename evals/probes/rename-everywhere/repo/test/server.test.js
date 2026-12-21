import assert from "node:assert/strict";
import { test } from "node:test";
import { where } from "../src/cli.js";
import { serverOptions } from "../src/server.js";

test("the server reads its port and data folder", () => {
  assert.deepEqual(serverOptions({ NOTES_PORT: "9000" }), { port: 9000, dataDir: "./data" });
});

test("the cli says where the notes are", () => {
  assert.equal(where({ NOTES_DATA_DIR: "/srv/notes" }), "Notes are in /srv/notes");
});
