import SwiftUI
import UIKit

/// Auto-dismissing frosted top pill toast for queue state notices (e.g. item sent while editing).
struct ChatQueueNoticeToast: View {
    let message: String
    let onDismiss: () -> Void

    var body: some View {
        Button(action: onDismiss) {
            Label(message, systemImage: "info.circle")
                .font(GookoFont.meta)
                .lineLimit(2)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .motionTransition(.move(edge: .top).combined(with: .opacity))
        .task(id: message) {
            try? await Task.sleep(for: .milliseconds(2500))
            guard !Task.isCancelled else { return }
            onDismiss()
        }
    }
}

/// Glass queue dock rendered directly above `ChatComposerBar`: one row per message, each with what happens to it next
/// (a status line), its text across the full width, and its actions on the right — send now for a follow-up, and a
/// menu for edit / delete. The header (count and clear all) only shows when several wait.
public struct ChatQueueDockView: View {
    let appState: AppState
    let queue: [QueuedMessage]
    /// Messages the host holds that the agent does not have yet (nothing to edit), with what they wait for.
    var waiting: [QueuedMessage] = []
    var waitingLabel = ""
    let editingId: String?
    let busyItemId: String?
    let onSteerNow: (QueuedMessage) -> Void
    let onEdit: (QueuedMessage) -> Void
    let onCancelEdit: () -> Void
    let onDelete: (QueuedMessage) -> Void
    let onClearAll: () -> Void
    let onPreviewImages: ([ChatGalleryItem], Int) -> Void

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .footnote) private var maxRowsHeight: CGFloat = 220
    private static let hitTarget: CGFloat = 44
    private static let cornerRadius: CGFloat = 22
    @State private var rowsHeight: CGFloat = hitTarget

    private var followUpRanks: [String: Int] {
        var ranks: [String: Int] = [:]
        var n = 0
        for item in queue where !item.isSteer {
            n += 1
            ranks[item.id] = n
        }
        return ranks
    }

    private var ownQueueCount: Int {
        queue.reduce(0) { $0 + ($1.sender == nil ? 1 : 0) }
    }

    private var followUpTotal: Int {
        queue.reduce(0) { $0 + ($1.isSteer ? 0 : 1) }
    }

    public var body: some View {
        if queue.isEmpty && waiting.isEmpty {
            EmptyView()
        } else {
            VStack(alignment: .leading, spacing: 0) {
                if queue.count + waiting.count >= 2 {
                    queueHeader
                    Divider().opacity(0.4).padding(.horizontal, 14)
                }
                // The dock is as tall as its rows; only past the cap do they scroll. (A ScrollView on its own takes
                // all the height it is offered, so it is given the rows' measured height.)
                ScrollView(.vertical, showsIndicators: false) {
                    queueRows
                        .onGeometryChange(for: CGFloat.self) {
                            $0.size.height
                        } action: {
                            rowsHeight = $0
                        }
                }
                .scrollBounceBehavior(.basedOnSize)
                .frame(height: min(rowsHeight, maxRowsHeight))
            }
            .clipShape(RoundedRectangle(cornerRadius: Self.cornerRadius, style: .continuous))
            .glassEffect(.regular, in: .rect(cornerRadius: Self.cornerRadius))
            .padding(.horizontal, 12)
        }
    }

    private var queueRows: some View {
        VStack(spacing: 0) {
            ForEach(Array(queue.enumerated()), id: \.element.id) { index, item in
                if index > 0 {
                    Divider().opacity(0.35).padding(.horizontal, 14)
                }
                queueRow(item)
            }
            ForEach(Array(waiting.enumerated()), id: \.element.id) { index, item in
                if index > 0 || !queue.isEmpty {
                    Divider().opacity(0.35).padding(.horizontal, 14)
                }
                waitingRow(item)
            }
        }
    }

    private var queueHeader: some View {
        HStack(spacing: 6) {
            Text(L10n.t("queue.header", queue.count + waiting.count))
                .font(GookoFont.metaDigitsMedium)
                .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            if ownQueueCount >= 2 {
                Button(L10n.t("queue.clear")) {
                    onClearAll()
                }
                .font(GookoFont.metaMedium)
                .foregroundStyle(.secondary)
                .frame(minHeight: 32)
                .contentShape(Rectangle())
                .disabled(busyItemId != nil)
            }
        }
        .padding(.leading, 16)
        .padding(.trailing, 14)
        .padding(.top, 4)
        .frame(minHeight: 36)
    }

