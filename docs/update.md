# Self-update

Gooko updates its own install. One engine (`src/update/engine.ts`) does it for every way of installing the server,
each with its own release source:

- **From a checkout** (`scripts/launchd.sh`): the git checkout the server runs from moves to a newer commit
  (`src/update/git-source.ts`). Most of this page.
- **A Mac's copy**, set up by the app (Get started → Install) or by the installer ([server.md](server.md#on-a-mac)):
  `~/.gooko/server/Gooko Server.app` is replaced by the one inside a newer Gooko.app on that Mac
  (`src/update/app-source.ts`, see [The app's copy](#the-apps-copy)). When there is none (`newerApp`), it is replaced by
  the release's (see [The standalone server](#the-standalone-server)).
- **On its own on Linux** ([server.md](server.md)): the package in `~/.gooko/server/release` is replaced by a release's
  (`src/update/standalone-source.ts`).

Started on the host with

```bash
node src/cli.ts update            # update to the tip of the tracked branch
node src/cli.ts update --check    # only say what would happen: the running commit, the target, the commits between
node src/cli.ts update --ref <commit>  # or a release tag (v0.2.0): fetched from the tracked remote when not here (--check too)
                                       # from a release's fix (v0.2.1) to a newer release that lacks it: the branch moves there
node src/cli.ts update --force    # do not wait for running turns: restart with the usual 150-second drain
node src/cli.ts update --by 03:00 # wait for idle until the next 03:00 on the host's clock, then as --force
```

Typed in a terminal the command starts the run detached (a session of its own, `GOOKO_UPDATE_DETACHED=1`) and
follows its log until the report ends. Closing the terminal, a dropped SSH session or Ctrl-C stops only the
following; the run goes on, and its log and report say how it ended. (A run in the terminal's own session died with
the SSH session that started it while it waited for idle, 2026-12-02.)

The app's Update button and the agent's request start this same command; no model runs it from bash.

## The desktop app

The desktop app updates itself (`apps/desktop/electron/updater.ts`) from the public releases: the `latest.json` of the
latest GitHub release (`gookoReleaseFeed` in `apps/desktop/package.json`, or `GOOKO_RELEASE_FEED` in the app's
environment), read by the app itself (`public-release.ts`) shortly after it starts, every six hours, as Settings →
Updates & about opens and when asked,
whichever server it is connected to. Every file in it is an `https://` address. A pushed release tag publishes one
(`docs/releases/README.md`): a draft release with its files, then its `latest.json`, then published. Every release goes
to everyone. Servers know nothing of desktop builds.

On the host Mac the app reads the public feed and downloads through the proxy Gooko is set to use for everything, if
any (the server tells the app on its own Mac only, in its answer to `server.update.getProxy`, and not one that needs a password
or one kept for conversations only); otherwise, and on other Macs, through the system's. Before installing, it checks the download's size and SHA-256, the bundle id and
version, and that the new app satisfies the running app's designated requirement (same signer). An app with another
bundle id is not installed over this one: that is a new install from the DMG. A server the app set up before its
bundle ids changed is not updated by a newer app, whose server the old one's designated requirement
refuses; Settings → Computer & devices → Advanced → Repair background service sets it up again under the new ids.

## The app's copy

Releases are `version+build` (`release.json` beside the server's `package.json`, written when the app is packaged).
Which is newer is `compareReleases` (`src/shared/version.ts`), as for the desktop app's own update: the version,
then the build; a hotfix of the version before, built later, is older. The newer app on the Mac is the source: the
desktop app records where it runs from (`~/.gooko/server/app.json`) and, after it updated itself, starts the server's
update from its own copy
(`update --app <…/Gooko.app/Contents/Helpers/Gooko Server.app> --by 03:00`). **Update** beside the server in Settings →
Updates & about on any device starts the same. The updater always runs from the newer app's copy, never from the one
it replaces.

| Step | What happens |
|---|---|
| `verify` | `codesign --verify --deep --strict` on the new copy, and the running copy's designated requirement (same signer) unless that one is ad-hoc signed |
| `copy` | The new copy to `Gooko Server.app.next` beside the running one (quarantine flag removed, verified again) |
| `smoke` | That copy's own Node boots its server on copied state, as for a checkout |
| `switch` | Two renames: the running copy becomes `Gooko Server.app.previous`, the new one takes its place. The LaunchAgent's paths do not change |
| `rollback` | The reverse; `previous` stays after a successful update until the next one |

## The standalone server

`gooko-server update` and **Update** in Settings → Updates & about (whichever device) move a Linux server, and a Mac's
that finds no newer app beside it, to the latest release, `--ref v1.2.3` to that one, never to an older one. Every release has `server.json` beside its
packages (`scripts/server-feed.mjs`, `docs/releases/README.md`): the version and build, and for each platform the
package's address, size and SHA-256.

| Step | What happens |
|---|---|
| `verify` | The package is downloaded with `curl`, over https only and through the proxy Gooko uses for its own requests, and must have the size and SHA-256 the feed names. The feed's own https connection is what vouches for it: the Linux packages carry no signature |
| `copy` | Unpacked to `release.next` beside the running copy. On a Mac to `Gooko Server.app.next`, which must then have the running copy's signer, as the app's copy must |
| `smoke`, `switch`, `rollback` | As for the app's copy (`src/update/copies.ts` is both): `release.previous` stays until the next update |

On a Mac the swap only renames and deletes whole bundles. macOS refuses a program of another signer to change files
inside a bundle that has run ("App Management"), from Terminal as well; renaming and deleting it is allowed.

The restart on Linux is SIGTERM: systemd starts what is installed by then (`GOOKO_SERVICE_RESTART=signal`, in the unit
`src/standalone/systemd.ts` writes). `KillMode=process` keeps the updater, and a conversation's background commands,
alive over it. `gooko-server service install`, which the installer runs, holds the same lock and refuses an older
package.

## What a run does

| Step | What happens | If it fails |
|---|---|---|
| `preflight` | Asks the live server which commit it runs (the run's `from`, what a rollback goes back to; a server starting or draining is asked again for up to 30 s), fetches the tracked branch and resolves the target. Refuses when the server runs but does not answer, the checkout has local changes to tracked files, is not on a branch, cannot fast-forward to the target, the target does not contain the running commit, or the server does not run under a service manager | Nothing was touched |
| `worktree`, `install`, `check`, `smoke` | The target commit is checked out as a git worktree under `GOOKO_HOME/server/update/candidates/<sha>`: `pnpm install --frozen-lockfile`, `pnpm check`, then a boot smoke test: that release's server starts on a free loopback port against a temp `GOOKO_HOME` holding a copy of `settings.json` and a backup of the database, with `GOOKO_SMOKE=1` (no Pi child, routine or PR check), and must report ready as the target commit. The live server serves the whole time. The worktree is removed afterwards | Nothing was touched |
| `wait_idle` | Asks the live server to hold: it accepts only when no turn, session setup or routine run is in flight, and from then on refuses new ones. No timer, unless `--by` gave a deadline (`deadline` in the report): from then on it holds as `--force` would. What it waits for is in the report (`waiting`). `--force` holds at once | Nothing was touched |
| `backup`, `switch` | Backs up the database (`VACUUM INTO`), checks the checkout again, then `git merge --ff-only <target>` and `pnpm install --frozen-lockfile` in the live checkout | The checkout is put back, the hold is released, the old server never stopped |
| `restart` | Through the service manager, from outside the service's process tree | Rollback |
| `health` | Within 120 s a new process must answer on the loopback control endpoint and report the target commit | Rollback |
| `rollback`, `rollback_health` | `git reset --keep <recorded commit>`, install, restart, verify the recorded commit the same way. The database is left as it is, unless the new server had already changed its schema: then the backup is put back ([below](#pieces)) | `rollback_failed`: needs a person |

Statuses: `succeeded`, `up_to_date` (the server runs the target and the install holds it), `failed` (the old version never stopped), `rolled_back`, `rollback_failed`,
`interrupted`, `superseded` (a newer update took its place before the hold).

## Several updates

One run at a time (the lock), but a newer one does not queue behind an older one that is still waiting for idle:

- **The older one has not held the server yet** (any step up to `wait_idle`): the newer one asks it to give way (a
  `give-way-<id>` file naming the newer run, then SIGTERM). It stops at its next check (between validation steps, at
  every poll while waiting), removes its candidate worktree, and ends `superseded`; nothing had changed. The newer
  one takes the lock and keeps the earlier deadline when it has a later one or none. A conversation that asked for
  the older one is told it gave way.
- **The older one holds the server or is switching it**: too late to stop. The newer one waits for it to end (up to
  15 minutes), then runs from the commit it left; an update to the same commit ends `up_to_date`.
- The app's **Update** starts a newer run the same way (refused only while a run holds or switches the server); an agent's
  `request_update` too.

## Pieces

- **Tracked branch**: the upstream of the checkout's branch. `settings.json` can override it:
  `"update": { "remote": "origin", "branch": "main" }`.
- **Service manager**: each server start writes `GOOKO_HOME/server/service.json`: its pid, its checkout, and how it
  is run. Under launchd the job is read from the process itself (`XPC_SERVICE_NAME`, confirmed with
  `launchctl print`), so no label is written anywhere in the code; the restart is
  `launchctl kickstart -k <domain>/<label>`. Any other supervisor that starts the server again when it exits can
  declare itself with `GOOKO_SERVICE_RESTART=signal`: the restart is then SIGTERM. A server started by hand cannot be
  updated (nothing would start it again).
- **Outside the process tree**: the updater refuses to run as a descendant of the server. For the app and the agent
  the server starts it in a session and process group of its own (`detached`), through a shell that backgrounds it
  and exits, so it is a child of nobody: `launchctl kickstart -k` kills the job's process group, not the updater.
  The held server has nothing in flight, so it exits at once (launchd would wait up to the job's `ExitTimeOut`).
- **Tools**: `git` and `pnpm` are found on the PATH the updater inherits: the service's own when the server started
  it (for launchd, what the plist sets). Preflight fails with `pnpm was not found on PATH (<that PATH>)` otherwise.
- **Control endpoint**: `POST /local/update` on the server's TLS port, loopback only, authenticated with the 0600
  local credential (`server/local.json`). Operations: `status` (pid, commit, what is in flight), `hold`, `release`.
  A held server whose updater died (the update lock is free) releases itself.
- **Lock**: `server/update/update.lock`, a kernel lock like the server's (`src/lock.ts`: `O_EXLOCK` on a Mac, util-linux's
  `flock` on Linux). A second update waits for it, or asks the
  holder to give way (above).
- **Report**: `server/update/runs/<id>.json` (steps with timings and errors, from → to, requester, pid), saved after
  every step; command output in `server/update/logs/<id>.log`. A report still `running` whose updater is gone (the
  lock free, or its pid no longer alive: the server usually starts while the run that restarted it still holds the
  lock) is an updater that crashed or was killed: the next server start, or the app reading the state, marks it
  `interrupted` and says whether the checkout had moved.
- **Database**: one `VACUUM INTO` backup per run, before the switch, at `server/update/backups/<id>.sqlite`; its
  path is in the report (`dbBackup`). A release refuses a database with a newer schema than it knows
  (`openableVersion`, `src/store-migrations.ts`). So when the failed release had run a migration, the previous server
  puts the backup back as the rollback starts it (`src/update/rollback-db.ts`): what the failed release wrote is kept
  as `backups/<id>.newer.sqlite`, which the report's error names. With the schema unchanged the database stays as it
  is. A release up to 0.3.6 does not do this as the one gone back to: the run then ends `rollback_failed`, and a person
  puts the backup back ([below](#putting-the-backup-back)).
- **Interrupted run**: nothing finishes it. It is marked `interrupted` (above) with whether the checkout had moved; a
  person runs the update again, which goes on from the release that runs (below).
- **The install elsewhere than the server**: the checkout moved without a restart (a `git pull` in it, a run
  interrupted after its switch or during its rollback), or the app's copy was switched and not restarted. A run goes
  on from what the server reports (`from`), not from the install, and is not `up_to_date` until both are the target:
  - From a checkout: the target is validated in a worktree as always, the switch fast-forwards the checkout to it
    (nothing to move when it is there already) and runs `pnpm install`, and a rollback goes back to the commit that ran.
  - The app's copy: when the copy in place is the target and `Gooko Server.app.previous` holds the one that runs, it is
    boot-tested where it is and restarted onto; the way back renames `previous` in again. Any other mismatch (no such
    `previous`, a newer app since, a running copy newer than the app's) is refused: restart the server first. The
    desktop app starts updates only for a newer app's copy, so this restart comes from Settings or the command line.
  - The report keeps where the install was (`installed`); `update --check` shows it, and `doctor` warns while the
    install and the running server differ. Moving the checkout by hand skips the validation, and a restart in between
    (a crash, a restart from Settings) runs that code: let the update move it.
- **Kept**: the last 20 reports and the databases of the last two runs that made a backup.

## Putting the backup back

By hand, to go back to a release from before a schema change: after a `rollback_failed` whose server log says `The
database is at schema version …; this server knows up to …`, or by choice. What was written since the backup is not in
it. On a Mac, for the default home and service:

A server from before schema version 18 keeps conversations in Pi's own session files, which stay beside the stores that took their
place. It goes on from those files: a conversation continued since the update is there as it was at the update.

1. Quit the desktop app, which loads a service it finds unloaded, and stop the server:
   `launchctl bootout gui/$(id -u)/com.yikzero.gooko.server`. Wait until `launchctl print` of the same name fails:
   `bootout` returns before the server has ended.
2. Keep the newer database, with its two side files if they are there: move `app.sqlite`, `app.sqlite-wal` and
   `app.sqlite-shm` out of `~/.gooko/server/`. A side file left beside the backup would be read as part of it.
3. Copy the backup (`dbBackup` in the run's report) to `~/.gooko/server/app.sqlite`.
4. Have the older release in place. After a failed rollback it is there already; otherwise check it out and run
   `pnpm install`, or for the app's copy move the newer `Gooko Server.app` away and rename `Gooko Server.app.previous`
   to it.
5. Start it: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.yikzero.gooko.server.plist`.

Under systemd the steps are the same with `systemctl --user stop` and `start`, and `release.previous` for the package.

An update that is not run by the updater (a new server started by hand on an existing home) makes no backup. Before
one, with the server running or not:

```bash
sqlite3 ~/.gooko/server/app.sqlite ".backup '$HOME/gooko-backup.sqlite'"
```

## From the app and from a conversation

`src/update/service.ts` is the server's side. Nothing here runs the engine in the server: it starts the same CLI
command, detached and in its own session (a shell backgrounds it and exits, so it is no descendant of the server),
with `--ref <the commit the owner was shown>`.

- **Settings → Updates & about**, the server's row in the Updates card: the version it runs (a checkout's commit is in
  the tooltip), the one it can move to and, for a checkout, how many commits on its tracked branch change what the server
  runs (`SERVER_PATHS` in `src/update/git-source.ts`). With none, there is nothing to update: the branch has only moved on
  for the apps or the docs, and a restart would hold up what runs for nothing. `node src/cli.ts update` still moves to
  the tip. **Check for updates** and **Update** with a confirmation, whose **Update by 03:00** (on by default)
  passes `by: "03:00"`. The requests are `server.update.get`, `server.update.check` and `server.update.start`; the last is refused unless
  `to` is the target of the last check. While a run is in progress the row shows its step or what it waits for (and
  its deadline), afterwards how it ended; while one waits for idle on an older commit, **Check for updates** and
  **Update** stay available and a newer one takes its place.
- **Agent tool `request_update`** (Gooko and the assistants; coding sessions and background routines do not have it, since only assistants read the outcome note): asks the server, which checks
  and keeps a pending request for that conversation (one per conversation, one hour). The tool result carries the
  request id and the two commits; the app shows it as an approval card above the composer. **Approve** sends
  `server.update.start` with the request id from the owner's device, then the answer to the model; **Decline** only
  sends the answer. The model has no way to confirm: the tool only asks, and the CLI refuses to run inside the
  server's process tree.
- **Outcome**: a run started for a conversation leaves a note there (`Gooko update`: updated, failed, rolled back),
  delivered with the owner's next message; the server looks for unreported runs at start and when a run ends
  without a restart. The Settings row shows the same outcome.

The iOS app asks with a card of its own (`apps/ios/Gooko/App/AppState+Dock.swift`) and has no row in Settings.

## While the server is held and restarts

From `hold` until the new server answers (backup, switch, install, restart: tens of seconds) nothing new is started,
as during any `scripts/launchd.sh restart`:

- **A message**: the server answers the command with `restarting` and records nothing under its key. The desktop app
  (`commandRetry.ts`) and the iOS app (`AppState.sendCommand`) keep the command, still shown as sending, and send it
  again with the same key every two seconds and after reconnecting, until the server takes it (`accepted`, or
  `duplicate` if an earlier attempt got through). If the update fails before the restart the hold is released and the
  same retry goes through. After 16 minutes the old path applies: the text is back in the composer, same key.
- **A new session** (and other requests): refused with "Gooko is restarting; try again in a moment", shown as the error of that action.
  A request has no key to retry under, so it is not repeated automatically.

## Checks

`test/update-engine.test.ts` runs the engine as a state machine with fakes; `test/update-system.test.ts` covers the
reports, the lock, the backup, git in a real checkout and the hold. `node spikes/update.ts` runs the whole
cycle on a throwaway install, including an update started by the server for the app
(`--launchd` does the same under a throwaway launchd job of its own label); `test/update-service.test.ts` covers requests, confirmations and notices (see `docs/testing.md`).
