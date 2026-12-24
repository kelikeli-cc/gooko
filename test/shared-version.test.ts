// Which release is newer (src/shared/version.ts): the version, then the build.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareReleases, isVersion } from "../src/shared/version.ts";

const at = (version: string, build = 1) => ({ version, build });

test("versions order by their numbers, and a beta published once is older than its release", () => {
  // Numbers, not text: 0.10.0 is after 0.9.0.
  const ordered = ["0.1.2", "0.2.0-beta.1", "0.2.0", "0.2.1", "0.3.0-beta.1", "0.3.0", "0.9.0", "0.10.0", "1.0.0"];
  for (let i = 0; i < ordered.length; i += 1) {
    for (let j = 0; j < ordered.length; j += 1) {
      assert.equal(compareReleases(at(ordered[i]!), at(ordered[j]!)), Math.sign(i - j), `${ordered[i]} vs ${ordered[j]}`);
    }
  }
});

test("the build orders one version only: a hotfix with a higher build is still older than the next version", () => {
  assert.equal(compareReleases(at("0.1.1", 204), at("0.1.1", 203)), 1);
  assert.equal(compareReleases(at("0.1.1", 203), at("0.1.1", 203)), 0);
  assert.equal(compareReleases(at("0.1.2", 208), at("0.2.0", 204)), -1);
  // A build that is not a whole number counts as 0.
  assert.equal(compareReleases({ version: "0.1.1", build: Number.NaN }, at("0.1.1", 1)), -1);
});

test("a version that is not one decides nothing", () => {
  for (const bad of ["", "1.0", "v1.0.0", "1.0.0-", "1.0.0-beta", "1.0.0-beta..1", "1.0.0-rc.1", "1.0.0+5", "latest", "1.0.0 beta", "01.2.3", "1.02.3"]) {
    assert.equal(isVersion(bad), false, bad);
    assert.equal(compareReleases(at(bad), at("0.1.0")), undefined, bad);
    assert.equal(compareReleases(at("0.1.0"), at(bad)), undefined, bad);
  }
});

test("a release's version is X.Y.Z: a beta can be read, never made", () => {
  assert.equal(isVersion("0.3.0"), true);
  assert.equal(isVersion("0.3.0-beta.1"), false);
});
