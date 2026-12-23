import SwiftUI
import UIKit

/// A message of the history: who and when, then its words.
struct ChatHistoryMessageRow: View {
    let message: MessageRecord
    let timestampMs: Double
    let assistantName: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(who)
                    .font(GookoFont.meta)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(TaskText.time(timestampMs))
                    .font(GookoFont.metaDigits)
            }
            .foregroundStyle(.secondary)
            Text(HighlightedSnippet.text(message.snippet, highlights: message.highlights))
                .font(GookoFont.secondary)
                .foregroundStyle(.primary)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var who: String {
        switch message.role {
        case "user": message.senderName ?? L10n.t("common.you")
        case "assistant": assistantName ?? L10n.t("common.assistant")
        case "tool": L10n.t("common.tool")
        default: L10n.t("common.notice")
        }
    }
}

/// A file or a link: its mark, its name, and one line about it.
struct ChatHistoryItemRow<Mark: View>: View {
    static var textInset: CGFloat { 48 }

    let title: String
    let detail: String
    let timestampMs: Double
    @ViewBuilder let mark: Mark

    var body: some View {
        HStack(spacing: 12) {
            mark
                .frame(width: 36, height: 36)
                .background(Color(.secondarySystemFill), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(GookoFont.secondary)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text("\(detail) · \(TaskText.time(timestampMs))")
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

struct ChatHistoryLinkRow: View {
    let link: LinkRecord
    let timestampMs: Double
    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            if let url = URL(string: link.url) { openURL(url) }
        } label: {
            ChatHistoryItemRow(title: link.title, detail: link.host, timestampMs: timestampMs) {
                if let brand = ChatLinkIcon.fromServerKind(link.iconKind) {
                    // Many marks in one list: their colors would be all one sees.
                    ChatLinkBrandView(icon: brand, size: 18).grayscale(1)
                } else {
                    Image(systemName: "globe")
                        .font(GookoFont.secondaryMedium)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .buttonStyle(.plain)
    }
}

/// Pictures and videos, newest first, under their months.
struct ChatHistoryMediaGrid: View {
    let appState: AppState
    let records: [ConversationRecord]
    let onGoTo: (Int) -> Void

    private static let columns = [GridItem(.adaptive(minimum: 104), spacing: 2)]

    var body: some View {
        LazyVGrid(columns: Self.columns, spacing: 2) {
            ForEach(ChatHistoryModel.byMonth(records), id: \.month) { group in
                Section {
                    ForEach(group.records) { record in
                        if case .media(let file) = record.content {
                            ChatHistoryMediaCell(appState: appState, file: file) { open(file) }
                                .contextMenu {
                                    Button {
                                        onGoTo(record.seq)
                                    } label: {
                                        Label(L10n.t("search.jumpToMessage"), systemImage: "bubble.left")
                                    }
                                }
                        }
                    }
                } header: {
                    Text(group.month.formatted(.dateTime.year().month(.wide).locale(L10n.currentLocale)))
                        .font(GookoFont.metaMedium)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16)
                        .padding(.top, 14)
                        .padding(.bottom, 6)
                }
            }
        }
    }

    private func open(_ file: FileObject) {
        guard let presenter = UIViewController.topMost else { return }
        if file.mediaType.hasPrefix("video/") {
            let video = ChatVideoInfo(
                fileId: file.id, mediaType: file.mediaType, durationMs: file.durationMs, name: file.name)
            ChatVideoPlayer.present(video, appState: appState, from: presenter.view)
            return
        }
        let pictures = records.compactMap { record -> FileObject? in
            guard case .media(let file) = record.content, !file.mediaType.hasPrefix("video/") else { return nil }
            return file
        }
        let viewer = ChatImageViewerController(
            appState: appState,
            items: pictures.enumerated().map {
                ChatGalleryItem(rowId: "", indexInRow: $0.offset, source: .file($0.element))
            },
            initialIndex: pictures.firstIndex { $0.id == file.id } ?? 0,
            initialImage: appState.fileCache.anyCachedImage(for: "file:\(file.id)"),
            sourceViewProvider: { _ in nil }
        )
        presenter.present(viewer, animated: false)
    }
}

private struct ChatHistoryMediaCell: View {
    let appState: AppState
    let file: FileObject
    let onTap: () -> Void
    @State private var image: UIImage?

    private var isVideo: Bool { file.mediaType.hasPrefix("video/") }
    private var length: String? {
        ChatVideoInfo(fileId: file.id, mediaType: file.mediaType, durationMs: file.durationMs, name: file.name)
            .lengthLabel
    }

    var body: some View {
        Button(action: onTap) {
            Color(.secondarySystemFill)
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .allowsHitTesting(false)
                    } else {
                        Image(systemName: isVideo ? "video" : "photo")
                            .foregroundStyle(.tertiary)
                    }
                }
                .clipped()
                .overlay(alignment: .bottomTrailing) {
                    if isVideo {
                        Label(length ?? "", systemImage: "play.fill")
                            .font(GookoFont.badgeDigits)
                            .foregroundStyle(.white)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(.black.opacity(0.55), in: Capsule())
                            .padding(4)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(file.name)
        .task(id: file.id) {
            let fileId = file.id
            image = try? await appState.fileCache.image(for: "file:\(fileId)#thumb", maxPixelSize: 512) { _ in
                try await appState.readFileData(fileId: fileId, thumb: true)
            }
        }
    }
}
