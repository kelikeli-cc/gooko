# Scroll and chat list

## Scope

Read this before changing how a conversation scrolls or lays out its rows:

- Desktop: `apps/desktop/src/views/Conversation.tsx` and, under `apps/desktop/src/views/conversation/`,
  `anchorKeeper.ts`, `settleAnchor.ts`, `useReaderScroll.ts`, `renderWindow.ts`, `scrollMemory.ts`,
  `glideToBottom.ts`, `turnMemo.ts`.
- iOS: under `apps/ios/Gooko/Features/Chat/List/`, `ChatHistoryController.swift`, `ChatReader.swift`,
  `ChatListLayout.swift`, `ChatBottomGlide.swift`, `ChatRowChange.swift`, `ChatTextSelection.swift`.

## Vocabulary

- **Following and reading.** Following: new content keeps the list at the bottom. Reading: the row the reader looks at
  stays where it is. Desktop holds this in the ref `pinned`; iOS in `ChatReader.Mode` (`following`, `reading`,
  `gliding`).
- **Holding (iOS, `ChatReader.holding`).** A message has its menu open or some of its text selected: updates keep the
  page still, at the bottom too.
- **Reader scroll (`useReaderScroll`).** Whether the current `scroll` event is the reader's: a wheel up, an up key
  outside a text field, or a drag with the primary button. Rows growing and the browser's own scroll anchoring also
  fire `scroll`; those are not the reader's.
- **`AnchorKeeper`.** A desktop React class component that renders nothing. It reads the DOM in
  `getSnapshotBeforeUpdate` and corrects `scrollTop` in `componentDidUpdate`, for the two cases Chromium's scroll
  anchoring does not cover: older rows prepended at `scrollTop` 0 (`capturePrependAnchor`), and the live turn settling
  (`captureSettleAnchor` and `restoreSettleAnchor` in `settleAnchor.ts`).
- **Render window (`renderWindow.ts`).** A conversation opened at the bottom with more than `WINDOW_OPEN_OVER` (192)
  entries in memory renders its last `WINDOW_KEEP` (128), then `WINDOW_STEP` (64) more per step as the reader goes up.
- **`prepared` and `displayed` (iOS).** `prepared` holds row layouts computed ahead of the screen, partly off the main
  thread. `displayed` is what cells, heights and menus use. A commit swaps `rows`, `displayed` and
  `listLayout.heights` together.

## Invariants

- **I1 Desktop sibling order.** `<RememberScrollPosition>` renders before the message list: its layout cleanup must
  run while the rows are still in the document. It takes the scroll element itself (`scrollEl`), not a ref, because
  the ref is cleared before that cleanup when `<Activity>` hides the page. `<AnchorKeeper>` renders after the message
  list, so the rows have committed when it restores the reader's place.
- **I2 Desktop thresholds.** With `dist` the distance from the bottom: a scroll unpins only when `isReaderScroll()` is
  true, and one going up does at its first pixel. A distance to cover first would never be covered while steps fold:
  the resize observer goes back to the bottom on every frame. Going down to `dist < 80` pins again. The jump-to-bottom
  control shows when `!pinned.current && dist > 140`. The top fade applies when `scrollTop < 48`.
- **I3 Desktop scroll memory.** `scrollMemory.ts` remembers at most `MAX_SCROLL_MEMORY` (40) conversations. An
  unpinned place is `{ anchorId, offsetTop }`, a row and its offset from the top of the viewport, never a raw
  `scrollTop`. Restoring moves `scrollTop` only when the shift is at least 0.5 px.
- **I4 Desktop render window alignment.** `startAt` steps back at most `WINDOW_STEP` entries to where a turn begins
  (`opensTurn` in `src/shared/turn-start.ts`: a `user` entry without `answers`, or a `trigger`), the same rule the host
  cuts its snapshots and history pages by. The window never opens in the middle of a turn, and never at a reply to
  questions, which would fold into the turn above and take the window's first row away.
- **I5 Desktop pixel limits.** `pnpm test:scroll` runs the real renderer and allows at most `BOTTOM` (2 px) from the
  bottom while following and at most `HOLD` (1 px) of drift for the row being read
  (`apps/desktop/src/scrollLab/main.tsx`). That includes a delayed `entry_updated` that changes a row's height.
- **I6 iOS collection view setup.** `contentInsetAdjustmentBehavior = .never`,
  `automaticallyAdjustsScrollIndicatorInsets = false`, and `topEdgeEffect` and `bottomEdgeEffect` hidden.
- **I7 iOS commit.** A commit that is not a reload runs inside `CATransaction.setDisableActions(true)` and
  `UIView.performWithoutAnimation`. When the offset must move and the anchor is not the bottom, it is written through
  `collectionView.bounds.origin.y`, so a fling in progress keeps its momentum. `setContentOffset(_:animated: false)`
  is for the bottom anchor, where it also cancels a scroll animation in flight.
- **I8 iOS thresholds.** In `ChatHistoryController.swift`: `stickThreshold` 24, `buttonShowThreshold` 120,
  `buttonHideThreshold` 48 (points). `ChatReader.intent` returns `.wait` in `reading` when the list is `moving` and
  the change is not `topOnly`: the commit waits for the scroll to end.
