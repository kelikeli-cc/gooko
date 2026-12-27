---
name: gooko-ui
description: Build or change Gooko desktop interface code (apps/desktop/src) — a component in components/ui, a screen, a dialog, a menu, a toast — with Base UI and StyleX, the way the rest of the app does it. Use before adding or restyling a control, a floating layer or user feedback in the desktop app.
---

# Gooko desktop UI

The look and the rules are in `docs/design-system.md`; this is how to write the code. `pnpm verify` runs
`scripts/guard.mjs`, which checks most of what follows.

## Where things go

- `apps/desktop/src/components/ui/`: shared controls (Button, TextButton, TextField, Field, Select, Card, CardRow, Menu, Dialog, Tooltip, Toaster…).
  One file each, named after the component, no suffixes.
- A component for one feature lives beside the screen that uses it (`views/routines/ScheduleRow.tsx`,
  `views/settings/SkillGrid.tsx`), not in `components/ui`.
- Interface words go through `useT()` in React components (so they re-render on language switch and `{param}` names are
  type-checked via `pnpm i18n gen`) with matching keys in `apps/desktop/src/locales/en.json` and `zh-CN.json`; inside
  `components/ui`, use `useUi()` from `@/uiText`; in Settings screens, use `<SettingsPageHeader>` /
  `<SettingsSectionHeader>` (`views/settings/SettingsHeader.tsx`). Follow `docs/i18n.md`,
  `apps/desktop/src/locales/glossary.json`, and `.agents/skills/gooko-i18n/SKILL.md` (Three Tests before adding subtitles,
  Period Rule, curly `’`/`“ ”` in English, `「」` and CJK–Latin spacing in Chinese, `…`, no AI-slop or layout-direction
  words). `scripts/biome/visible-text.grit` checks JSX text and copy props (use `// biome-ignore lint/plugin: <why>`
  only for non-translatable literals). Comments are English.

## Base UI

- Use `@base-ui/react` for anything with behavior: focus, keyboard, floating, dismissal, typeahead (Dialog,
  AlertDialog, Menu, ContextMenu, Select, Popover, PreviewCard — wrapped here as `HoverCard`, Tooltip, Toast, Switch,
  Checkbox, NumberField, Progress, ScrollArea, Tabs). Plain elements for the rest (Button, Badge, Card, Kbd).
- Docs: `apps/desktop/node_modules/@base-ui/react/docs/react/components/<name>.md`, or
  <https://base-ui.com/llms.txt>. Check the installed version's docs, not memory.
- Render your own element with `render={<button … />}` or `render={(props, state) => …}`; combine handlers with
  `mergeProps`. To skip Base UI's own handler for one event, `(e as BaseUIEvent<typeof e>).preventBaseUIHandler()`.
- Style state through the `className` function: `className={(s) => sx(styles.row, s.highlighted && styles.on)}`
  (`scripts/guard.mjs` rejects `[data-…]` StyleX selector keys).
- Enter and exit: `away(s)` from `floating.tsx` is true while starting or ending; pair it with
  `floatingStyles.away`. Popups use `floatingStyles.surface`, rows `floatingStyles.row`, and `<Glide />` as the
  list's first child for the highlight that glides between rows.
- A closed Select keeps its listbox in the DOM: check visibility (`el.checkVisibility()`, not `[inert]`/`[hidden]`)
  before treating one as open. `modalIsOpen()` (`components/focusTrap.ts`) says whether a modal dialog is up.

## Screen readers and the keyboard

- A page has one `h1`, a dialog's title is an `h2`, and sections go down from there without a gap.
- A control's name holds what is written on it; what it leads to is its `aria-description`. A value it shows (the
  effort on the model button) is part of the name.
- The list a field works on (`aria-activedescendant`) stays put: options in a `role="group"` with the heading as its
  label, the heading itself `aria-hidden`.
- Something that changes away from the focus is said in a `role="status"` that is there before its text
  (`ReplyAnnouncer`). Never put a streaming reply in one: it would be read over and over.
- A mark drawn as colour or motion only (a dot, a spinner) has words too. No `opacity` on text a person
  reads, except on what is not sent yet: the name of something switched off is `colors.muted`.

## StyleX

