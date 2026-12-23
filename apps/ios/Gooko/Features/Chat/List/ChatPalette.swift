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

/// The colors of a conversation: its person's bubbles and the send button. A session keeps the neutral ones, Gooko's own
/// chat its navy; an assistant has its own, worked out by the server.
public enum ChatBubbleTone: Sendable, Equatable {
    case session
    case main
    case assistant(AssistantTint)

    public static func resolve(conversationId: String, kind: String?, tint: AssistantTint? = nil) -> ChatBubbleTone {
        if kind == "main" { return .main }
        guard kind == "assistant" || ConversationIds.isAssistant(conversationId) else { return .session }
        if let tint { return .assistant(tint) }
        var hash: UInt32 = 0
        for unit in ConversationIds.colorSeed(conversationId).utf16 {
            hash = hash &* 31 &+ UInt32(unit)
        }
        return .assistant(seeded[Int(hash % UInt32(seeded.count))])
    }

    /// For an assistant without a tint (one since deleted, a server from before 0.3.6): what `assistantTint` in
    /// src/shared/assistant-color.ts gives its `SEED_HUES`, in the same order.
    private static let seeded: [AssistantTint] = [
        seed(light: "#5f3d6f", dark: "#3f2b48", send: "#e2acfa", onSend: "#1f1225"),
        seed(light: "#025767", dark: "#033b46", send: "#55d7f6", onSend: "#011c23"),
        seed(light: "#74364b", dark: "#4c2733", send: "#fea6c1", onSend: "#271017"),
        seed(light: "#47457c", dark: "#303051", send: "#bbbdff", onSend: "#16162a"),
        seed(light: "#743c1b", dark: "#4c2a18", send: "#ffb077", onSend: "#271207"),
        seed(light: "#1f507c", dark: "#1a3650", send: "#94caff", onSend: "#08192a"),
    ]

    private static func seed(light: String, dark: String, send: String, onSend: String) -> AssistantTint {
        AssistantTint(
            light: AssistantShades(bubble: light, send: light, onSend: "#ffffff"),
            dark: AssistantShades(bubble: dark, send: send, onSend: onSend))
    }

    var fill: UIColor {
        switch self {
        case .session: Self.dynamic(light: AvatarArtRenderer.color("#0A0A0C"), dark: AvatarArtRenderer.color("#2A2A2F"))
        case .main: Self.dynamic(light: AvatarArtRenderer.color("#0D1620"), dark: AvatarArtRenderer.color("#213040"))
        case .assistant(let tint):
            Self.dynamic(
                light: AvatarArtRenderer.color(tint.light.bubble), dark: AvatarArtRenderer.color(tint.dark.bubble))
        }
    }

    var stroke: UIColor {
        let dark: UIColor =
            switch self {
            case .session: UIColor(white: 1, alpha: 0.08)
            case .main: AvatarArtRenderer.color("#A4C8EC").withAlphaComponent(0.14)
            case .assistant(let tint): AvatarArtRenderer.color(tint.dark.send).withAlphaComponent(0.14)
            }
        return Self.dynamic(light: .clear, dark: dark)
    }

    /// The composer's send button, and its icon below.
    var send: UIColor {
        guard case .assistant(let tint) = self else { return ChatPalette.composerActionFill }
        return Self.dynamic(
            light: AvatarArtRenderer.color(tint.light.send), dark: AvatarArtRenderer.color(tint.dark.send))
    }

    var onSend: UIColor {
        guard case .assistant(let tint) = self else { return ChatPalette.composerActionIcon }
        return Self.dynamic(
            light: AvatarArtRenderer.color(tint.light.onSend), dark: AvatarArtRenderer.color(tint.dark.onSend))
    }

    private static func dynamic(light: UIColor, dark: UIColor) -> UIColor {
        UIColor { $0.userInterfaceStyle == .dark ? dark : light }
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
            link: c(Palette.link),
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
