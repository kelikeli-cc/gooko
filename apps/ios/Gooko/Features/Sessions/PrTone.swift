import SwiftUI

/// The color and the word of each state a pull request shows.
extension PrTone {
    /// The status the color stands for, for VoiceOver.
    var label: String {
        switch self {
        case .open: L10n.t("pr.state.openBadge")
        case .draft: L10n.t("pr.state.draft")
        case .closed: L10n.t("pr.state.closed")
        case .merged: L10n.t("pr.state.merged")
        case .failed: L10n.t("pr.state.failed")
        case .pending: L10n.t("pr.state.pending")
        }
    }

    var color: Color {
        switch self {
        case .open: Color(uiColor: Palette.ok)
        case .draft, .closed, .pending: .secondary
        case .merged: Color(uiColor: Palette.merged)
        case .failed: AlertTone.waiting.ink
        }
    }
}

/// "#123" in the PR's status color.
struct PrNumberLabel: View {
    let pr: ConversationPrSummary
    var font: Font = GookoFont.badgeDigits.weight(.medium)

    var body: some View {
        let tone = pr.tone ?? .open
        Text("#\(String(pr.number))")
            .font(font)
            .strikethrough(tone == .closed)
            .foregroundStyle(tone.color)
            .lineLimit(1)
            .fixedSize()
            .accessibilityLabel(L10n.t("session.pr.accessibility", String(pr.number), tone.label))
    }
}

/// Calm, de-stressed PR tag for session rows: tiny status dot + `#123` + status word in quiet secondary ink.
struct PrStatusTag: View {
    let pr: ConversationPrSummary

    var body: some View {
        let tone = pr.tone ?? .open
        let ink: Color = tone == .failed ? tone.color : .secondary
        HStack(spacing: 5) {
            Circle()
                .fill(tone.color)
                .frame(width: 6, height: 6)
            Text("#\(String(pr.number))")
                .font(GookoFont.metaDigits)
                .strikethrough(tone == .closed)
                .foregroundStyle(ink)
            Text(tone.label)
                .font(GookoFont.meta)
                .foregroundStyle(ink)
        }
        .lineLimit(1)
        .layoutPriority(1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.t("session.pr.accessibility", String(pr.number), tone.label))
    }
}
