---
name: gooko-i18n
description: Write, edit, translate, or review interface copy across Gooko (Desktop locales, iOS Localizable.strings, Electron main-text.ts, and server clientError messages) following Gooko's UX writing specification and glossary. Use whenever adding, changing, or auditing user-facing strings, subtitles, hints, errors, or translations.
---

# Gooko i18n & UX copywriting

The full specification is in `docs/i18n.md` and the canonical machine-readable glossary is in
`apps/desktop/src/locales/glossary.json`. Always check both before inventing a new term or translating existing ones.

## Where interface copy lives

- **Desktop renderer:** `apps/desktop/src/locales/en.json` (source of truth), `apps/desktop/src/locales/zh-CN.json`
  (kept 100% complete), and generated `apps/desktop/src/locales/params.d.ts` (`pnpm i18n gen`). In React components call
  `useT()` (from `apps/desktop/src/i18n.ts`) so language switches re-render and `{param}` names are type-checked; inside
  `apps/desktop/src/components/ui/` call `useUi()` (from `apps/desktop/src/uiText.ts`); in Settings screens use
  `<SettingsPageHeader>` / `<SettingsSectionHeader>` (`apps/desktop/src/views/settings/SettingsHeader.tsx`).
- **iOS app:** `apps/ios/Gooko/Resources/en.lproj/Localizable.strings` (source of truth) and
  `apps/ios/Gooko/Resources/zh-Hans.lproj/Localizable.strings` (never put `·` inside iOS `.strings` values —
  `apps/ios/GookoTests/AppLanguageTests.swift` forbids it).
- **Electron main process:** `apps/desktop/electron/main-text.ts` (`say()` / `sayIn()`), with language persisted in
  `apps/desktop/electron/window-state.ts`.
- **Server errors & notices:** `src/local-text.ts` (`say`, `localizer`, `pick`, `LocalText`) and `src/client-errors.ts`
  (`clientError(en, zh)`). Interactive RPCs/HTTP use `client.language` / `Accept-Language`; background notices use
  persisted client UI language (`src/reply-language.ts`). Clients never parse server text: what a note is about (its
  routine, who passed it on) travels in structured `details`, so text the model or the person reads can be localized.
- **Release notes / changelog:** `docs/releases/<version>.md` (`## English`, `## 简体中文`; checked by
  `scripts/release-notes.mjs`; format and example in `docs/releases/README.md`). An optional opening sentence, then short
  bullets, grouped under `### New` / `Improved` / `Fixed` / `Update notes` (`新增` / `改进` / `修复` / `更新须知`) when
  there are many, the same groups in both languages. Only `**bold**` and `` `code` `` inline; anchors are
  `- **Anchor:** …` and `- **锚点**：…` (Chinese colon outside the bold). Say what changed for the person updating:
  never commit hashes, PR numbers, file paths, internal refactors, or `"bug fixes and improvements"` filler.

## Rules agents most often break

1. **Subtitle Three Tests:** Before adding a page subtitle, section description, dialog description, or row hint, cut it
   if it repeats the heading, mirrors the visible fields/controls below it, or exposes internal implementation details.
2. **Period Rule:** No trailing `.` or `。` on titles, buttons, labels, tooltips, empty states, status pills, toasts,
   error lines, or single-sentence subtitles/hints. Use periods on every sentence only inside multi-sentence body
   paragraphs (2+ full sentences), or Apple OS permission prompts (`InfoPlist.strings`).
3. **Punctuation & typography:**
   - **English:** US English, sentence case everywhere (including iOS), curly `’` and `“ ”`, single `…` (never `...`).
     Do not overuse em-dashes (`—`) as a default cause–action joiner — prefer two short sentences or a comma.
   - **Simplified Chinese:** Full-width punctuation, `「」` for UI labels/menu paths/names (`「设置 → 电脑与设备」`),
     single `…` (never `……` or `...`), half-width space between Chinese and Latin letters/digits (no space before `%` or
     next to full-width punctuation). Address the person as `你` (never `您` or `用户`).
   - **Ellipsis (`…`) restraint:** Keep `…` on in-progress labels (at the end), open-ended chat/writing prompts, macOS
     menu bar commands, and contrast menu items that launch a system picker or secondary input; omit it on page/card
     buttons (`Export` / `导出`, `Pair again` / `重新配对`), navigation items (`Project settings` / `项目设置`), and
     search/form placeholders (`Search` / `搜索`). Keep EN and ZH symmetric (`pnpm i18n check` enforces it).
4. **No positional language:** Never write `above`, `below`, `on the right`, `under`, `上方`, `下方`, `右上角`, `右侧` —
   name the control or screen instead.
5. **Beginner-friendly, zero AI-slop, unified glossary:**
   - Call assistants by `{name}` or `assistant` / `助手` (never `Agent`, `Coding Agent`, `智能体`, or role titles; also
     avoid `"main assistant"` — `test/naming.test.ts` checks this).
   - The machine Gooko runs on is `this computer` / `这台电脑` when the person sits at it and `{host}` (its name) from
     another computer (`useHostPlace`); never `host` / `主机`. `设备` / `device` covers phones and computers together;
     `Mac` only where the sentence is about macOS itself (docs/i18n.md).
   - Use canonical terms from `apps/desktop/src/locales/glossary.json`: `应用集成` / `集成` (not `外部工具` or
     `MCP 连接`), `基础分支` (not `基线分支`), `安全校验码` (not `证书指纹`), `已移除` (not `已撤销` / `吊销`),
     `跟进` / `检查` (not `待跟进线索` / `巡检`), `快捷指令` (not `动作`), `废纸篓`
     (not `回收站`), `Pair again` (not `Re-pair`), `Token` capitalized in Chinese, `worktree` lowercase in Chinese.
   - Keep `chat.step.running.*`, `chat.step.done.*`, and iOS `tool.verb.*` aligned with `test/fixtures/step-words.json`
     and `test/fixtures/tool-words.json`.

## Workflow & verification

- Adding or editing desktop keys: update `en.json` and `zh-CN.json` (and `glossary.json` `areas`/`notes` if introducing a
  new prefix or ambiguous short label), then run `pnpm i18n gen && pnpm i18n sort && pnpm i18n check`.
- Batch translating a new language: `node scripts/i18n.mjs missing <lang> --json` emits the AI-friendly glossary batch
  with `rules`, `doNotTranslate`, `terms` + `avoid`, and per-item `placeholders`; merge back with
  `pnpm i18n merge <lang> <file>`.
- Before finishing: run `pnpm verify:changed` once. It runs `pnpm verify` (TypeScript, Biome incl.
  `scripts/biome/visible-text.grit`, `scripts/guard.mjs`, `scripts/i18n.mjs check`, and all tests) and what the changed
  paths call for, such as the iOS tests.
