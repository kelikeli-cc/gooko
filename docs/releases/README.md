# Desktop and server releases

A release is a pushed tag: the desktop app, and the Linux server's packages of the same version and build
([server.md](../server.md)). GitHub Actions builds, signs, notarizes and publishes it
(`.github/workflows/release-desktop.yml`); nothing is published from a Mac. The iOS app is released on its own
(`pnpm ios:release`), and a server installed from a checkout updates with `node src/cli.ts update` (`docs/update.md`).

## Releasing

1. A pull request declares the version and holds the notes:
   - `pnpm version:bump <X.Y.Z>`, which writes the version into the package files and the iOS project.
   - `docs/releases/<X.Y.Z>.md`, the notes (below).
2. Merge it with the branch up to date with main (a rebase merge then keeps its tree). Its own CI run counts: no need
   to wait for main's (below).
3. Tag the merged commit and push the tag:
   - `git tag -a v<X.Y.Z> -m "Gooko <X.Y.Z>" <commit>`
   - `git push origin v<X.Y.Z>`
4. Approve the run's `release` environment. The workflow does the rest.

### What the workflow checks before it builds

`scripts/desktop-release.mjs plan` stops the run when any of these fails:

- The tag is `vX.Y.Z` or `vX.Y.Z-beta.N`, and X.Y.Z is the version in `apps/desktop/package.json` at that commit.
- `docs/releases/<version>.md` exists and passes the notes checks.
- The commit is on `main` or a `release/` branch, and CI passed. On a `release/` branch only, it brings no migration
  that main lacks or has otherwise (below). CI passed when:
  - its own "CI result" passed. One that failed stops the release, whatever else passed.
  - Or, its own run not done yet, the newest CI run of the pull request it was merged from passed (`ciPassed`):
    - the pull request's head has the same tree as the commit (the same code and workflow), and is that pull
      request's alone (not also a backport's);
    - main as it was before the merge is in that head, and the pull request was not moved to another base after the
      run: the run then tested that very tree;
    - every job passed, and the macOS and iOS steps ran (tests, packaging, the window) when the changes since main
      before the merge call for them, by the table of `scripts/verify-changed.mjs`.

    A pull request behind main, or merged with other changes, does not count: then wait for main's run.
- The build is above every release's build.

### What it does

1. Builds the server's package on Linux x86-64 and ARM64 and boots each from its archive (`scripts/server-package.mjs`).
   This is before the approval, and needs no secret.
2. Builds and signs Gooko.app with the Developer ID certificate.
3. Notarizes it.
4. Boots its server the way the LaunchAgent does, and opens the window.
5. Makes the DMG and notarizes it.
6. Uploads every file, the packages, their checksums and `install-server.sh` too, before `latest.json` (the apps' feed)
   and `server.json` (the feed of servers on their own), then publishes the release.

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

## Fixes of a release

A fix that can't wait for main's next release ships from a branch of the release it fixes:

1. The fix lands on main first, through a pull request as usual.
2. `release/<X.Y>` starts at the release's tag, once: `git push origin 'v0.2.0^{commit}:refs/heads/release/0.2'` (the tag's commit: a branch can't hold
   the tag itself).
3. A pull request into `release/0.2` cherry-picks the fix, runs `pnpm version:bump 0.2.1` and adds
   its notes (`docs/releases/<X.Y.Z>.md`). CI runs on it and on the push to the branch.
4. Tag the merged commit `v0.2.1` and push it, as above.

A fix of a release changes no schema. Its migrations are main's or its release's, the same files: a database that ran
one main lacks could never update to main's next release. The plan stops a tag on a `release/` branch that brings one;
delete that tag (`git push origin :refs/tags/v0.2.1`, and `git tag -d v0.2.1`), or main's checks hold main to its
migrations as if it had shipped.

The fix becomes the latest release only when it is newer than the current latest (below). A server installed from a
checkout goes to it with `node src/cli.ts update --ref v0.2.1`, which fast-forwards from `v0.2.0`. From the fix, main's
next release (`--ref v0.3.0`) does not contain it, and a fast-forward is impossible: the update moves the branch to it
instead, because the checkout is exactly on an older release's tag and nothing of its own is lost. Any other checkout
that diverged is still refused.

## Migrations

A change to a table that exists is a migration, one file `src/migrations/<NNN>-<what>.ts`
(`src/store-migrations.ts`). A database that ran one is at its version for good, so once a release, betas included, has
a migration it never changes:

- A migration file a release has is never edited or renamed, and never removed while a release that updates to this
  version has it: one up to this version (a fix of an older line, cherry-picked, too), or a fix of this version's own
  line (main still says 0.3.0 when 0.3.1 ships). A fix is a new migration.
