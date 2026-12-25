# Electron and updater

## Scope

Read this before changing the Electron main process (`apps/desktop/electron/`, above all `main.ts`,
`main-runtime.ts`, `machine-access.ts`, `preload.ts`, `ipc-contract.ts`, `ipc-main.ts`, `desktop-policy.ts`, `server-install.ts`,
`updater.ts`, `updater-stage.ts`, `delta-update.ts`, `transport.ts`, `local.ts` and `identity.json` there), its build
(`apps/desktop/scripts/build-electron.mjs`, `apps/desktop/scripts/package.mjs`), the server's self-update
(`src/update/`, `src/lock.ts`), `scripts/launchd.sh` or the standalone server's service (`src/standalone/`,
`scripts/gooko-server.sh`). How updates work is in `docs/update.md`; this page lists what must not break.

## Vocabulary

- **Bundle**: `apps/desktop/scripts/build-electron.mjs` compiles `apps/desktop/electron/main.ts` and
  `apps/desktop/electron/preload.ts` into `apps/desktop/dist-electron/main.cjs` and
  `apps/desktop/dist-electron/preload.cjs`. The app's `main` is `dist-electron/main.cjs`.
- **Main runtime**: `createMainRuntime` (`apps/desktop/electron/main-runtime.ts`) holds the main-process logic and
  receives Electron as a parameter.
- **IPC contract**: `apps/desktop/electron/ipc-contract.ts` types the preload bridge (`DesktopBridge`), the invoke and
  send channels and the events. The renderer's `Bridge` (`apps/desktop/src/clientBridge.ts`) is that type.
- **The app's copy of the server**: `~/.gooko/server/Gooko Server.app`, copied out of
  `Gooko.app/Contents/Helpers/` by `apps/desktop/electron/server-install.ts`, so a desktop update that replaces
  `Gooko.app` does not take the running server's files. Its LaunchAgent is a plist the app writes, not an
  `SMAppService` agent: `SMAppService` wants the plist signed inside the app bundle, so the server would run from
  `/Applications/Gooko.app`, and could neither update apart from the app nor outlive its deletion.
- **Update lock**: `~/.gooko/server/update/update.lock`, a kernel lock. Node opens it with `O_EXLOCK | O_NONBLOCK`
  (`src/lock.ts`, `apps/desktop/electron/server-install.ts`); shell uses `/usr/bin/lockf` (`scripts/launchd.sh`). On
  Linux `src/lock.ts` has util-linux's `flock` lock an open file: the lock is the process's, and no child inherits it.
- **The standalone server**: the package in `~/.gooko/server/release` on a Linux machine, under a systemd user unit
  (`src/standalone/systemd.ts`). Its unit's `KillMode=process` and `GOOKO_SERVICE_RESTART=signal` are what its self-update
  relies on: with another kill mode the restart would end the updater.
- **Pinned transport**: `apps/desktop/electron/transport.ts` races candidate addresses
  (`HAPPY_EYEBALLS_STAGGER_MS = 400`), checks the leaf certificate's SHA-256 on `upgrade`, caps a frame at 16 MiB
  (`maxPayload`) and drops a socket silent for `QUIET_TIMEOUT_MS = 40_000`.

## Invariants

- **I1 Only the entries import Electron as a value.** `apps/desktop/electron/main.ts` and
  `apps/desktop/electron/preload.ts` do; every other module uses `import type` and gets Electron through
  `createMainRuntime` or its own parameters. Under plain Node the `electron` package exports a path string, so a value
  import anywhere else breaks every test that loads that module.
- **I2 The preload is one file that requires only `electron`.** The window is sandboxed, and a sandboxed preload
  cannot load anything else. `assertSelfContainedPreload` fails the build otherwise. Keep the preload's imports to
  types and `electron`.
- **I3 What the main bundle leaves external is shipped.** `ELECTRON_MAIN_DEPS` (`ws`, `htmlparser2`, `ipaddr.js`) are
  not bundled; `apps/desktop/scripts/package.mjs` stages them from the same list. A new runtime dependency of the main
  process is either bundled or added to that list.
