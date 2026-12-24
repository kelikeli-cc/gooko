# Files and security

## Scope

Read this before changing `src/files/`, the desktop file proxy (`apps/desktop/electron/file-proxy.ts`,
`apps/desktop/electron/pinned-https.ts`, `apps/desktop/electron/file-upload.ts`,
`apps/desktop/electron/file-disk-cache.ts`, `apps/desktop/electron/file-copies.ts`), the OS bridge (`apps/desktop/electron/os-bridge.ts`,
`apps/desktop/electron/open-in-apps.ts`, `apps/desktop/electron/file-apps.ts`,
`apps/desktop/electron/blocked-open-exts.json`, `apps/desktop/electron/safe-preview-exts.json`), how a kind of file is
previewed (`src/shared/file-preview.json`) or `apps/ios/Gooko/Store/FileCache.swift`.

## Vocabulary

- **Blob store**: content-addressed files at `~/.gooko/files/blobs/<aa>/<sha256>` (`blobPath` in
  `src/files/blobs.ts`). A blob has no extension and mode `0400`; its folders are `0700`. Copies prefer an APFS clone
  (`COPYFILE_FICLONE`) and fall back to a plain copy across volumes.
- **Sentinel `file_refs.entry_id`**: a reference that is not a message yet: `__staged__`, `__draft__`, `__first__`,
  `__avatar__`, `__cmd:<key>` (`src/files/store.ts`). It keeps a file from the sweep and records who owns it.
- **`gooko://files/<64-hex>`** names an immutable stored file. **`gooko://fs?kind=...&path=...`** names a live file or
  folder in a workspace on the host.
- **Preview kind**: `filePreviewKind` (`src/shared/file-preview.ts`) names a file's kind from its name, else its media
  type, by the table `src/shared/file-preview.json`. The server's thumbnails, the desktop app and iOS (which ships the
  same JSON) read it, so how a new extension is previewed is said there and nowhere else, as is the extension a media
  type gets (`mediaTypes`).
- **Disposition**: `resolveDisposition` (`src/files/types.ts`) decides `inline` or `attachment` for both `/v1/files/:id`
  and `/v1/fs`. `SVG_SANDBOX_CSP` is `default-src 'none'; style-src 'unsafe-inline'; sandbox`.

## Invariants

- **I1 Blobs are immutable; Pi gets its own copy.** A blob is always `0400` with no extension. A file handed to Pi is
  cloned by `materializeAttachmentForPi` into `~/.gooko/sessions/<convId>/attachments/` and set to `0600`. In
  `apps/desktop/electron/os-bridge.ts`, `gooko:openLocalPath`, `gooko:openInApp`, `gooko:openFileInApp`,
  `gooko:quickLook` and `gooko:revealInFinder` refuse any path inside `~/.gooko/files/` (`isInsideGookoFilesCas`, checked on the resolved path and the real path).
- **I2 Magic bytes decide the type; sizes are capped.** The client's `Content-Type` and the extension are hints only
  (`sniffMimeFromBytes`). Caps in `src/files/types.ts`: `MAX_UPLOAD_BYTES` 500 MiB for any attachment and
  `MAX_MESSAGE_FILES` 12 per message; `MAX_AVATAR_SOURCE_BYTES` 30 MiB (`AVATAR_MAX_PX = 512`);
  `MAX_INLINE_PI_IMAGE_BYTES` 5 MiB; and for the copy kept of a host file a reply links, `MAX_KEPT_FILE_BYTES` 50 MiB
  or `MAX_KEPT_VIDEO_BYTES` 200 MiB (only for a file whose bytes are a video). The apps read the attachment limits from
  `welcome` (`HostInfo.uploads`) and have no numbers of their own; without them they refuse nothing and the server
  does. An app reads an attachment from disk as it sends it, never whole into memory. A ref with role `upload` or
  `avatar` is stored with `source_path` `null`.
