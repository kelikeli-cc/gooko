import SwiftUI

/// One color rule for a PR wherever it shows (list, header). Mirrors `prTone` in the desktop app's format.ts.
enum PrTone: Equatable {
    case open, draft, closed, merged, failed, pending

    init(_ pr: ConversationPrSummary) {
        switch pr.state.uppercased() {
        case "MERGED": self = .merged
        case "CLOSED": self = .closed
        default:
            if pr.checks == "fail" {
                self = .failed
            } else if pr.checks == "pending" {
                self = .pending
            } else {
                self = pr.draft ? .draft : .open
            }
        }
    }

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
        case .open: .green
        case .draft, .closed: .secondary
        case .merged: .purple
        case .failed: .red
        case .pending: .orange
        }
    }
}

/// "#123" in the PR's status color.
struct PrNumberLabel: View {
    let pr: ConversationPrSummary
    var font: Font = GookoFont.badgeDigits.weight(.medium)

    var body: some View {
        let tone = PrTone(pr)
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
        let tone = PrTone(pr)
        let ink: Color = tone == .failed ? .red : .secondary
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