- **I4 Renderer sandbox.** The window keeps `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. The
  app holds the single-instance lock, prevents `will-attach-webview`, and grants only `clipboard-sanitized-write` and
  `fullscreen`, to the main frame of Gooko's own page (`apps/desktop/electron/desktop-policy.ts`). `will-navigate`
  stays on Gooko's page and `setWindowOpenHandler` denies every window.
  The page's Content-Security-Policy (`apps/desktop/index.html`) allows scripts of its own only, and no plugin, frame,
  `<base>` or native form submit: `base-uri` and `form-action` do not fall back to `default-src`.
  The built page is `gooko-app://app/index.html` (`apps/desktop/electron/own-page.ts`): `servePage` answers its scheme
  with the files of `dist/` and nothing else, and `refuseFileAddresses` cancels every `file://` request of the window. A
  `file://` page could fetch any file the person can read.
  The application menu (`apps/desktop/electron/menu.ts`) is Gooko's own, never Electron's default: Reload, Force
  Reload and Toggle Developer Tools are in it only when `!app.isPackaged`, and those roles are the only way their
  shortcuts exist.
- **I5 Every IPC handler checks `trusted(event)`**: the sender is the window's main frame showing Gooko's own page.
  The local credential's `secret` (`apps/desktop/electron/local.ts`) never goes to the renderer. The main process
  sends it only in `pair_local` and in the `hello` of a pairing pinned to the certificate `local.json` names.
- **I6 IPC goes through the contract.** Handlers register with `handleIpc` and `onIpc`
  (`apps/desktop/electron/ipc-main.ts`) and `requireEveryChannel` takes the channels they return, so `tsc` refuses a
  channel nobody answers. `scripts/biome/typed-ipc.grit` refuses a bare `ipcMain.handle` or `ipcMain.on`. Arguments
  arrive as `unknown` and are validated in the handler.
- **I7 The app never replaces a checkout's server.** `installedServer()` reports `mode: "source"` when the LaunchAgent's
  `ProgramArguments` are not the app's copy, or cannot be read; install and removal refuse that mode.
  `own_launchd_only` in `scripts/launchd.sh` refuses to call the real `/bin/launchctl` when `$HOME` is not the
  account's own home.
- **I8 A desktop update is verified before it is used.** A download is at most `MAX_DOWNLOAD_BYTES` (512 MiB) and must
  match the release's exact size and SHA-256; a delta manifest likewise. Archive and manifest paths with `..` are
  refused. `parseDesignatedRequirement` refuses an ad-hoc signature, and the staged app must satisfy the running
  app's requirement. An app under `/AppTranslocation/` or `/Volumes/` does not install. The release comes from the
  public feed only, and every download is `https://` (`openDownload` in `apps/desktop/electron/http-download.ts` refuses
  anything else).
- **I9 The swap is atomic and rolls back.** The script of `buildAtomicSwapScript` waits up to 20 s (100 × 0.2 s) for
  `OLD_PID`, moves the app to `TARGET_APP.prev.OLD_PID`, moves the staged app in, and moves the backup back if that
  fails. It then runs `lsregister -f` and opens the app.
- **I10 `delta-update.ts` reads and writes `.asar` through `original-fs`.** Electron's `node:fs` treats an `.asar` as a
  directory. The module is loaded lazily with `createRequire`, falls back to `node:fs` outside Electron, and
  `original-fs` stays external in the bundle.
  `applyDeltaUpdate` runs in the main process while the window is in use: its file work and decompression are
  asynchronous. Only `buildDeltaPack`, which the publish script runs, is synchronous.
- **I11 Server update order.** `src/update/engine.ts` runs preflight, prepare (beside the live install), `wait_idle`
  (which takes the hold), `backup`, `switch`, `restart`, `health`, and `rollback` when health fails. Nothing live is
  touched before the hold is taken. Health waits `DEFAULT_HEALTH_TIMEOUT_MS = 120_000` (plus
  `FORCED_DRAIN_MS = 180_000` when turns were still running), asking every `DEFAULT_POLL_MS = 2_000`. After a rollback
  from a release that changed the schema, the previous server puts the run's backup back before it opens the database,
  and keeps the newer one (`src/update/rollback-db.ts`); at any other time a newer database is refused.