- **I3 Upload quotas** (`src/files/http.ts`): `MAX_CONCURRENT_HTTP_UPLOADS = 64`,
  `MAX_CONCURRENT_UPLOADS_PER_USER = 16`, `MAX_USER_STAGED_BYTES` (`MAX_MESSAGE_FILES` of `MAX_UPLOAD_BYTES`) and `MAX_USER_STAGED_REFS = 5_000` per person,
  `UPLOAD_IDLE_TIMEOUT_MS = 60_000`. A whole request may take an hour (`REQUEST_TIMEOUT_MS` in `src/server-listen.ts`,
  6 on iOS, whose requests end after a minute without progress): Node's own 5 minutes cut a large file off on a slow uplink. An app stops the upload of a file taken
  out of the composer, and the server drops what came of it.
- **I4 `/v1/fs` cannot follow a symlink out or block on a FIFO.** Order: `resolveAllowedFsPath`, then `mayReadPath` on
  the real path, then open with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK` (a symlink swapped in fails with `ELOOP`; a FIFO
  never stalls a libuv thread). A folder listing holds at most `MAX_DIR_ENTRIES = 500`.
- **I5 Ownership on every write; model-written URIs are untrusted.** Every request that takes file ids goes through
  `resolveOwnedFiles` (`src/files/store.ts`), which never trusts a size, media type or source path from the client.
  `rewriteAssistantMarkdown` (`src/files/projection.ts`) drops a `gooko://files/<id>` the reader does not own, a
  `gooko://fs` path that fails `mayReadPath`, and every other `gooko://` URI (such as `gooko://pair#...`).
- **I6 The sweep.** Its grace is `DEFAULT_GC_GRACE_MS`, 7 days (`src/files/gc.ts`). Writing a blob that already
  exists touches the existing file (`utimes`) so the sweep sees it as fresh; the temporary file is removed, never
  moved over it.
- **I7 Desktop proxy and cache.** `apps/desktop/electron/pinned-https.ts` keeps one
  `https.Agent({ keepAlive: true, maxSockets: 8, maxCachedSessions: 0 })` per fingerprint, and sends nothing
  (`req.end()` or `req.flushHeaders()`) until the leaf fingerprint is verified. The disk cache
  (`apps/desktop/electron/file-disk-cache.ts`) holds `MAX_DISK_CACHE_BYTES` 200 MiB, prunes to 160 MiB, writes files
  `0600`; `apps/desktop/electron/file-proxy.ts` caches a file only up to `MAX_CACHEABLE_FILE_BYTES` 10 MiB. An SVG
  served from the cache carries `SVG_SANDBOX_CSP` like one served from the network. Cached files never expire, so a
  change to how a thumbnail is made needs a new key there (`-thumb2`) and in iOS's `FileCache` (`.thumb2`).
- **I8 Opening files with the OS.** `gooko:openLocalPath` checks `apps/desktop/electron/blocked-open-exts.json` against
  both `path.resolve` and `realpathSync.native`, with no `isFile()` gate, so `.app`, `.pkg` and `.workflow` bundles are
  caught; it also refuses a regular file with any execute bit (`(mode & 0o111) !== 0`). `gooko:openInApp` opens only a
  folder, only on the server's own Mac, and only in an app of the table in `apps/desktop/electron/open-in-apps.ts`,
  launched by its bundle identifier (`open -b`); `gooko:openInApps` lists the table's apps Launch Services finds by the
  same identifiers, under the same conditions, and launches nothing. `gooko:openMediaInApp` accepts
  only extensions in `apps/desktop/electron/safe-preview-exts.json` and writes the preview `0600`.
  `gooko:openFileInApp` ("Open with") and `gooko:quickLook` take a path only when the server is on this Mac, else the
  file's `gooko-file://` addresses: `apps/desktop/electron/file-copies.ts` fetches a `0600` copy (I9). They skip the blocked extensions and the execute bit because nothing is run: the
  app comes from the table in `apps/desktop/electron/file-apps.ts` and must read that kind of file, so a script reaches
  an editor and never Terminal. Do not add a terminal or a script runner to that table. On iOS, `FileCache`
  keeps `maxDiskBytes` 100 MiB on disk (a file used in the last two hours stays: it may be open) and 40 MiB in memory, and opens a file through a hard link at
  `open/<id>/<sanitizedDisplayName>`. It decodes a tall picture by its width, never past 16,384 pixels long or 12
  million in all (`decodedLongSide`), and for a small box only its top square (`topOnly`).
