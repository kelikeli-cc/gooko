// Gooko's Pi agent directories: no settings Pi's RPC mode does not read, no proxy around the configured one.
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ensurePersonPiDir } from "../src/gooko/person.ts";
import { prepareHome } from "../src/home.ts";
import { personPiDir } from "../src/people.ts";
import { scratch, TEST_USER, testHome } from "./helpers.ts";

test("prepareHome writes no Pi settings, and takes a proxy out of Gooko's Pi settings.json keeping the rest", () => {
  const fresh = testHome(scratch("home-fresh"));
  prepareHome(fresh);
  assert.ok(!existsSync(join(fresh.piDir, "settings.json")));

  const home = testHome(scratch("home-proxy"));
  mkdirSync(home.piDir, { recursive: true });
  writeFileSync(join(home.piDir, "settings.json"), JSON.stringify({ httpProxy: "http://192.168.1.2:8080", defaultModel: "x" }));
  prepareHome(home);
  assert.deepEqual(JSON.parse(readFileSync(join(home.piDir, "settings.json"), "utf8")), { defaultModel: "x" });
});

test("a person's Pi directory links the instance's sign-ins and writes no settings of its own", () => {
  const home = testHome(scratch("home-person"));
  prepareHome(home);
  const dir = ensurePersonPiDir(home, TEST_USER);
  assert.equal(dir, personPiDir(home, TEST_USER));
  assert.ok(lstatSync(join(dir, "auth.json")).isSymbolicLink());
  assert.ok(!existsSync(join(dir, "settings.json")));
});