- **I12 The copy being replaced never replaces itself.** `launchUpdater` (`src/update/control.ts`) starts the updater
  detached, outside the service's process tree; for the app's copy, `appRunner` runs it with the newer app's Node and
  server tree.
- **I13 A dead updater frees the hold.** While held, the server checks every 5 s (`watchMs`) whether an update still
  holds the lock, and releases the hold when none does.
- **I14 LaunchAgent timing chain.** `ThrottleInterval` 30 and `ExitTimeOut` 180 in both plists (`scripts/launchd.sh`,
  `apps/desktop/electron/server-install.ts`); both wait up to 190 s for a `bootout` to finish. The app loads its own
  copy again when it finds the plist there and the job unloaded (`reloadService`, at start and on each status check),
  at most once every `RELOAD_EVERY_MS` (5 min), and never while the service is disabled, the update lock is held, an
  install or removal of its own runs, or a server answers on the local port. A checkout's service it leaves alone.
- **I15 `detectService` checks the pid.** Children inherit `XPC_SERVICE_NAME`, so the label counts only when
  `launchctl print` reports `process.pid` or `process.ppid` (`src/update/control.ts`).
- **I16 Pin before use.** `openPinned` terminates the socket on `upgrade` when the leaf fingerprint differs and never
  resolves an unverified socket. One exception, `pairWithCode` (`apps/desktop/electron/transport.ts`; on iOS
  `GookoConnection.pair(digits:at:deviceName:)`): it takes the certificate shown, sends only the start of the exchange over
  it, and pins it and names the device only after the server's proof (`src/pairing-code.ts`). A pairing link is at most 8192 characters and its addresses are `wss://` without
  user info. Addresses the host announces in `welcome` are saved with the pairing (`pairing.bin`), at most
  `MAX_CANDIDATE_URLS` (16); each is still opened through `openPinned`.
- **I17 The error log holds no content.** `desktop.log` (`apps/desktop/electron/error-log.ts`; `~/Library/Logs/Gooko` on
  a Mac) takes errors of the window and the main process. A message may quote a conversation, a path or a secret, so
  `describeError` writes only messages it knows as the engine's or React's own, and of a stack only function names and
  places in the app's own files. Whatever else is logged there is a fixed text with codes, never a value from outside.
- **I18 macOS asks for `Gooko Server.app`, whatever the server runs.** For a protected app or folder, macOS looks at the
  responsible process, which is the launcher of that bundle for the server and everything it starts. A usage description
  missing from the bundle's `Info.plist`, or a hardened-runtime entitlement missing from its signature
  (`apps/desktop/build/entitlements.mac.plist`), is a refusal without a prompt. Reminders and Calendar need
  `NSRemindersFullAccessUsageDescription`, `NSCalendarsFullAccessUsageDescription` and
  `com.apple.security.personal-information.calendars` (it covers both), Shortcuts (Apple events to Shortcuts Events)
  `NSAppleEventsUsageDescription` and `com.apple.security.automation.apple-events`; `gooko-mac-apps`
  (`apps/desktop/scripts/gooko-mac-apps.swift`) reaches them from inside the bundle. Changing the bundle's identifier or
  signing identity makes macOS ask everyone again.
- **I19 Only this computer lets agents in.** The switch of `apps/desktop/electron/machine-access.ts` is kept in the app's
  own window state with the pairing it was made for, is off by default, and is changed by the window alone: no message
  from the server may turn it on, and a new pairing starts without it. The app starts nothing but `pi-env`'s daemon
  out of its own bundle, only on the pinned connection, and ends it with the connection. What the server sends before the
  daemon runs is kept for it: the server speaks first.