- **I9 iOS anchor order.** With no row held explicitly, the visible rows that start at or below
  `adjustedContentInset.top` come first as anchors. A row cut off at the top edge that grows (a picture learning its
  size) then grows into what is already scrolled past, instead of pushing the text being read down.
- **I10 No full reload while streaming.** Streaming deltas, tool steps and a live draft becoming a stored turn do not
  call `reloadData()` on iOS. `fullReloadCount` counts the calls and the tests hold it steady.
- **I11 Desktop whole pixels.** Line heights and margins of messages come out as whole pixels: a line height is
  written as the pixels wanted over the font size (`calc(24 / 14)`). Chromium's scroll anchoring
  moves by whole pixels, so a fraction in the height of what loads above moves some of the lines being read by a pixel
  and leaves the others (`olderPageArrives` in the scroll lab). A display formula is the exception.
- **I12 iOS text selection.** Rows stay drawn bitmaps: selecting builds `ChatSelectableText` from the row's layout when it
  is pressed, and one `ChatSelectionView` lies on the list at the row's frame, never in a cell. Every commit finds the
  selected words again in the new layout (`ChatTextSelection.follow`) and lets go when they themselves changed. While a
  message's menu is open the list keeps its insets, since the keyboard goes away for the menu and comes back after it.
  A cell shown again starts its code blocks and tables at x = 0 without a scroll event: `cellShown` and `place` read
  where they are. Going to the bottom ends the selection, or the reply coming in would not be followed.

- **I13 iOS choosing messages for an image.** While `sharing` is set, rows are laid out `ChatShareMark.room` narrower
  (`rowWidth`) and stand that far in, and the list is held (`ChatReader.holding`) until it ends: `holdStill(false)` does
  nothing meanwhile, also when the menu it began in closes. The image has a layout of its own (`ChatShareLayout`) and is
  drawn past `ChatTextRenderer`, whose cache is for what is on screen.

## Before you change it

- [ ] Changed how the desktop conversation scrolls or renders rows? Run `pnpm test:scroll`.
- [ ] Changed anything under `apps/ios/Gooko/Features/Chat/List/`? Run `pnpm verify:ios`.
- [ ] Changed the DOM around a desktop row? Keep `data-row-id` on the row, `data-item-id` on the item and
      `data-final-answer` on the final answer: scroll memory, both anchors and the scroll lab find rows by them.
- [ ] Changed `useReaderScroll.ts`? Keep the `pointermove` handler that ends the drag when `e.buttons === 0`.
      Chromium can drop `pointerup` after a drag on the native scrollbar.
- [ ] Changed a threshold or a window constant? Update this page and the test that names it.

## Pitfalls

- **Chromium does not anchor at `scrollTop` 0.** An older page prepended while the reader is at the very top moves
  everything down unless `AnchorKeeper` restores the place.
- **Unpinning on any `scroll` event.** A handler that looks only at `dist >= 80` and skips `isReaderScroll()` takes
  the reader off the bottom whenever a picture decodes or a code block grows during streaming.
- **`setContentOffset` on iOS stops a fling.** Use it only where stopping the motion is intended (the bottom anchor,
  a jump). Everywhere else, move `bounds.origin.y`.
- **Cutting the render window at any entry.** A window that starts mid-turn shows steps without the message that
  asked for them. Go through `initialRenderFrom` and `revealOlder`; do not slice the entries yourself.
- **Leaning on a scroll to load older history.** A conversation whose steps fold into a short turn does not fill the
  window and never scrolls. Older history is asked for as it mounts and when its history or `loadingHistory` changes
  (iOS: near the top, after each commit and after a page that ended without one); the apps keep every request until it
  is answered or the history it was for changes (`clientEarlier.ts`, `EarlierHistory.swift`), so nothing else has to
  ask again.

## Tests

- `pnpm test:scroll`: `apps/desktop/scripts/scroll-lab.mjs`, `apps/desktop/src/scrollLab/main.tsx`.
- `pnpm verify`: `test/conversation-render-window.test.ts`, `test/conversation-scroll-memory.test.ts`,
  `test/conversation-settle-anchor.test.ts`, `test/conversation-rhythm.test.ts`, `test/turn-folding.test.ts`,
  `test/turnMemo.test.ts`.
- `pnpm verify:ios`: `apps/ios/GookoTests/ChatScrollLabTests.swift`, `apps/ios/GookoTests/ChatReaderTests.swift`,
  `apps/ios/GookoTests/ChatListTests.swift`, `apps/ios/GookoTests/ChatRowChangeTests.swift`,
  `apps/ios/GookoTests/ChatTextSelectionTests.swift`, `apps/ios/GookoTests/ChatShareTests.swift`.

  The iOS scroll lab steps its own frames (`LabClock`). Its `settle()` waits for every bitmap asked for so far
  (`ChatTextRenderer.isRendering`), and its frames wait for none: a "never blank" check then says whether a text was
  asked for ahead of the screen, whatever the machine's speed. Waiting a real while for a render instead made it fail on
  a busy CI runner, and pass on a fast Mac with nothing drawn ahead.
