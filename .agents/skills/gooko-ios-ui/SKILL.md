---
name: gooko-ios-ui
description: Build or change Gooko iOS interface code (apps/ios/Gooko) — screens, sheets, rows, chat list layout, composer, buttons, and copy — following Apple HIG Dynamic Type and Gooko's iOS visual grammar. Use before adding or restyling any view, control, or CoreText layout in the iOS app.
---

# Gooko iOS UI

`pnpm check:ios` runs `swift-format --strict`, `scripts/guard.mjs --scope ios`, `scripts/i18n.mjs check`, and
`scripts/guard-tests.mjs` in under a second. `pnpm verify:ios` adds `xcodegen` and the simulator test suite.

Gooko targets **iOS 26.0+** (`apps/ios/project.yml`) and uses Liquid Glass natively (no `#available(iOS 26, *)`
fallback scaffolding needed; this overrides generic SwiftUI skills).

## On-Demand References (Read Only When Relevant)

- **UIKit / CoreText / Swift 6 hybrid rules** (`UIViewRepresentable`, `ChatHistoryController`, `ChatRowLayout`,
  `AppState` async cancellation/optimistic state): read `references/uikit-interop.md` beside this file.
- **Apple official iOS 26 / Swift 6 Markdown docs** (bundled locally inside Xcode — read directly before guessing new
  APIs; zero web latency):
  - `/Applications/Xcode.app/Contents/PlugIns/IDEIntelligenceChat.framework/Versions/A/Resources/AdditionalDocumentation/SwiftUI-Implementing-Liquid-Glass-Design.md`
  - `/Applications/Xcode.app/Contents/PlugIns/IDEIntelligenceChat.framework/Versions/A/Resources/AdditionalDocumentation/UIKit-Implementing-Liquid-Glass-Design.md`
  - `/Applications/Xcode.app/Contents/PlugIns/IDEIntelligenceChat.framework/Versions/A/Resources/AdditionalDocumentation/SwiftUI-New-Toolbar-Features.md`
  - `/Applications/Xcode.app/Contents/PlugIns/IDEIntelligenceChat.framework/Versions/A/Resources/AdditionalDocumentation/SwiftUI-Styled-Text-Editing.md`
  - `/Applications/Xcode.app/Contents/PlugIns/IDEIntelligenceChat.framework/Versions/A/Resources/AdditionalDocumentation/Swift-Concurrency-Updates.md`
  - `/Applications/Xcode.app/Contents/PlugIns/IDEIntelligenceChat.framework/Versions/A/Resources/AdditionalDocumentation/Foundation-AttributedString-Updates.md`
- **Online Apple Developer docs**: replace `developer.apple.com` with `sosumi.ai` when fetching docs for older UIKit /
  CoreText / PhotoKit / UserNotifications APIs (plain Markdown instead of JS-rendered HTML).

## Typography (Apple HIG Dynamic Type)

- SwiftUI views use `GookoFont` (`apps/ios/Gooko/App/AppTypography.swift`): `hero` (`.largeTitle`), `body` (`.body`,
  17pt), `secondary` (`.subheadline`, 15pt), `meta` (`.footnote`, 13pt), `badge` (`.caption`, 12pt). Use `*Digits` /
  `.monospacedDigit()` on timestamps, latencies, and counters so ticking numbers never jitter layout.
- Chat UIKit/CoreText uses `ChatTypography` (`apps/ios/Gooko/Features/Chat/List/ChatTypography.swift`): `.callout`
  (16pt, capped at 26pt) for prose, bubbles, and blockquotes; 15pt for tables; 14pt scaled mono for inline code and code
  blocks; 13pt for process steps; 12pt for badges and code headers.
- Never write raw unscaled `.font(.system(size:))` or `UIFont.systemFont(ofSize:)` in feature views (`scripts/guard.mjs`
  rejects them). In UIKit, scale through `UIFontMetrics(...).scaledFont(for:maximumPointSize:)` and compute control
  heights from `font.lineHeight` (never hardcode heights that clip at Accessibility text sizes).

## Controls, Hit Targets, and Alignment

- Use `GookoButton` (`apps/ios/Gooko/App/Interaction.swift`) for consistent heights: `heroMinHeight` (36pt in
  `.glassProminent`), `sheetMinHeight` (32pt in sheet action bars), `pillMinHeight` (30pt for inline capsules).
- Every interactive control meets the 44×44pt accessibility floor: `.glass` / `.glassProminent` buttons add system
  padding, while `.plain` / `.borderless` inline pills and icon buttons must wrap their visual shape in a `44pt` frame
  with `.contentShape(Rectangle())` (negative vertical padding is fine when keeping row height compact).
