# Design system

How the desktop app looks and moves, for anyone changing its interface. `scripts/guard.mjs` and
`pnpm i18n check` check what can be checked; the rest is for review. Some older screens don't follow every rule
yet: bring a screen in line when you work on it, and don't copy what doesn't.

## 1. Tone and layout

Black and white, quiet by default: information first, color only when something needs the person. Light and dark are
tuned separately, not inverted. The window is one sidebar, the conversation, and a panel on the right only when one
is open (a session's details); no second sidebar, so a small MacBook screen keeps room for the conversation.

## 2. Surfaces and shadows

Three levels, no more:

| Level | What | Shadow |
|---|---|---|
| 0 | cards, inputs, triggers, segmented controls | none: a hairline border (`colors.line`) and a slight surface difference |
| 1 | menus, popovers, hover cards, toasts, the command palette | `shadows.pop` (`--pop-shadow`): a hairline ring and one soft shadow |
| 2 | dialogs | `--modal-shadow`: the same ring and a deeper soft shadow |

First-run setup is the one screen in two halves: on the left one thing to do at a time, on the panel color, with 36 px
buttons and the main action first; on the right a picture, on
`colors.stage` with `colors.stageWash`, the only tinted ground in the app, standing in the window as the app's own panel
does. On the welcome screen it is what Gooko does, three scenes in turn
(`apps/desktop/src/views/onboarding/WelcomeScenes.tsx`): an ask, the work, one line back. They are about
building a product, in words that need no code, and show only what works with nothing set up but an account. Its icons are the app's own, in
`colors.muted`: a colored one takes the eye from what the scene says. What follows is timed to its cause (a file comes
over once it is found), and under reduced motion the first scene stays, finished. The dark theme's ground is a step
lighter than the page, and the cards on it (`colors.stageCard`) a step lighter still. During setup it is the app's window
filling in (`WorkspacePreview.tsx`), level with the column beside it, and running off the right with all it says kept inside.
The cards of a step are `colors.tray` without an edge, rounded `lg`; a logo in one stands on a white tile.
What a step holds is centered a little above the middle; a fold at its end hangs from it (`shellStyles.hang`), so opening
it moves nothing. A sign-in takes the step's place instead of opening a dialog, and does not ask what it can tell
(`apps/desktop/src/views/settings/loginFlow.ts`).

No new multi-layer `box-shadow`, and no `backdrop-filter` on things shown often (tooltips, rows, chips). Marks drawn
over photos and video, and the dim behind a drawer, use `overlay` in the tokens: they are the same in both themes.

Corners come from `radii`: `xs` 5 for small marks and compact icon buttons, `sm` 7 for chips, rows and fields inside
a card, `md` 10 for cards and panels, `lg` 14 for popovers and hover cards, `xl` 18 for the composer and what docks on
it, `pill` for capsules. An inner corner is no rounder than its container's. Circles are `"50%"`; a 2–3 px corner on a
hairline mark (a progress segment, a highlight) needs no token. The controls in `components/ui` round by size: a
button 6, a field 6 · 7 · 8 (sm · md · lg), a menu or select 12 with 8 on its rows.

## 3. Color and status

- Every color comes from `apps/desktop/src/theme/tokens.stylex.ts`; the guard counts color literals elsewhere
  (a few files that predate the rule may only lose theirs).
- Readable text has a contrast of at least 4.5:1; `colors.muted` is the lightest text color that does. `colors.hint`
  and `colors.faint` are for decoration (icons, chevrons, separators), never for text a person reads (time stamps,
  shortcuts and button labels included).
- A chat's own colors are its person's bubbles and the send button, with Stop in its place or, lighter, beside it
  (`theme/chatColors.ts`). A session's are neutral and
  Gooko's bubbles navy; an assistant's come from one hue, its avatar's or the one its person chose, made deep enough for
  white text in `src/shared/assistant-color.ts`. Nothing else in the window takes an assistant's color.
- Badges: a normal state (connected, signed in, on, the default) gets no colored pill. At most one badge per row;
  counts, paths and other details are plain muted text. Set them apart by their place first and by `·` only where they
  must share a line: a page full of `·` reads as noise. Prefer a 6 px status dot and plain text
  (`components/StatusText.tsx`; `dot={false}` for a plain attribute) to a colored badge.

**Neutral by default, on both clients.** A screen where nothing has stopped has no color in it but its links:
unread is ink, and a list of rows shows one color at most, amber.
Black, white and gray carry the order: ink for what is read first and for what can be pressed, muted for the rest.
A color is added only when it says one of these, and it always says the same thing:

| Color | Says | Never for |
|---|---|---|
| Blue: `link` | a link in text | something not read yet, a button, a selection, a switch, focus, an icon, a heading, a list whose rows all open something |
| Amber: `warn`, `dotWait` | it has stopped and goes on only once the person acts: a question, a sign-in, a failed task, setup or check, a merge conflict, a limit reached, a message to send again | a result to look at or a task to finish (nothing is stuck); something that goes on by itself (running, pending, reconnecting) |
| Red: `danger` | a control that destroys something; data lost; a server that no longer knows this device | an error, however it is worded; a failed task; a refused field; decline, stop, cancel |
| Green: `ok` | connected; checks passed; an open pull request; done, for the moment after the click | "saved", "on", "allowed" and other normal states |
| Purple: `merged` | a merged pull request | anything else |

- Buttons, selections, focus, the cursor and the desktop's switches are ink. An error line, a refused form and "could not do X, try
  again" are plain ink too: the words say what went wrong, at the place where it did. An icon beside them may be amber.
- Added and removed lines are green and red: a notation, not an alert.
- One definition: `apps/desktop/src/styles/tokens.css`. `pnpm colors:gen` writes the iOS copy from it (`App/Palette.swift`
  and the app's accent color); `scripts/guard.mjs` fails when the copy is out of date or a color is too faint on the
  grounds of either client. Never `.blue`, `.orange`, `.green`, `.red`, `.accentColor` or `UIColor.link` by hand on iOS.
- What iOS draws by itself keeps the system's colors: a switch, a `.destructive` menu item or swipe, the badge of a tab
  and of the app icon. Other swipe actions are gray.

What asks for the person, as a dot or a mark:

| It says | Color | Desktop | iOS |
|---|---|---|---|
| Something to look at: not read yet, or their turn (`yours`) | ink | `Dot` `new` | `AlertTone.new` |
| It has stopped on them (`blocked`) | amber | `Dot` `wait` | `AlertTone.waiting` |
| The server no longer knows this device: pair it again | red | the banner | `AlertTone.unpaired` |

- Everything else stays neutral: what runs (a spinner, a breathing dot), reconnecting by itself, a draft, what is set aside
  or done. A pull request's own colors (`PrMark`, `PrTone`) are its state, not a call for attention.
- Where it sits: before the title, in the row's leading slot; on the top right corner of the picture when the row starts
  with one (an avatar, a folder, a button), cut out of the picture (`WithDot`, `.alertDot`). Never in the column of times
  and counts at the end, which is uneven: dots down a list stand in one line. What runs shows in the leading slot too,
  but at the end of a row that starts with a picture, so that row can say both.
- One signal a row: the dot. The title beside it keeps its weight and color, and no second mark at the end of the row
  repeats it. A pull request's icon in the sidebar is gray; its state has its color in the conversation.
- Dots take `colors.dot*` (`components/ui/Dot.tsx`); amber is brighter there than `warn`, which is for text. One size in rows
  (6 px, 7 pt on iOS), a larger one on a picture. The color never says it alone: the row, its label or its tooltip has the words.
- A count is plain muted digits, one number a row: beside "For you", the tasks stopped on the person, the same ones that have
  an amber dot. The badges the system draws (the
  app icon, the iPhone's tab) keep the system's red.

## 4. Type, icons and numbers

Sizes: 11, 12, 13, 14, 16 and 20 px (the guard refuses others). Two sizes less than 1 px apart read as one, so there
are no halves.

| Size | For |
|---|---|
| 11 | counts, keycaps, tags, group labels in a menu |
| 12 | what stands second: descriptions, times, paths, small buttons; code and paths beside 13 px text |
| 13 | the app's text: names, rows, fields, buttons, the steps of a turn |
| 14 | messages, the title of a dialog |
| 16 | a heading in a document |
| 20 | the title of a page, a large figure |

Weights: 400, 500 for a name, a title or a button, 600 for the title of a page and headings in a document, nothing
else: in Chinese 600 is hardly heavier than 500. Next to its description a name differs by color (`colors.strong`,
`colors.muted`) before it differs by size, and never by 600.

**Icons.** Size and line are worked out from the text beside the icon, not chosen:

- An icon is drawn as high as the text, from the top of its tallest letter to the bottom of its lowest:
  `size = font size × height of the text ÷ 0.751`, 0.751 being the part of its box a Central icon fills (the middle one
  of 70). The text is 0.975 em high in Inter and 0.94 em in Noto Sans SC. Buttons in Material (18 px beside 14), Primer
  and Carbon (16 beside 14) come out at 1.00 to 1.05 of this height, their icons filling more or less of the box.
- Its line is as thick as the strokes of the text: `line = 24 × stroke of the text × font size ÷ icon size`, in the 24
  units an icon is drawn in. A stroke is twice the ink's area over the length of its outline, averaged over Latin and
  Chinese: 0.075 em at 400, 0.091 at 500, 0.103 at 600.

| Text | Icon | Size works out at | Line at 400 | at 500 | at 600 |
|---|---|---|---|---|---|
| 11 px | 14 px | 13.8 | 1.41 | 1.70 | 1.94 |
| 12 px | 16 px | 15.1 | 1.35 | 1.63 | 1.85 |
| 13 px | 16 px | 16.4 | 1.46 | 1.76 | 2.01 |
| 14 px | 18 px | 17.6 | 1.40 | 1.69 | 1.92 |
| 16 px | 20 px | 20.1 | 1.44 | 1.74 | 1.98 |
| **Used** | | | **1.5** | **1.75** | **2** |

- `IconSize` in `apps/desktop/src/icon.tsx` holds these sizes, and 12 for what is a sign and not a picture: a chevron
  that opens or leads on, a tick, a cross. Those take line 2 (1.8 beside 12 px text, 1.95 beside 13).
  An icon with no text beside it is 16 in a button, 20 in an empty state, over a picture, or for the outcome of a step. A
  file's mark, a provider's logo and a favicon fill more of their box and are 16.
- The copy and quote buttons under a message are 14: they stand on their own below it and are to stay quieter than its text.
- The line is not set where an icon is used: `icons/svg.tsx` draws 1.5. What has a medium label beside its icon (a
  button, a checked row, a tag) sets `"--icon-stroke": 1.75` in its own styles. An icon that stands alone, in an icon
  button or on a tile, stays at 1.5 whatever is near it.
- Outlines only, for the page one is on in a navigation too: its row and its label say that.
- An icon beside text takes the color of its text or one step quieter (`colors.muted`), and never a color of its own (§3).
- On iOS, SF Symbols follow the weight and size of the font they are given: set the text's own font on them, not a size
  and weight by hand. Outlines there too; `.fill` for what is selected or a state, as the system's own controls have it.

Every number that changes or lines up with others (times, counts,
costs, percentages, line numbers) uses `fontVariantNumeric: "tabular-nums"`. Code and paths use `typography.mono`.

## 5. Motion

- Durations: 0–140 ms for what the person does often (hover, press, menus), 150–220 ms for panels and dialogs,
  250 ms at most (`motion` in the tokens). The easing is `layout.ease`. The command palette opens at once.
- Animate only `transform`, `opacity`, `color`, `background-color` and `border-color`. The guard refuses
  `transition: all` and transitions on `box-shadow`, `width` or `height`: scale a progress bar with
  `transform: scaleX()` instead.
- Gooko's own face on first-run setup's welcome screen is the one exception: it blinks and looks toward the pointer
  (`apps/desktop/src/views/onboarding/GookoFace.tsx`).
- At most one loading indicator in view, and only while something runs. A turn at work shows Gooko's pixel mark
  (a 3×3 grid breathing corner to corner, `components/TurnProcess.tsx`) beside a plain label; elsewhere, the spinner.
- What opens under a heading or a row, and the chevron that says so, is `Fold` and `FoldChevron` (`components/ui/Fold.tsx`).
- What moves for as long as something runs moves by `transform` or `opacity`: anything else (`rotate` on an SVG too) restyles
  the page on every frame.
- Every animation has a `prefers-reduced-motion` fallback; on iOS, `accessibilityReduceMotion`. On the desktop,
  `base.css` makes anything that moves arrive at once when reduced motion is on; spinners keep turning, slowly.

## 6. Loading

A skeleton has the shape and height of what it stands for, so nothing jumps when the content arrives. A lazily
loaded page uses the same skeleton for its `Suspense` fallback as for its own loading state. They live in
`apps/desktop/src/views/settings/`: `SettingsSkeletons.tsx` (rows, cards, lists) and `PageSkeletons.tsx` (whole lazy
pages). Skeletons appear after 150 ms, so fast loads don't flash.

## 7. Stacking

The app's own layers use the steps of `zIndex` in the tokens (up to 20 inline, for local stacking). Everything that
floats — menus, selects, popovers, tooltips, dialogs, the command palette, the image viewer — is portaled to the end
of `<body>` at `zIndex.overlay` (1000), so a later one stacks over an earlier one by order: a menu opened from a
dialog sits above it. Toasts are at `zIndex.toast` (1100), above all of them. `#root` has `isolation: isolate`, so
nothing inside the window can climb over these. No `<dialog>` top layer: it would cover the portals.

## 8. Styles and components

- Components style themselves with StyleX and the typed tokens. Global CSS is only the entry (`apps/desktop/src/index.css`)
  and its three foundation files: variables (`apps/desktop/src/styles/tokens.css`), the base layer (`base.css`, in `@layer base`
  and `@layer cursor`) and rendered Markdown (`markdown.css`, in `@layer markdown`); don't add more. The layers are declared
  `base, markdown, cursor` ahead of StyleX's, so a component's own StyleX styles win over all three.
- `apps/desktop/src/components/ui/` holds the shared controls, built on Base UI (`@base-ui/react`) where they need
  behavior (focus, keys, floating, dismissal) and on plain elements otherwise. They take `xstyle` for StyleX overrides;
  Base UI's state is styled through a `className` function (`sx()`), not `[data-…]` selectors. A component for one
  feature lives beside the screen that uses it, not here. How to write one: `.agents/skills/gooko-ui/SKILL.md`.
- A picture and a video open in one kind of dark viewer (`ImageLightbox`, `VideoViewer`): name on the left, close on the right,
  one bar at the bottom, all gone while the pointer rests (`useIdleChrome.ts`). Its pixels and bytes head the "···" menu. The
  bar stands below a video, not on it, as most are screen recordings with something to see at the bottom; only in full screen
  does it lie over the picture.
- A day is picked with `DateField` (a field) or `DatePicker` (any button), a time of day with `ClockField`; in a menu the
  `Calendar` stands in the menu itself. Biome refuses the browser's own date and time fields: their popup cannot be styled.
- Controls side by side are one height. A field and a button of the same size are not: a `Button` is 24 · 28 · 32
  (sm · md · lg), a `TextField` or `Select` 28 · 32 · 36, so a small field goes with a medium button and a medium
  field with a large one. Actions in a dialog's body and footer are medium; a small button is for a settings row, a
  label's own action ("More" beside "Avatar") or a control inside a box (a copy button in a link).
- Interface text goes through `useT()` in React components (`useUi()` from `apps/desktop/src/uiText.ts` inside
  `components/ui/`) with a key in `apps/desktop/src/locales/en.json` (`apps/desktop/src/locales/README.md`): short, plain,
  and beginner-friendly, following `docs/i18n.md`, `apps/desktop/src/locales/glossary.json`, and
  `.agents/skills/gooko-i18n/SKILL.md`. Settings page and section headings use `<SettingsPageHeader>` and
  `<SettingsSectionHeader>` (`apps/desktop/src/views/settings/SettingsHeader.tsx`). English uses the typographic
  apostrophe (’) and ellipsis (…); `pnpm i18n check` refuses a straight apostrophe.
- The marks beside links keep their brands’ colors, in their own block at the end of `styles/tokens.css`.
- A link in a reply is medium, and a file's mark in text has a line of 2 (`textStrokeWidth`) to go with it; elsewhere
  its line is 1.5. The mark stands on the middle of the letters, with a space before it and never alone at a line's end.
- A file is shown by one mark everywhere (`FileMark` in `apps/desktop/src/components/LinkBrandIcon.tsx`): an
  outline in its kind's color. The shapes are `src/shared/file-icons.json`, which iOS draws too; which kind gets which
  is `src/shared/file-preview.json`.
- A file named in a reply is a link like any other, with its mark before it and no box. It keeps
  its whole name: several formats share a mark, and an app from before the marks shows only the name.
- What a click on a file does and what its menu offers is one hook each (`useFilePreview.ts`, `useFileActions.tsx` in
  `apps/desktop/src/files/`); a new place that shows files uses them rather than its own menu.
- Model providers are shown by their one-color logo in the text color (`components/ProviderMark.tsx`, files in
  `assets/providers/` from models.dev); a provider without one gets the processor icon. Add a logo as a file named
  after the Pi provider id.
- Integrations are shown by their service's logo in its own colors (`views/mcp/IntegrationLogo.tsx`, files in
  `assets/brands/`), 18 px on a white 28 px tile in light and dark; one we do not know gets the first letter of its
  name on the same tile. Which service an integration belongs to is worked out on the device (`src/shared/integration-brand.ts`): never
  fetch a logo or a favicon, it would tell a website what the person has connected.

## 9. Feedback

Say what happened where the person is looking, and only when they can't see it:

1. **Nothing**, when the result shows itself: a deleted row goes, a switch moves, a dialog closes, a card changes.
2. **In place**, when a visible button did it: a copy button turns into a check for 1.5 s (`useCopyFeedback()`).
3. **Beside it**, when something failed where the person is: a dialog's `error` above its buttons (an
   `AlertDialog` whose `onConfirm` rejects shows the reason by itself), the chip of a file that is too
   large or did not upload (`components/AttachmentChip.tsx`), a settings row's own error.
4. **A toast**, for the rest: an action with an undo; something done from a menu or a shortcut, where no button
   changes (copying, a download); a failure or a note from the background or another place with nowhere else to go.
   Toasts sit in the bottom right corner, over the composer where the window is too narrow for both; information goes after 2.2 s, errors and toasts with an action after 5 s; the same text
   within 2 s shows once.

## 10. Conversation timeline

A long-lived assistant (`main`, `assistant`) is a continuous conversation that lasts for months; a coding session
(`session`) is a short-lived workbench. Non-human events never compete with the dialogue:

| Surface | Where it sits | What belongs here |
|---|---|---|
| `hidden` | Nowhere in the chat stream | Runtime plumbing and housekeeping: device/language context, memory recall, pre-compaction flush, opening greeting trigger, automatic compaction in long-lived assistants, and idle-only internal notes with no cards or routine findings |
| `turn-trigger` | Folded into the following turn’s collapsed `TurnProcess` header (e.g. `Background command “Run tests” · Worked for 9s ›`: how it went is the reply’s to say, and in the head only when the turn ended without one), or one quiet left-aligned line if no turn followed yet | System wake-ups that start a turn (`jobs`, `pr-follow`): never a right-aligned user bubble, and never raw model-facing prompt boilerplate in the headline |
| `quiet-line` | One muted left-aligned collapsible row (`NotesLine`), details one click away | Explicit `/gooko-dream` feedback, session compaction, routine findings or wake notes without cards |
| `content` | Reader-facing block | Scheduled reports (`gooko-routine-result`), delegation result cards (`RunResultCards`: a single row, with the pictures its report shows in one row of small ones under it; standing open only when it waits on a decision. Screenshots the report does not show stay in its task. Once the assistant has replied to it, its preview goes: the reply says it) |
| `status` | Actionable strip | Extension errors (`gooko-extension-error`) and interrupted-message recovery |

**Each thing once.** The result’s line says which task and when, its pictures show the outcome, the reply says what to
make of it. How the work went (`Worked for 52s ›`) stands over the latest reply only. A newer turn takes the line away,
unless the reader has scrolled up, where nothing may move; the steps of an earlier reply then open under it, from the
button beside its time (desktop) or its menu (iPhone). A line that also says how the turn began or ended stays.

Live operational state (such as running background commands) belongs in a transient header pill that disappears once
settled, not in chat messages.

**Adding a new event type:** register every new `customType` in `CUSTOM_MESSAGE_POLICIES` and every new
input intent in `INTENT_POLICIES` inside `src/shared/timeline-events.ts` (`scripts/guard.mjs`
fails `pnpm check` if an unregistered one is emitted). System events can never use right-aligned user bubbles.