- **I20 The page's address is where its data is.** The browser keeps localStorage (theme, language, sidebar, unsent
  drafts) and the zoom by address. `movePageStorage` (`apps/desktop/electron/page-storage.ts`) copies them once from the
  `file://` address of 0.5.1 and before, ahead of the first window: `revealWindow` opens none until it is done (`windowsMayOpen`). It
  overwrites nothing and leaves the old copy, and `pageStorageMoved` in `window-state.json` is set only when it worked.
  Another change of `pageUrl` needs the same. It reads the old page out of the `.asar`, which the fuse
  `GrantFileProtocolExtraPrivileges` allows: turned off, every setting is lost without an error.

## Before you change it

- [ ] Added an import to a module under `apps/desktop/electron/`? It is `import type` for Electron (I1), and the
      preload still passes `assertSelfContainedPreload` (I2).
- [ ] Added a main-process dependency? Decide: bundled, or in `ELECTRON_MAIN_DEPS` (I3).
- [ ] Added an IPC channel? It is in `apps/desktop/electron/ipc-contract.ts`, the preload and a handler that checks
      `trusted(event)`; `tsc -p apps/desktop/tsconfig.electron.json` passes.
- [ ] Changed `ExitTimeOut` or a `bootout` wait? Change it in both plists (I14).
- [ ] Changed `apps/desktop/electron/identity.json`? Check `scripts/launchd.sh`, the `AssociatedBundleIdentifiers` of
      both plists and the restart command in `src/prompt.ts`. The server's copy ships the file (`SERVER_PARTS` in
      `apps/desktop/scripts/server-bundle.mjs`).
- [ ] Changed `src/update/engine.ts`? Everything it touches is still a port of `UpdatePorts`, and every failure before
      the restart releases the hold (`undo`).
- [ ] Reaching another protected app or folder of macOS? Its usage description and entitlement are on
      `Gooko Server.app` (I18), and `apps/desktop/scripts/app-smoke.mjs` looks for the words.
- [ ] Changed where files sit in the packaged app? Update from an older build once by hand, full and delta: the
      layout inside the `.asar` is not covered by a test.

## Pitfalls

- **Quarantine stops launchd.** A server copied out of a downloaded app carries `com.apple.quarantine`. Verify with
  `codesign --verify --deep --strict` first, then remove the attribute.
- **`launchctl bootout` returns early.** `bootstrap` fails until the old job is gone: the server install polls
  `launchctl print`.
- **launchd's PATH is the plist's.** Both plists write only a fixed one; a server launchd started takes the login
  shell's PATH (`src/login-path.ts`) at the top of `src/main.ts`, before anything spawns a child and within 8 s.
- **Late socket errors.** A socket that lost the race is terminated and may still emit `error`; `openPinned` keeps a
  permanent no-op `error` listener.
- **`__dirname` is not there.** The sources are ES modules: use the `dirname` passed to `createMainRuntime`
  (`import.meta.dirname` in `apps/desktop/electron/main.ts`).

## Tests

- `pnpm verify`: `test/electron-runtime.test.ts`, `test/desktop-app-menu.test.ts`, `test/desktop-updater.test.ts`,
  `test/desktop-public-release.test.ts`, `test/desktop-server-install.test.ts`, `test/pairing.test.ts`, `test/pairing-code.test.ts`,
  `test/launcher.test.ts`, `test/lock.test.ts`, `test/update-app-source.test.ts`,
  `test/update-engine.test.ts`, `test/update-service.test.ts`, `test/update-system.test.ts`, `test/machines.test.ts`.
- `pnpm test:macos`: the launchd, lock and updater suites on a Mac, including the delta update under real
  Electron (`test/desktop-updater.test.ts`).
- CI (`app` job): `apps/desktop/scripts/app-smoke.mjs` starts the packaged app's copy of the server and checks that
  `Contents/Resources` carries `THIRD_PARTY_NOTICES.txt`, `LICENSE.electron.txt` and `LICENSES.chromium.html`
  (`apps/desktop/scripts/third-party-notices.mjs`, `test/third-party-notices.test.ts`);
  `apps/desktop/scripts/electron-smoke.mjs` starts the bundled main process and checks that the preload bridge
  answers and that what a page at the old `file://` address kept has come along.