- Every icon-only button carries an `.accessibilityLabel`. Decorative icons in list rows carry `.accessibilityHidden(true)`.
- Cropped thumbnails (`Image(...).resizable().scaledToFill()`): `.clipShape` only clips drawing, not hit-testing — a
  wide landscape photo will silently steal taps from its left neighbor in an `HStack`. Always place the image inside a
  fixed-size base's `.overlay` with `.allowsHitTesting(false)`, followed by `.clipShape(shape).contentShape(shape)`.
- Never swap font weight on tap/selection (e.g., filter pills stay `GookoFont.secondaryMedium` in both states so
  neighboring chips never jump sideways).
- Section headers go through `gookoSectionHeader(_:)` (`Color(uiColor: .secondaryLabel)` avoids `List(.plain)`
  double-dimming).
- Alignment axis: navigation large titles, headers, home avatars, and avatar-free session rows (`5 + 6 + 5 = 16pt`
  leading status gutter in `apps/ios/Gooko/Features/Home/HomeShellView.swift`) align flush at `16pt` on both edges.
  Center leading status dots vertically against a hidden single-line `Text(" ").font(GookoFont.bodySemibold)` spacer so
  they stay centered across Dynamic Type sizes.

## Contrast, Motion, and Copy

- Never put readable `Text(...)` in `.foregroundStyle(.tertiary)` (`scripts/guard.mjs` rejects it; dark-mode OLED
  contrast fails WCAG). Use `.secondary` for timestamps, subtitles, metadata, and empty states; reserve `.tertiary` /
  `.tertiaryLabel` for decorative chevrons, arrows, and input placeholders.
- Neutral by default: `.primary`, `.secondary` and the app's ink accent, for buttons, selections and error lines too. Which
  color is allowed for what is the table in `docs/design-system.md` §3, with the desktop's values in `Palette`
  (`apps/ios/Gooko/App/Palette.swift`, generated: `pnpm colors:gen`). Never `.blue`, `.orange`, `.green`, `.red`,
  `.accentColor` or `UIColor.link` by hand. The button that confirms or closes a sheet is `ConfirmButton`.
- What asks for the person takes its color from `AlertTone` (`new`, `waiting`, `unpaired`; `ink` for words)
  and its dot from `AlertDot`: before a title, or `.alertDot(_:diameter:)` on the
  picture a row starts with (`docs/design-system.md` §3). Running state uses `QuietActivityDot`. Keep PR status
  calm via `PrStatusTag` (`apps/ios/Gooko/Features/Sessions/PrTone.swift`) — tinted 6pt dot + secondary `#123` + state
  word (only `failed` tints it, amber).
- Respect Reduce Motion: use `.motionTransition(...)` in SwiftUI (`apps/ios/Gooko/App/Interaction.swift`) and skip
  transforms (alpha-only) under `UIAccessibility.isReduceMotionEnabled` in UIKit.
- Sheets with dynamic content or errors wrap content in `ScrollView` (`.scrollBounceBehavior(.basedOnSize)`) and size
  detents dynamically instead of tight fixed heights that clip under errors or large Dynamic Type.
- **Unified Liquid Glass grammar** (`scripts/guard.mjs` rejects legacy `.regularMaterial` / `.ultraThinMaterial` /
  `Material.bar`, `.presentationBackground` unless marked `// guard: solid-sheet`, and `.scaledToFill()` without
  `.allowsHitTesting(false)`):
  - Floating cards, banners, pills, and composer: `.glassEffect(.regular, in: ...)` (add `.interactive()` when tappable;
    group adjacent glass controls in `GlassEffectContainer`).
  - Floating/sheet buttons: `.buttonStyle(.glass)` / `.buttonStyle(.glassProminent)` (never flat opaque rectangles).
  - Sheets: let iOS 26 render its native translucent Liquid Glass sheet by omitting `.presentationBackground`.
  - UIKit floating pills/buttons: `UIGlassEffect()` / `UIButton.Configuration.glass()`.
- All visible copy goes through `L10n.t` / `L10n.plural` with matching keys in
  `apps/ios/Gooko/Resources/en.lproj/Localizable.strings` and `zh-Hans.lproj/Localizable.strings` (follow
  `.agents/skills/gooko-i18n/SKILL.md`; never put `·` inside `.strings` values).

## Dev Loop Commands

- Fast static check (<1s): `pnpm check:ios`
- Full verification (lint + guard + i18n + unit tests): `pnpm verify:ios`
- Signed simulator refresh (keeps Keychain pairing): `pnpm ios:sim`
- Guarded TestFlight dispatch: `pnpm ios:release` (supports `--dry-run`)
