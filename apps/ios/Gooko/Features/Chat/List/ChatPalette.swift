import UIKit

extension UIColor {
    /// This color with its own alpha multiplied (SwiftUI's `.opacity`). `withAlphaComponent` replaces the alpha, which
    /// turns an already translucent system color (separator, fills) much darker than intended.
    func fading(_ factor: CGFloat) -> UIColor {
        UIColor { traits in
            let resolved = self.resolvedColor(with: traits)
            return resolved.withAlphaComponent(resolved.cgColor.alpha * factor)
        }
    }
}

/// Per-conversation user bubble palette: unified obsidian/graphite for sessions, signature deep tones per assistant.
public enum ChatBubbleTone: String, Sendable, Equatable {
    case session
    case main
    case a0, a1, a2, a3, a4, a5

    public static func resolve(conversationId: String, kind: String?, avatar: AvatarSpec? = nil) -> ChatBubbleTone {
        if kind == "main" { return .main }
        if kind == "assistant" || ConversationIds.isAssistant(conversationId) {
            if avatar == .preset("starlight") { return .a2 }
            let slug = ConversationIds.colorSeed(conversationId)
            var hash: UInt32 = 0
            for scalar in slug.utf16 {
                hash = hash &* 31 &+ UInt32(scalar)
            }
            let buckets: [ChatBubbleTone] = [.a0, .a1, .a2, .a3, .a4, .a5]
            return buckets[Int(hash % 6)]
        }
        return .session
    }

    var fill: UIColor {
        UIColor { traits in
            let dark = traits.userInterfaceStyle == .dark
            switch self {
            case .session: return dark ? Self.hex(0x2A2A2F) : Self.hex(0x0A0A0C)
            case .main: return dark ? Self.hex(0x213040) : Self.hex(0x0D1620)
            case .a0: return dark ? Self.hex(0x35213E) : Self.hex(0x1C0F24)
            case .a1: return dark ? Self.hex(0x183840) : Self.hex(0x0A2026)
            case .a2: return dark ? Self.hex(0x40212B) : Self.hex(0x240E16)
            case .a3: return dark ? Self.hex(0x27264C) : Self.hex(0x12122B)
            case .a4: return dark ? Self.hex(0x3B2A1E) : Self.hex(0x21150D)
            case .a5: return dark ? Self.hex(0x1C344A) : Self.hex(0x0C1C2C)
            }
        }
    }

    var stroke: UIColor {
        UIColor { traits in
            guard traits.userInterfaceStyle == .dark else { return .clear }
            switch self {
            case .session: return UIColor(white: 1, alpha: 0.08)
            case .main: return Self.hex(0xA4C8EC, alpha: 0.14)
            case .a0: return Self.hex(0xD8B0EC, alpha: 0.14)
            case .a1: return Self.hex(0x90D6E4, alpha: 0.14)
            case .a2: return Self.hex(0xECAABE, alpha: 0.14)
            case .a3: return Self.hex(0xB0B2F0, alpha: 0.14)
            case .a4: return Self.hex(0xE4C0A0, alpha: 0.14)
            case .a5: return Self.hex(0xA0CCF0, alpha: 0.14)
            }
        }
    }

    private static func hex(_ rgb: UInt32, alpha: CGFloat = 1) -> UIColor {
        UIColor(
            red: CGFloat((rgb >> 16) & 0xFF) / 255,
            green: CGFloat((rgb >> 8) & 0xFF) / 255,
            blue: CGFloat(rgb & 0xFF) / 255,
            alpha: alpha
        )
    }
}

/// Colors resolved for one appearance, so layouts can be built and drawn off the main thread.
struct ChatPalette: @unchecked Sendable, Equatable {
    /// Soft deep charcoal canvas in Dark Mode (easier on OLED than pure `#000000`), standard white in Light Mode.
    static let canvasBackground = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.067, green: 0.067, blue: 0.075, alpha: 1)  // #111113
            : .systemBackground
    }
    /// Assistant bubble surface: quiet 1-step elevation over the charcoal canvas in Dark Mode.
    static let assistantBubbleFill = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.118, green: 0.118, blue: 0.129, alpha: 1)  // #1E1E21
            : .secondarySystemBackground
    }
    /// Hairline edge for elevated assistant surfaces in Dark Mode; invisible in Light Mode.
    static let assistantBubbleStroke = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(white: 1, alpha: 0.05)
            : .clear
    }
    /// Text & controls inside the user bubble: crisp light ink in both modes.
    static let userBubbleTextColor = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(white: 0.96, alpha: 1)
            : .systemBackground
    }
    /// Inline code pill fill on the bubbleless canvas.
    static let inlineCodeFill = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.137, green: 0.137, blue: 0.157, alpha: 1)  // #232328
            : .tertiarySystemFill
    }
    /// Inline code pill hairline stroke.
    static let inlineCodeStroke = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(white: 1, alpha: 0.08)
            : UIColor.separator.fading(0.3)
    }
    /// Primary action button fill (crisp white in Dark Mode, crisp ink in Light Mode) so `.glassProminent` stays bright.
    static let composerActionFill = UIColor.label
    /// Icon inside the primary composer action button.
    static let composerActionIcon = UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.067, green: 0.067, blue: 0.075, alpha: 1)  // #111113
            : .systemBackground
    }

    let isDark: Bool
    let bubbleTone: ChatBubbleTone
    let typography: ChatTypography
    let userBubbleFillColor: UIColor
    let userBubbleStrokeColor: UIColor
    let label: CGColor
    let secondaryLabel: CGColor
    let tertiaryLabel: CGColor
    let userBubbleText: CGColor
    let link: CGColor
    let pillFill: CGColor
    let pillStroke: CGColor
    let quoteBar: CGColor
    let separator: CGColor
    let background: CGColor
    let tableHeader: CGColor
    let tableStripe: CGColor

    static func resolve(_ traits: UITraitCollection, bubbleTone: ChatBubbleTone = .session) -> ChatPalette {
        func c(_ color: UIColor) -> CGColor { color.resolvedColor(with: traits).cgColor }
        return ChatPalette(
            isDark: traits.userInterfaceStyle == .dark,
            bubbleTone: bubbleTone,
            typography: ChatTypography.resolve(traits),
            userBubbleFillColor: bubbleTone.fill.resolvedColor(with: traits),
            userBubbleStrokeColor: bubbleTone.stroke.resolvedColor(with: traits),
            label: c(.label),
            secondaryLabel: c(.secondaryLabel),
            tertiaryLabel: c(.tertiaryLabel),
            userBubbleText: c(Self.userBubbleTextColor),
            link: c(.link),
            pillFill: c(Self.inlineCodeFill),
            pillStroke: c(Self.inlineCodeStroke),
            quoteBar: c(UIColor.separator.fading(0.8)),
            separator: c(UIColor.separator.fading(0.4)),
            background: c(Self.canvasBackground),
            tableHeader: c(UIColor.tertiarySystemFill.fading(0.8)),
            tableStripe: c(Self.assistantBubbleFill.fading(0.6))
        )
    }

    static func == (lhs: ChatPalette, rhs: ChatPalette) -> Bool {
        lhs.isDark == rhs.isDark && lhs.bubbleTone == rhs.bubbleTone && lhs.typography == rhs.typography
    }
}