    /// One is edited at a time.
    private func isAnotherEdited(_ item: QueuedMessage) -> Bool {
        editingId != nil && editingId != item.id
    }

    private func displayText(for item: QueuedMessage) -> String {
        item.trigger?.line.words ?? item.text
    }

    /// On its way to the agent: what it waits for, and its text; no actions until the agent has it.
    private func waitingRow(_ item: QueuedMessage) -> some View {
        let shown = displayText(for: item)
        return VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 5) {
                ProgressView()
                    .controlSize(.mini)
                Text(waitingLabel)
                    .font(GookoFont.badgeMedium)
                    .lineLimit(1)
            }
            .foregroundStyle(.secondary)
            if let quote = item.quote { QueuedQuoteLine(quote: quote) }
            Text(shown.isEmpty ? item.files?.first?.name ?? L10n.t("queue.emptyMessage") : shown)
                .font(GookoFont.meta)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
    }

    private func queueRow(_ item: QueuedMessage) -> some View {
        let isOwn = item.sender == nil
        let isEditing = isOwn && editingId == item.id
        let isBusy = busyItemId == item.id || busyItemId == "__all__"
        let content = rowContent(item, isOwn: isOwn, isEditing: isEditing, isBusy: isBusy)

        return Group {
            if !isOwn {
                content
            } else if dynamicTypeSize.isAccessibilitySize {
                // Large text keeps the row's full width; the actions move under it.
                VStack(alignment: .trailing, spacing: 4) {
                    content
                    rowActions(item, isEditing: isEditing, isBusy: isBusy)
                }
            } else {
                HStack(alignment: .center, spacing: 6) {
                    content
                    rowActions(item, isEditing: isEditing, isBusy: isBusy)
                }
            }
        }
        .padding(.leading, 16)
        .padding(.trailing, isOwn ? 6 : 16)
        .padding(.vertical, 8)
        .background(isEditing ? Color.primary.opacity(0.06) : Color.clear)
        .contextMenu {
            if isOwn && !isBusy {
                rowMenuItems(item, isEditing: isEditing)
            }
        }
    }

    /// What happens to the message next, who sent it, and whether it is in the composer being edited.
    private func statusLine(_ item: QueuedMessage, isEditing: Bool) -> some View {
        let status: (symbol: String, text: String) =
            item.isSteer
            ? ("bolt.fill", L10n.t("queue.steerPending"))
            : (
                "clock",
                followUpTotal >= 2
                    ? followUpRanks[item.id].map { L10n.t("queue.rank", $0) } ?? L10n.t("queue.followUpPending")
                    : L10n.t("queue.followUpPending")
            )
        return HStack(spacing: 4) {
            Label {
                Text(status.text).lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
            } icon: {
                Image(systemName: status.symbol).imageScale(.small)
            }
            .labelStyle(QueueStatusLabelStyle())
            .foregroundStyle(item.isSteer ? Color.primary : Color.secondary)
            .layoutPriority(1)
            if let sender = item.sender {
                Text("·")
                Text(L10n.t("queue.fromSender", sender.name))
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                    .truncationMode(.tail)
            }
            if isEditing {
                Text("·")
                Text(L10n.t("queue.editing"))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
            }
        }
        .font(GookoFont.badgeMedium)
        .foregroundStyle(.secondary)
    }

    private func rowContent(_ item: QueuedMessage, isOwn: Bool, isEditing: Bool, isBusy: Bool) -> some View {
        let imageAttachments = (item.files ?? []).filter { $0.isRenderableInlineImage }
        let otherAttachments = (item.files ?? []).filter { !$0.isRenderableInlineImage }
        let displayText = displayText(for: item)
        let textBody = VStack(alignment: .leading, spacing: 3) {
            statusLine(item, isEditing: isEditing)
            if let quote = item.quote { QueuedQuoteLine(quote: quote) }
            if !displayText.isEmpty {
                Text(displayText)
                    .font(GookoFont.meta)
                    .foregroundStyle(isOwn ? .primary : .secondary)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 4 : 2)
                    .multilineTextAlignment(.leading)
            } else if imageAttachments.isEmpty && otherAttachments.isEmpty {
                Text(L10n.t("queue.emptyMessage"))
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())

        return VStack(alignment: .leading, spacing: 3) {
            if isOwn {
                // Tapping the status and text opens the message in the composer (tapping again while editing cancels).
                Button {
                    if isEditing { onCancelEdit() } else { onEdit(item) }
                } label: {
                    textBody
                }
                .buttonStyle(.plain)
                .disabled(isBusy || isAnotherEdited(item))
                .accessibilityHint(isEditing ? L10n.t("queue.cancelEditA11y") : L10n.t("queue.editItemA11y"))
            } else {
                textBody
            }

            if !imageAttachments.isEmpty || !otherAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Array(imageAttachments.enumerated()), id: \.element.id) { idx, file in
                            QueueThumbButton(appState: appState, file: file) {
                                onPreviewImages(imageAttachments.map { ChatGalleryItem(source: .file($0)) }, idx)
                            }
                        }
                        ForEach(otherAttachments, id: \.id) { file in
                            HStack(spacing: 4) {
                                ChatLinkBrandView(icon: .forFile(file.name), size: 13)
                                Text(file.name)
                                    .font(GookoFont.badge)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                            }
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 7)
                            .frame(height: 24)
                            .background(
                                Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                            )
                            .frame(maxWidth: 140)
                        }
                    }
                    .padding(.top, 3)
                }
            }
        }
    }

    /// Send now (a follow-up only: a steer already goes in after this step) and a menu with edit / delete.
    private func rowActions(_ item: QueuedMessage, isEditing: Bool, isBusy: Bool) -> some View {
        HStack(spacing: 0) {
            Menu {
                rowMenuItems(item, isEditing: isEditing)
            } label: {
                Image(systemName: "ellipsis")
                    .font(GookoFont.metaSemibold)
                    .foregroundStyle(.secondary)
                    .frame(width: 30, height: 30)
                    .background(Color(.tertiarySystemFill), in: Circle())
                    .frame(width: 40, height: Self.hitTarget)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("common.more"))
            if !item.isSteer {
                Button {
                    onSteerNow(item)
                } label: {
                    Image(systemName: "arrow.up")
                        .font(GookoFont.metaSemibold)
                        .foregroundStyle(Color(uiColor: ChatPalette.composerActionIcon))
                        .frame(width: 30, height: 30)
                        .background(Circle().fill(Color(uiColor: ChatPalette.composerActionFill)))
                        .frame(width: 40, height: Self.hitTarget)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.t("queue.steerNowA11y"))
            }
        }
        .disabled(isBusy)
        .opacity(isBusy ? 0.45 : 1)
    }

    @ViewBuilder
    private func rowMenuItems(_ item: QueuedMessage, isEditing: Bool) -> some View {
        if !item.isSteer {
            Button {
                onSteerNow(item)
            } label: {
                Label(L10n.t("queue.steerNowA11y"), systemImage: "arrow.up")
            }
        }
        Button {
            if isEditing { onCancelEdit() } else { onEdit(item) }
        } label: {
            Label(isEditing ? L10n.t("queue.cancelEditA11y") : L10n.t("queue.edit"), systemImage: "pencil")
        }
        .disabled(isAnotherEdited(item))
        Button(role: .destructive) {
            onDelete(item)
        } label: {
            Label(L10n.t("common.delete"), systemImage: "trash")
        }
    }
}

/// Icon and title close together (the default label style spaces them for a list row).
private struct QueueStatusLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 3) {
            configuration.icon
            configuration.title
        }
    }
}

private struct QueueThumbButton: View {
    let appState: AppState
    let file: FileObject
    let onTap: () -> Void

    @State private var image: UIImage?

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 7, style: .continuous)
        Button(action: onTap) {
            Color(.tertiarySystemFill)
                .overlay {
                    if let image {
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFill()
                            .allowsHitTesting(false)
                    } else {
                        Image(systemName: "photo")
                            .font(GookoFont.badge)
                            .foregroundStyle(.secondary)
                            .allowsHitTesting(false)
                    }
                }
                .frame(width: 36, height: 36)
                .clipShape(shape)
                .overlay {
                    shape.strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5)
                }
                .contentShape(shape)
        }
        .contentShape(shape)
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t("queue.previewImageA11y", file.name))
        .task(id: file.id) {
            let fileId = file.id
            image = try? await appState.fileCache.image(
                for: "file:\(fileId)#thumb", maxPixelSize: 256, topOnly: true
            ) { _ in
                try await appState.readFileData(fileId: fileId, thumb: true)
            }
        }
    }
}
