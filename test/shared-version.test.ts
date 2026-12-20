// Which release is newer (src/shared/version.ts): SemVer 2.0 precedence, then the build.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareReleases, parseVersion } from "../src/shared/version.ts";

const at = (version: string, build = 1) => ({ version, build });

test("versions order by SemVer precedence: a prerelease before its release, identifiers numerically or by ASCII", () => {
  // The order SemVer 2.0 gives as its example, then the release.
  const ordered = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
    "1.1.0",
    "2.0.0",
  ];
  for (let i = 0; i < ordered.length; i += 1) {
    for (let j = 0; j < ordered.length; j += 1) {
      assert.equal(compareReleases(at(ordered[i]!), at(ordered[j]!)), Math.sign(i - j), `${ordered[i]} vs ${ordered[j]}`);
    }
  }
  // Numbers, not text: 0.10.0 is after 0.9.0.
  assert.equal(compareReleases(at("0.10.0"), at("0.9.0")), 1);
  // Build metadata does not count.
  assert.equal(compareReleases(at("1.0.0+sha.abc"), at("1.0.0")), 0);
  // An identifier with a letter is a word, whatever digits it starts with; a long number keeps every digit.
  assert.equal(compareReleases(at("1.0.0-2"), at("1.0.0-1a")), -1);
  assert.equal(compareReleases(at("0.2.0-9007199254740993"), at("0.2.0-9007199254740992")), 1);
});

test("the build orders one version only: a hotfix with a higher build is still older than the next version's beta", () => {
  assert.equal(compareReleases(at("0.1.1", 204), at("0.1.1", 203)), 1);
  assert.equal(compareReleases(at("0.1.1", 203), at("0.1.1", 203)), 0);
  assert.equal(compareReleases(at("0.1.2", 208), at("0.2.0-beta.1", 204)), -1);
  assert.equal(compareReleases(at("0.2.0", 205), at("0.2.0-beta.2", 209)), 1);
  // A build that is not a whole number counts as 0.
  assert.equal(compareReleases({ version: "0.1.1", build: Number.NaN }, at("0.1.1", 1)), -1);
});

test("a version that is not one decides nothing", () => {
  // Leading zeros are not SemVer (in a number, or a numeric identifier).
  for (const bad of ["", "1.0", "v1.0.0", "1.0.0-", "1.0.0-beta..1", "latest", "1.0.0 beta", "01.2.3", "1.02.3", "1.0.0-01"]) {
    assert.equal(parseVersion(bad), undefined, bad);
    assert.equal(compareReleases(at(bad), at("0.1.0")), undefined, bad);
    assert.equal(compareReleases(at("0.1.0"), at(bad)), undefined, bad);
  }
  assert.deepEqual(parseVersion(" 0.2.0-beta.1 "), { core: [0n, 2n, 0n], pre: ["beta", 1n] });
  assert.deepEqual(parseVersion("1.0.0-01a")?.pre, ["01a"]);
});
