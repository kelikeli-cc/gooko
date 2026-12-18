# Interface text

`en.json` is the source: every key the desktop app shows, in English. Each other language is a JSON file of the
same keys (`zh-CN.json`); a key a translation lacks shows in English. `glossary.json` holds AI-friendly localization
metadata (`rules`, `doNotTranslate`, `areas`, `terms` with `avoid` negative constraints, and per-key `notes`).
Full copywriting, tone, punctuation, and terminology rules live in `docs/i18n.md`.

`{name}` marks a parameter and stays as it is. A key ending in `One` is the singular of the key without it, used
when a count is 1 (`chat.processTools` / `chat.processToolsOne`). Complete languages (`zh-CN`) keep every key from
`en.json`; optional partial translations for languages without singular forms may omit `*One` keys (`i18nFormat.ts`
falls back to their base key).

## Changing text

Add or change the English in `en.json`, the Chinese in `zh-CN.json` (it is kept complete), then:

```bash
pnpm i18n:gen            # regenerates params.d.ts for compile-time {placeholder} safety in useT()
pnpm i18n:check          # Desktop locales, params.d.ts, Electron main-text, Server src/, and iOS strings + Swift call sites
pnpm i18n:sort           # puts every locale in en.json's key order
```

## Adding a language

1. `node scripts/i18n.mjs missing ja --json > /tmp/ja-batch.json` (from the repository root) gives every key to
   translate, with the glossary (`--from zh-CN` adds the Chinese beside the English).
2. Translate it with any tool or by hand: fill in each item's `text`, or write `{"translations": [{"id", "text"}]}`
   or `{"key": "text"}`. `pnpm i18n:merge ja /tmp/ja-out.json` checks every `{placeholder}` and writes `ja.json` in
   key order.
3. In `apps/desktop/src/i18n.ts`, import `./locales/ja.json` and add it to `LANGUAGES` with the language's name in
   itself.

Review the result in the app: buttons and chips are narrow. Errors the server writes and the main process's few
lines come in English or Chinese only; another language shows those in English.
