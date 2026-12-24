import SwiftUI

/// Unified iOS typography scale mapped directly onto Apple HIG Dynamic Type text styles (default `.large` metrics):
///
/// - `hero`      (`.largeTitle` / 34pt bold)   — Pairing hero display title only
/// - `code`      (`.title2` / 22pt medium)   — the digits of a pairing code only
/// - `body`      (`.body` / 17pt)              — primary rows, screen/row titles (semibold), hero CTAs (chat prose uses `.callout` / 16pt in `ChatTypography`)
/// - `secondary` (`.subheadline` / 15pt)       — subtitles, previews, trailing values, sheet buttons, chat tables (chat code uses 14pt mono in `ChatTypography`)
/// - `meta`      (`.footnote` / 13pt)          — section headers, footers, timestamps, process steps, inline pills, errors
/// - `badge`     (`.caption` / 12pt)           — compact pills, tags, and counters only (never prose or dates)
public enum GookoFont {
    // 1. Display (34pt)
    public static let hero = Font.largeTitle.weight(.bold)

    /// A digit of the pairing code, in its tile.
    public static let code = Font.title2.weight(.medium).monospacedDigit()

    // 2. Body (17pt — `.body` / `.headline`)
    public static let body = Font.body
    public static let bodyMedium = Font.body.weight(.medium)
    public static let bodySemibold = Font.body.weight(.semibold)
    public static let bodyDigits = Font.body.monospacedDigit()

    // 3. Secondary (15pt — `.subheadline`)
    public static let secondary = Font.subheadline
    public static let secondaryMedium = Font.subheadline.weight(.medium)
    public static let secondarySemibold = Font.subheadline.weight(.semibold)
    public static let secondaryMono = Font.subheadline.monospaced()
    public static let secondaryMonoMedium = Font.subheadline.monospaced().weight(.medium)
    public static let secondaryDigits = Font.subheadline.monospacedDigit()

    // 4. Meta (13pt — `.footnote`)
    public static let meta = Font.footnote
    public static let metaMedium = Font.footnote.weight(.medium)
    public static let metaSemibold = Font.footnote.weight(.semibold)
    public static let metaMono = Font.footnote.monospaced()
    public static let metaMonoSemibold = Font.footnote.monospaced().weight(.semibold)
    public static let metaDigits = Font.footnote.monospacedDigit()
    public static let metaDigitsMedium = Font.footnote.monospacedDigit().weight(.medium)

    // 5. Compact Badge (12pt — `.caption`)
    public static let badge = Font.caption
    public static let badgeMedium = Font.caption.weight(.medium)
    public static let badgeSemibold = Font.caption.weight(.semibold)
    public static let badgeMono = Font.caption.monospaced()
    public static let badgeDigits = Font.caption.monospacedDigit()
}