- `BASELINE` may be raised to retire the files below it, but never above the schema version of the newest of those
  releases by version (not a fix of an older line that carries more of main's migrations): the people on it could no
  longer update.

`scripts/guard-migrations.mjs` checks both against every release tag, in `pnpm check`. Any other release (main's newer
line, seen from a `release/` branch) only may not have a file it has otherwise. The plan takes a fix's release as the
newest published one on its branch, never a tag whose release was refused.

## Betas

A tag `vX.Y.Z-beta.N` (N from 1) publishes a prerelease of the version main declares. It needs its own notes file,
named for the beta (`0.2.0-beta.1.md`), and no commit of its own: the tag names the version, and CI passes it to the build
(`GOOKO_VERSION`).

A prerelease is never the latest release:

- The Stable feed (`releases/latest/download/latest.json`) is what every installed app reads by default.
- Gooko 0.1.x orders `0.2.0-beta.1` as `0.2.0`, so it must never see one.

### The Beta channel

The apps that chose Beta versions (Settings → Updates & about, from Gooko 0.3.0 and its betas on) also read
`releases/download/beta/latest.json`, and are offered whichever is newer. That file belongs to a release named `Gooko
Beta`, tag `beta`: a prerelease, never the latest, with that one file. Its tag doesn't move and names no release to
update a checkout to.

After publishing a release or a beta, the workflow points it there (`betaPointerCalls` in
`scripts/desktop-release.mjs`): it makes the `beta` release the first time, then uploads the new `latest.json` over the
old one, unless the one there is newer (a fix of an older line leaves it). A failure there doesn't fail the published
release: the run says so. By hand, after checking that the one there is older:

```sh
gh release download beta -p latest.json -O - | jq '{version, build}'        # what it points at now
gh release download v<version> -p latest.json                              # the release to point it at
gh release create beta --title "Gooko Beta" --notes "The Beta channel." --prerelease --latest=false   # only if none
gh release upload beta latest.json --clobber
```

The `beta` release is replaced in place, so the repository's releases must stay mutable (GitHub's immutable releases
off).

An app before the Beta channel only gets a beta from its release page (the DMG).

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

One file per version, named for it (`0.2.0.md`, `0.2.0-beta.1.md`): `## English` and then `## 简体中文`, nothing before
them. The same Markdown goes to the release page on GitHub and to the desktop app, which shows it in Settings →
Updates & about and its first line on the sidebar’s update card. Each language is a small subset of Markdown:

- **Blocks:**
  - An optional paragraph to open (the update card’s line) or to close.
  - Flat `- ` lists, one paragraph per item.
  - `### ` group headings, only when there are many items or something to know before updating: `New`, `Improved`,
    `Fixed`, `Update notes` / `新增`, `改进`, `修复`, `更新须知`. A small release is one flat list.
- **Inline:** text, `**bold**` and `` `code` ``. Code is for commands and tool names. A place in the app is a path in
  words (`Settings → General`, `「设置 → 通用」`).
- **Anchors:** an item may open with one, `- **Anchor:** …` in English and `- **锚点**：…` in Chinese. In Chinese the
  colon goes outside the bold: GitHub shows `**锚点：**` followed by Chinese as typed.

```markdown
## English

Added memory controls and reply language in Settings, and fixed PR follow-up across sessions.

### New
- **Memory & reply language:** Turn memory on or off and choose your assistant’s reply language in Settings → General.

### Fixed
- **PR follow-up:** Unfollowing one PR no longer stops following the others in the same session.

### Update notes
- **Host Mac:** Updating Gooko on your host Mac also updates its background server.

## 简体中文

在「设置 → 通用」新增了记忆开关与回复语言设置，并修复了跨会话跟进 PR 的问题。

### 新增
- **记忆与回复语言**：可在「设置 → 通用」中开关记忆，并指定助手的回复语言。

### 修复
- **PR 跟进**：取消跟进单个 PR 时不再停止跟进同一会话里的其他 PR。

### 更新须知
- **主机 Mac**：在主机 Mac 上更新 Gooko 时，后台服务也会随之更新。
```

`scripts/release-notes.mjs` reads each file as Markdown and checks it in every pull request (`test/desktop-release.test.ts`):

- **Shape:**
  - Only the blocks and inline marks above. A link (bare ones too: GitHub makes them links), an address, an image,
    HTML, a table or a nested list stops it.
  - One spelling each: `**` for bold, `- ` for items with no blank line between them, one backtick for code, plain
    text in headings, and characters as themselves (no `\_` escapes or `&amp;` entities).
  - The desktop app’s reader (`apps/desktop/src/releaseNotesText.ts`) must see the blocks CommonMark sees: a file it
    would show otherwise than GitHub is refused.
  - The groups are the same in both languages and in the same order, none twice and none empty.
  - Each language is under 4,000 characters.
- **Words** (in text, not in code):
  - English uses the typographic apostrophe (’) and curly quotes.
  - No paragraph or item is filler (“Bug fixes and improvements”).
  - No hype, no words of the code (`IPC`, `StyleX`), no source paths and no issue or PR numbers.

Tone and glossary: `docs/i18n.md`, "Release Notes & Changelog".

## Fallback: publishing from a Mac

Only when Actions cannot run. Push the tag first, then publish it from a clean checkout of that commit, on a Mac with
the Developer ID certificate and a notary profile:

```sh
GOOKO_VERSION=<version> GOOKO_BUILD=<build> pnpm desktop:publish --github --tag v<version> --server-packages <dir>
```

`<dir>` holds both Linux packages with their `.sha256`, of the same version and build: `node scripts/server-package.mjs`
on a Linux machine of each kind, with the same variables. Without them the latest release would leave every server on
its own without an update.

`<build>` must be above every earlier one. If it is above 203 plus the workflow's next run number, raise `BUILD_BASE`
in `scripts/desktop-release.mjs` in the same change, or every later run stops at the build check.
