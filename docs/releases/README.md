# Desktop releases

A desktop release is a pushed tag. GitHub Actions builds, signs, notarizes and publishes it
(`.github/workflows/release-desktop.yml`); nothing is published from a Mac. The iOS app is released on its own
(`pnpm ios:release`), and a server installed from a checkout updates with `node src/cli.ts update` (`docs/update.md`).

## Releasing

1. A pull request declares the version and holds the notes:
   - `pnpm version:bump <X.Y.Z>`, which writes the version into the package files and the iOS project.
   - `docs/releases/<X.Y.Z>.md`, the notes (below).
2. Merge it. Wait for main's "CI result" on that commit.
3. Tag the merged commit and push the tag:
   - `git tag -a v<X.Y.Z> -m "Gooko <X.Y.Z>" <commit>`
   - `git push origin v<X.Y.Z>`
4. Approve the run's `release` environment. The workflow does the rest.

### What the workflow checks before it builds

`scripts/desktop-release.mjs plan` stops the run when any of these fails:

- The tag is `vX.Y.Z` or `vX.Y.Z-beta.N`, and X.Y.Z is the version in `apps/desktop/package.json` at that commit.
- `docs/releases/<version>.md` exists and passes the notes checks.
- The commit is on `main` or a `release/` branch, and its "CI result" passed. CI does not run on pushes to
  `release/` branches yet, so until it does, a tag there fails this check.
- The build is above every release's build.

### What it does

1. Builds and signs Gooko.app with the Developer ID certificate.
2. Notarizes it.
3. Boots its server the way the LaunchAgent does, and opens the window.
4. Makes the DMG and notarizes it.
5. Uploads every file before `latest.json`, then publishes the release.

### Re-running a failed run

A run that fails can be re-run from the Actions page. A re-run keeps its build number. It picks up the draft a
broken-off run left under the same tag: the files are uploaded again, the title and notes edited.

When a re-run can't work, push the tag again, which starts a new run with a new build number:

- **When:**
  - The run was cancelled. Runs go one at a time, and GitHub keeps only one waiting: a third run cancels the one
    waiting. A run waiting for its approval holds the line too.
  - A later release was published meanwhile, so the old build is no longer above every release's.
- **How:**
  - `git push --delete origin v<X.Y.Z>`, then `git push origin v<X.Y.Z>`.
  - The new run picks up the draft the old one left.

A published release is never re-run: the plan stops it. A fix is a new version.

## Betas

A tag `vX.Y.Z-beta.N` (N from 1) publishes a prerelease of the version main declares. It needs its own notes file,
named for the beta (`0.2.0-beta.1.md`), and no commit of its own: the tag names the version, and CI passes it to the build
(`GOOKO_VERSION`).

A prerelease is never the latest release, which matters for three reasons:

- The Stable feed (`releases/latest/download/latest.json`) is what every installed app reads.
- Gooko 0.1.x orders `0.2.0-beta.1` as `0.2.0`, so it must never see one.
- A beta reaches people only by downloading it from its release page until the app has a Beta channel.

## The latest release

A release (no `-beta`) becomes the latest only when it is newer than the current latest: SemVer first, then the build
(`src/shared/version.ts`). A fix for an older line, such as `v0.1.2` after `v0.2.0`, is published without moving the
Stable feed back.

## Build numbers

CI picks the build: 203 plus the workflow's run number (`BUILD_BASE` in `scripts/desktop-release.mjs`).

- It rises with every run, rehearsals included. Gaps do not matter.
- Gooko 0.1.x compares builds alone when its app updates its server, so a build must be above every earlier one. The
  plan checks this against the releases' titles (`Gooko <version> (<build>)`).
- If the workflow file is renamed, its run numbers start again from 1. Raise `BUILD_BASE` above the last build then.
- `gookoBuild` in `apps/desktop/package.json` is only for local builds (`pnpm desktop:publish --install-local`).

## Rehearsing

Run the workflow by hand (Actions, "Release desktop", Run workflow) with a tag name, `v0.2.0-beta.1` for example. The
tag does not have to exist.

It builds the branch the run starts from with that version: signed, notarized, smoke-tested and staged. It publishes
nothing, and the DMG is kept as the run's artifact for a week.

The notes file may be missing in a rehearsal. It still needs the `release` environment's approval.

## Notes files

One file per version, named for it (`0.2.0.md`, `0.2.0-beta.1.md`), in this layout:

```markdown
## English

- What changed for the person updating, in a sentence or two.

## 简体中文

- 同样的内容，写给更新的人。
```

`scripts/release-notes.mjs` checks every file in every pull request (`test/desktop-release.test.ts`):

- Both sections are there and not empty.
- Each is under 2,000 characters.
- English uses the typographic apostrophe (’).
- There is no filler or hype.

Tone and glossary: `docs/i18n.md`, "Release Notes & Changelog".

## Fallback: publishing from a Mac

Only when Actions cannot run. Push the tag first, then publish it from a clean checkout of that commit, on a Mac with
the Developer ID certificate and a notary profile:

```sh
GOOKO_VERSION=<version> GOOKO_BUILD=<build> pnpm desktop:publish --github --tag v<version>
```

`<build>` must be above every earlier one. If it is above 203 plus the workflow's next run number, raise `BUILD_BASE`
in `scripts/desktop-release.mjs` in the same change, or every later run stops at the build check.
