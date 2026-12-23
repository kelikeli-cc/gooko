import SwiftUI

/// What the message being written replies to: one quiet line at the top of the composer card, removed with its cross.
struct ChatQuoteBar: View {
    let quote: MessageQuote
    /// Nil: it stays, as in a queued message being edited.
    var onRemove: (() -> Void)?

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "arrow.turn.up.left")
                .font(GookoFont.badgeMedium)
                .accessibilityHidden(true)
            Text(quote.line)
                .font(GookoFont.meta)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityLabel(L10n.t("composer.replyingToA11y", quote.line))
            if let onRemove {
                Button(action: onRemove) {
                    Image(systemName: "xmark")
                        .font(GookoFont.badgeMedium)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.vertical, -6)
                .accessibilityLabel(L10n.t("composer.removeQuoteA11y"))
            }
        }
        .foregroundStyle(.secondary)
        .padding(.leading, 12)
        .padding(.trailing, onRemove == nil ? 12 : 0)
        .frame(minHeight: 34)
        // Concentric with the card: its 24 pt corners less the 6 pt around this.
        .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .padding(.horizontal, 6)
        .padding(.top, 6)
    }
}

/// The passage a queued message replies to, over its words.
struct QueuedQuoteLine: View {
    let quote: MessageQuote

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "arrow.turn.up.left").imageScale(.small)
            Text(quote.line).lineLimit(1)
        }
        .font(GookoFont.badge)
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .combine)
    }
}
