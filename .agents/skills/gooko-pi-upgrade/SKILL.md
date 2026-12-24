---
name: gooko-pi-upgrade
description: Upgrade Pi in Gooko - the @earendil-works packages (pi-durable, pi-coding-agent, pi-ai, pi-mcp, pi-codemode, chord). Use when raising their version, or when a Pi release has something Gooko could use in place of its own code.
---

# Upgrading Pi

The versions are pinned exactly because Pi's API changes between minor releases. Upgrade in a pull request of its own.

1. **Read the changelogs** from the pinned version to the new one, all of it: `CHANGELOG.md` in each package. Note every
   breaking change, and every addition that replaces a row of `docs/pi-reuse.md` or code under `src/agent/`.
2. **Keep a conversation of the old version.** Before you change a version, make a conversation store with the pinned one
   and kill its agent in the middle of a command. No test does this, and people's conversations are such stores.
3. **Raise all of them together** in `package.json`, to one version, then `pnpm install`. Under `minimumReleaseAgeExclude`
   in `pnpm-workspace.yaml` the entries that name the old version go; add the new version only where pnpm refuses it as
   too recent.
4. **Compare what was written after Pi.** Pi does not export these, so no type error tells you when they drift.
   `grep -rnE "\bMIT\)|not export" src extensions` lists them, and each header says what it follows; the two in `src/mcp/`
   follow `core/resolve-config-value.js` and `mcp/oauth.js` among its extensions. Compare the old and the new `dist/` of
   `pi-coding-agent` (`npm pack` both) and carry over what changed.
5. **Check behaviour.** `pnpm verify:changed`, and the e2e and parity tests (`pnpm test:e2e`, `pnpm test:parity`) when it
   did not run them: a change of versions alone does not call for them there. A difference is either a fault to fix or
   meant; a meant one goes into `test/parity/accepted.ts` with its reason. Do not record the scenarios again to make them
   pass. While you fix one, run only its scenario (`--test-name-pattern="<area>/<name>"` on `test/parity/<area>.test.ts`),
   and all of them once at the end. Do not edit or merge meanwhile: they start the code of the working tree.
6. **Open the old conversation** of step 2 with the new version: it opens, and it goes on.
7. **Check the package.** Pi's entry is moved into a bundle there, which a checkout does not show:
   `node scripts/server-package.mjs` on Linux builds one and boots it.
8. **Delete what Pi now does**, as `docs/pi-reuse.md` asks, and update its version and rows.

In the pull request say what was not tried: a sign-in on a real site, real models, macOS.