- **I9 A large file never goes through memory whole.** The main process streams a copy or a download to a `.part` file
  and renames it when complete; the window passes addresses, never bytes. Copies stop at `MAX_COPIES_BYTES` 2 GiB, each
  and in all, and are pruned after a day; a download goes where the save panel says and is marked with
  `com.apple.quarantine`. iOS writes originals to disk and maps them. A picture over `maxImagePixels`
  (`src/shared/file-preview.json`, four bytes a pixel once drawn) is not drawn whole: its thumbnail or a card stands
  in, and the server never sends such an original as a thumbnail (`src/files/thumbs.ts`). Text is cut before it is laid
  out: `MAX_TEXT_LINES` and `markdownStart` (`apps/desktop/src/files/fileSource.ts`), `isHighlightable` for colors, and
  the first 2 MB on iOS.
- **I10 An export holds only the person's own things, and nothing that gives access.** `GET /v1/export` takes no user:
  it exports whoever the device belongs to, an owner too, and stops when the device is removed. `src/export/archive.ts`
  names each thing it takes, so what is not named stays out: saved secrets, sign-ins, devices, integrations, a
  project's `env`, and scripts. It skips hidden files and follows no symlink. The ZIP is written to the connection as it
  is read (I9), so it has no `content-length`: an error must cut the connection, never end the answer, or an app
  would take half an archive for a whole one.

## Before you change it

- [ ] A new request that takes a `fileId`? Pass it through `resolveOwnedFiles` and keep the sentinel ref's life cycle
      (create, move to the entry id, delete).
- [ ] A new inline media type or HTTP route? Check `x-content-type-options: nosniff`, `resolveDisposition`, and the
      headers of a response served from the desktop cache.
- [ ] A write helper in `src/files/store.ts`? Do not open a nested `BEGIN`: callers wrap it in the `appendEntries` or
      draft transaction.
- [ ] How a `gooko://` link is read or turned back into a path (`src/shared/gooko-uri.ts`)? The server and the desktop
      share it; iOS has its own (`GookoURI` in `apps/ios/Gooko/Network/FileObject.swift`), so put the case in
      `test/fixtures/gooko-uris.json`, which both run.
- [ ] The Markdown rewrite (`src/files/markdown-rewrite.ts`)? It must skip `code` and `inlineCode` nodes, and
      `encodeGookoFsPath` must keep percent-encoding `(` `)` `'` `*` `!`.

## Pitfalls

- **TLS 1.3 session reuse loses the certificate.** Without `maxCachedSessions: 0`, a resumed session can leave
  `getPeerCertificate()` without the leaf, and the pin check has nothing to compare.
- **Filtering blocked extensions with `isFile()`.** A bundle is a folder; gating on `isFile()` lets `.app` and
  `.workflow` through to LaunchServices, which runs them.
- **An upload cut off mid-stream.** The request may emit `close` without `aborted` when `!request.complete`. Clean up
  in both, and remove the temporary file only after the writer has closed (`unlinkAfterClose` in `src/files/http.ts`).

## Tests

- `pnpm verify`: `test/files-core.test.ts`, `test/files-http.test.ts`, `test/files-markdown-rewrite.test.ts`,
  `test/files-projection.test.ts`, `test/heic.test.ts`, `test/video.test.ts`, `test/avatar-store.test.ts`;
  pinned HTTPS and the desktop disk cache in `test/transport-perf.test.ts`; the "Open in" apps in
  `test/desktop-open-in.test.ts`; the file menu, "Open with" and Quick Look in `test/desktop-file-actions.test.ts`; tall
  thumbnails in `test/file-thumbs.test.ts`; preview kinds, tables and encodings in `test/desktop-file-preview.test.ts`.
- `pnpm verify:ios`: `apps/ios/GookoTests/FileCacheAndURITests.swift`, `apps/ios/GookoTests/FilePreviewTests.swift`.
