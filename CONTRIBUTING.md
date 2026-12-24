# Contributing

Thanks for helping. Gooko is a small project with one maintainer, so please open an issue before a large change.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Set up

```bash
pnpm install
pnpm verify:changed  # run it before every pull request: pnpm verify, plus what your changed paths call for
pnpm verify          # type check, lint, guard, tests
pnpm verify:ios      # iOS formatting and unit tests (swift-format, Xcode, XcodeGen)
pnpm desktop:dev     # the desktop app against a running server
```

[docs/install.md](docs/install.md) explains running a server; [docs/testing.md](docs/testing.md) how the tests are
organised. `AGENTS.md` holds the rules coding agents follow here, and they apply to people too.

## Pull requests

- One change per pull request, with a short description of what and why and how you checked it.
- Changes written with a coding agent are welcome under the same rules. Read the diff before you open the pull
  request, and write at least a sentence of the description yourself: what the change does and why you want it. "The
  checks pass" is not how you checked it: say what you ran or used and what you saw (the bug before and gone after,
  the feature in use). A pull request nobody has read is closed.
- Commit messages: `type: description` or `type(scope): description` (`feat`, `fix`, `chore`, `docs`, `test`,
  `refactor`, `perf`, `build`, `ci`, `ui`, `copy`); the commit hook checks it.
- Keep the repository generic: no real names, hostnames, private IPs, home paths or company and project names in
  code, tests, docs or commit messages. Examples use `alice`, `acme/app`, `/Users/me`, `host.local`,
  `192.168.1.x` and `@example.com`. `scripts/guard.mjs` checks for most of this.
- Interface text: add the English in `apps/desktop/src/locales/en.json` and its Chinese in `zh-CN.json`; a new
  language is one more JSON file there (`apps/desktop/src/locales/README.md`). `pnpm i18n check` runs in `pnpm verify`.
- Interface changes follow [docs/design-system.md](docs/design-system.md); add a screenshot of light and dark.
- The icons in `apps/desktop/src/icons/central.tsx` come from a licensed set (Central Icons) that only the maintainer
  can generate from, so you cannot add one there yourself: ask for the icon in your issue or pull request, or draw it in
  the same style.
- New dependencies need a reason; their licenses must pass `pnpm licenses:check`.
- Redact logs and screenshots before you post them.

By contributing you agree that your contribution is licensed under the Apache License 2.0.

## Security problems

Report them privately: see [SECURITY.md](SECURITY.md).