- Components take `xstyle` for StyleX overrides (merged last); `className` is for a plain class name only.
- Colors only from `theme/tokens.stylex.ts` (`colors`, `overlay`, `shadows`); the guard counts literals. `--gooko-accent`
  is ink (near black or white). Neutral by default: when a color is allowed, and which one (red is rarely it), is the table in
  `docs/design-system.md` §3. After changing a shared color in `styles/tokens.css`, run `pnpm colors:gen` for iOS.
- A status dot is `<Dot tone>` or, on an avatar or an icon, `<WithDot tone>` (`components/ui/Dot.tsx`); which tone says what
  and where it sits: `docs/design-system.md` §3.
- A new color in `styles/tokens.css` is one line for both themes, `light-dark(<light>, <dark>)`; only a shadow gets a
  second value in the `:root.dark` block. Tints worked out in code (avatar initials) use `oklch()` inside
  `apps/desktop/src/theme/` so their lightness holds across hues (`scripts/guard.mjs` rejects color literals outside `theme/`).
- A text area grows with `field-sizing: content` between a `min-height` and `max-height` in `lh`; no measuring in JS.
- The focus ring comes from `base.css`: write no `outline` for it. A full-width row, and anything a parent cuts off (a `Card
  flush`), only sets `outlineOffset: focusRing.inside`. Tokens are strings: `-token` compiles to `NaN`.
- A part of a conversation has no margin around itself: its parent decides the room (`docs/design-system.md` §4).
- Text takes `fontSize.x` with `lineHeight.x`, a control's height comes from `controlHeight`. Lists in a card are `Card flush`
  with `CardRow`; a label and a hint around a control without its own are `Field` (`docs/design-system.md` §8).
- Borders use longhands (`borderWidth`, `borderStyle`, `borderColor`; enforced by `scripts/guard.mjs`).
- Never `cursor: "pointer"`: `@layer cursor` in `base.css` follows the person's setting.
- Transitions name their properties and stay on `transform`, `opacity` and colors; no `all`, `box-shadow`, `width`
  or `height`. Durations from `motion` in the tokens; reduced motion is handled by `base.css`.
- A spinner carries `data-gooko-spinner` so reduced motion slows it instead of stopping it.
- Ancestor hover: `stylex.defaultMarker()` on the parent, `stylex.when.ancestor(":hover")` on the child.
- No new global CSS. `index.css`, `tokens.css`, `base.css` and `markdown.css` are the only stylesheets.
- Files stay under 800 lines (some have their own budget in the guard).

## Layers

- In-page stacking uses `zIndex.sticky` (10) and `zIndex.header` (20).
- Floating layers portal to `<body>` at `zIndex.overlay` (1000) and stack by DOM order; toasts are `zIndex.toast`
  (1100). `#root` is `isolation: isolate` (`scripts/biome/desktop-ui-rules.grit` rejects native `<dialog>`). A modal
  menu or select puts `floatingStyles.layer` on its Portal, or Base UI's invisible backdrop sits under a dialog.
- A confirm opened from a dialog can sit beside it in the tree: `Dialog` and `AlertDialog` leave Escape to the one
  on top.
- A `Dialog` is marked `data-modal` (`scripts/guard.mjs` ratchets `aria-modal`). Esc handlers elsewhere check
  `modalIsOpen()` or an open `[data-menu]:not([data-ending-style])` (the `menu` role is on `Menu.List` inside the
  popup) before acting.

## Feedback

Pick the first that fits (`docs/design-system.md` §9):

1. Nothing: the result is on screen (row gone, switch moved, dialog closed).
2. In place: a visible copy button turns into a check — `useCopyFeedback()` (`copy(text)`, or `mark()` after
   copying something else).
3. Beside it: a dialog's `error` prop; an `AlertDialog` shows a rejected `onConfirm`'s message by itself, so let
   the promise reject instead of catching and toasting.
4. A toast (`toast`, `toast.success/error/info` from `@/components/ui/Toaster`): undo or another action, a menu or
   shortcut action, a background failure with no place on screen.

## Check

- While working: `pnpm check` (types, biome, guard, i18n; 15 seconds); `npx biome check --write apps/desktop/src` fixes
  formatting. When done: `pnpm verify:changed` once; it already runs `pnpm verify`, so do not run the parts again.
- Look at it only when the look or the interaction changed: build, open the app, and check the states the change
  touches (light and dark, keyboard, a narrow window, as they apply).
