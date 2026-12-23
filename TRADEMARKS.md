# Name and artwork

Gooko's code is open source under the Apache License 2.0. Its name and artwork are not:

- the name **Gooko** as the name of an app or service;
- the app icon (`apps/desktop/build/Gooko.icon`, `apps/ios/Gooko/Resources/Gooko.icon`, `apps/ios/Gooko/Resources/Assets.xcassets`);
- the **Gooko** and **Starlight** characters and their pictures (`apps/desktop/src/assets/`,
  `apps/desktop/electron/avatars/`, `apps/desktop/public/`).

You may build and run Gooko for yourself, change it and talk about it by name. If you publish your own build of it, or a
fork, give it another name and another icon, and replace the characters. The code that draws generated avatars
(`src/avatar.ts`) is code and is covered by the Apache License.

## Forking

A fork that publishes its own build changes:

- `apps/desktop/electron/identity.json`: the app's and the server's bundle ids and the LaunchAgent label;
- `gookoReleaseFeed` in `apps/desktop/package.json`: the address the desktop app checks for updates;
- `apps/ios/Config.xcconfig` (`GOOKO_BUNDLE_ID`, `DEVELOPMENT_TEAM`), or for a build of your own only, a
  `Local.xcconfig` beside it (gitignored; start from `Local.xcconfig.example`);
- the name, icon and characters in the folders listed above.

`apps/desktop/src/assets/providers/` holds the model providers' logos and `apps/desktop/src/assets/brands/` those of
the services an integration connects to. They belong to those companies, not Gooko artwork: see the README in each
folder and [NOTICE](NOTICE).

Questions: open an issue.
