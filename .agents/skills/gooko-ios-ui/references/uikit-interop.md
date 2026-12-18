# Gooko iOS Hybrid Architecture: SwiftUI + UIKit/CoreText + Swift 6

Read this only when touching `UIViewRepresentable`, `ChatHistoryController`, `ChatRowLayout*`, `ChatRowCell`,
`PasteableComposerTextView`, or `AppState` async flows.

## 1. Choosing SwiftUI vs UIKit

- **Use SwiftUI** for screens, navigation, settings, sheets, toolbars, and short lists (`HomeShellView`, `PairingView`,
  `ConnectionSettingsView`, `NewSessionSheet`, `SessionDetailSheet`, `AttachSheet`).
- **Keep UIKit / CoreText** for the chat timeline (`apps/ios/Gooko/Features/Chat/List/`) and the pasteable multiline
  composer (`apps/ios/Gooko/Features/Chat/PasteableComposerTextView.swift`) where exact scroll-pinning, off-main bitmap
  rendering, and IME/image-paste responder hooks matter.

## 2. `UIViewRepresentable` & `sizeThatFits` Rules

- **Never mutate UIKit view state inside `sizeThatFits`** (e.g., `uiView.isScrollEnabled = ...`). Inside an `HStack`,
  SwiftUI probes `sizeThatFits` with `proposal.width == 0` and `.infinity` before the real width pass; mutating scroll
  or layout state during probes causes layout thrash and scroll resets. Toggle `isScrollEnabled` in `layoutSubviews()`
  and `textViewDidChange(_:)` against real `bounds.width`.
- **Handle probing proposals explicitly**:
  - `proposedWidth <= 0` → return `CGSize(width: 0, height: minHeight)` (never a hardcoded 240pt minimum that overflows
    narrow screens beside sibling buttons).
  - `!proposedWidth.isFinite` → return `CGSize(width: CGFloat.greatestFiniteMagnitude, height: minHeight)`.
- **Observe Dynamic Type live in UIKit**: register `registerForTraitChanges([UITraitPreferredContentSizeCategory.self])`
  on custom `UIView` / `UITextView` subclasses so font metrics and `textContainerInset` update without needing a SwiftUI
  re-render.
- **Exact single-row pill concentricity**: compute vertical `textContainerInset` from `ceil(font.lineHeight)`
  (`topPad = max(8, floor((44 - lineH) / 2))`, `bottomPad = max(8, 44 - lineH - topPad)`) so `top + lineH + bottom`
  never rounds up to 45pt and breaks a 48pt pill's concentric radius.

## 3. CoreText Layout, Dynamic Type & SwiftUI List Performance

- **Derive every UIKit/CoreText control height from scaled typography**:
  - Expand/collapse chips, action buttons, and code-block headers must compute heights from `ceil(font.lineHeight)`
    with a sensible floor (`max(26, ...)` / `max(30, ...)`), and size variable-width controls via `sizeThatFits` rather
    than fixed pixel widths.
  - Keep `ChatLayoutKey` and caches keyed on `contentSizeCategory` so Dynamic Type changes invalidate cleanly.
- **Keep SwiftUI `body` and `.onChange` O(1)**:
  - Never put `.onChange(of: items.map(\.id))` on a long chat list (allocates and diffs `[String]` on every keystroke).
    Use an O(1) key like `DisplayItemsTailKey(count:lastId:)` (`apps/ios/Gooko/Features/Chat/ChatUnseenTracker.swift`).
  - Bind filtered/sorted collections once at the top of `body` (`let assistants = ...`, `let currentSessions = ...`) and
    use `.contains(where: \.unread)` instead of allocating ID arrays just to check `.isEmpty`.
- **Avoid negative offsets inside SwiftUI `List` rows**: reserve leading indicator space with an `HStack` + row inset
  math (`5 + 6 + 5 = 16pt`) so indicators never clip on `NavigationLink` / `UICollectionViewCell` bounds.

## 4. Swift 6 Strict Concurrency & `AppState` Async Flows

- **Guard cancellable flows with a monotonic generation counter**: when `cancelPairing()` or a new call supersedes an
  in-flight `Task`, bump a `generation: UInt64` and check `guard self.generation == gen else { return }` in both
  `defer` and `catch` so unwinding cancelled tasks never clobber a newer attempt's state.
- **Check cancellation first in `catch`**: `HappyEyeballsRacer` or closing a socket during cancellation can surface
  `TransportError.noAddresses` / `.disconnected` instead of `CancellationError`. Put `try Task.checkCancellation()` at
  the very top of retry/error `catch` blocks.
- **Watermark optimistic state against server broadcasts**: when clearing flags locally before an RPC settles (e.g.,
  `PendingMarkRead` in `apps/ios/Gooko/App/AppState+ReadState.swift`), record `baselineUpdatedAt`, `inFlight` count, and
  a disconnect `generation`. Only suppress incoming broadcasts with `updatedAt <= baselineUpdatedAt` so genuine newer
  replies are never swallowed, and restore state if the RPC fails while still connected.
- **Avoid `@MainActor` `[weak self]` inside `withTaskGroup`**: Swift 6's region-based isolation checker can reject
  `@MainActor` weak captures inside `group.addTask`; prefer lightweight per-item `Task { [weak self] in ... }` when
  dispatching small batches of `@MainActor` RPCs.
