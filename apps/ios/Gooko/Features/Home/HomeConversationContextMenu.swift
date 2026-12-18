import SwiftUI
import UIKit

extension View {
    /// Telegram-style long-press context menu for Home conversation rows with quick actions and a cached message peek.
    func conversationContextMenu(
        conversation: ConversationInfo,
        assistantAvatar: AvatarSpec? = nil,
        appState: AppState,
        onOpen: (() -> Void)? = nil,
        onArchive: (() -> Void)? = nil
    ) -> some View {
        let bubbleTone = ChatBubbleTone.resolve(
            conversationId: conversation.id, kind: conversation.kind, avatar: assistantAvatar)
        return contextMenu {
            if let onOpen {
                Button {
                    onOpen()
                } label: {
                    Label(L10n.t("home.openConversation"), systemImage: "bubble.left.and.bubble.right")
                }
            }
            if conversation.unread {
                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    appState.markRead(conversation: conversation.id)
                } label: {
                    Label(L10n.t("home.markRead"), systemImage: "checkmark.bubble")
                }
            }
            if conversation.kind == "session" {
                Button {
                    UIPasteboard.general.string = conversation.title
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                } label: {
                    Label(L10n.t("home.copyTitle"), systemImage: "doc.on.doc")
                }
            }
            if let onArchive {
                Button(role: .destructive) {
                    onArchive()
                } label: {
                    Label(L10n.t("common.archive"), systemImage: "archivebox")
                }
            }
        } preview: {
            ConversationPeekPreview(
                conversation: conversation,
                bubbleTone: bubbleTone,
                cachedItems: Array(appState.cachedDisplayItems(for: conversation.id).suffix(3))
            )
        }
    }
}

private struct ConversationPeekPreview: View {
    let conversation: ConversationInfo
    let bubbleTone: ChatBubbleTone
    let cachedItems: [DisplayItem]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Text(conversation.title)
                    .font(GookoFont.secondarySemibold)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if let branch = conversation.branch, !branch.isEmpty {
                    Text(branch)
                        .font(GookoFont.badgeMono)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }

            Divider().opacity(0.4)

            if cachedItems.isEmpty {
                inlineText(
                    conversation.preview?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
                        ? (conversation.preview ?? "") : L10n.t("chat.startConversation")
                )
                .font(GookoFont.meta)
                .foregroundStyle(.secondary)
                .lineLimit(4)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(cachedItems) { item in
                        peekRow(for: item)
                    }
                }
            }
        }
        .padding(14)
        .frame(width: 310, alignment: .leading)
        .background(Color(uiColor: ChatPalette.canvasBackground))
    }

    private func inlineText(_ raw: String) -> Text {
        let cleaned =
            raw
            .split(whereSeparator: \.isNewline)
            .compactMap { line -> String? in
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                if trimmed.isEmpty || trimmed.hasPrefix("```") { return nil }
                if let heading = trimmed.range(of: #"^#{1,6}\s+"#, options: .regularExpression) {
                    return String(trimmed[heading.upperBound...])
                }
                return trimmed
            }
            .joined(separator: " ")
        let source = cleaned.isEmpty ? raw : cleaned
        let opts = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        let prepared = ChatMarkdown.cjkFriendlyEmphasis(source)
        if let attributed = try? AttributedString(markdown: prepared, options: opts) {
            return Text(prepared == source ? attributed : ChatMarkdown.removingCJKSentinels(attributed))
        }
        return Text(source)
    }

    @ViewBuilder
    private func peekRow(for item: DisplayItem) -> some View {
        switch item {
        case .user(_, let text, let files, let answers, _, _):
            let summary =
                !text.isEmpty
                ? text
                : (!answers.isEmpty
                    ? answers.map(\.answer).joined(separator: L10n.t("tool.listSeparator"))
                    : files.map(\.name).joined(separator: ", "))
            HStack {
                Spacer(minLength: 36)
                inlineText(summary)
                    .font(GookoFont.meta)
                    .foregroundStyle(Color(uiColor: ChatPalette.userBubbleTextColor))
                    .lineLimit(3)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(
                        Color(uiColor: bubbleTone.fill), in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(Color(uiColor: bubbleTone.stroke), lineWidth: 1)
                    )
            }
        case .assistant:
            let text = item.copyableText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? L10n.t("common.assistant")
            inlineText(text)
                .font(GookoFont.meta)
                .foregroundStyle(.primary)
                .lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .notice(_, let title, let preview, _, _, _):
            Text(L10n.t("home.context.notice", title, preview))
                .font(GookoFont.badge)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        case .trigger(_, let trigger):
            Text(trigger.title)
                .font(GookoFont.badge)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        case .runResultCards(_, let cards, _, _):
            let summary = cards.map { card in
                let snippet = card.plainSnippet
                return snippet.isEmpty ? card.title : "\(card.title)  \(snippet)"
            }.joined(separator: "\n")
            Text(summary)
                .font(GookoFont.badge)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        case .routineResult(_, let title, let body):
            Text("\(title)\n\(body)")
                .font(GookoFont.badge)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        case .compaction(_, let summary, _):
            Text(summary)
                .font(GookoFont.badge)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
    }
}
