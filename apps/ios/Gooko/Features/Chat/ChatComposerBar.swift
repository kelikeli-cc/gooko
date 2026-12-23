import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// iOS 26 Liquid Glass chat composer: a single-row 48 pt pill (`+`, input, send/stop) that expands smoothly for
/// multi-line text, staged attachments, and queue edits; native image paste via `UITextView`.
public struct ChatComposerBar: View {
    public static let maxAttachments = 12
    /// A staged picture in the tray: big enough to tell what it is; a tap opens it full screen.
    static let thumbSize: CGFloat = 88

    let placeholder: String
    /// The conversation's colors: its send button is an assistant's own.
    let tone: ChatBubbleTone
    @Binding var text: String
    @Binding var stagedAttachments: [StagedAttachment]
    @Binding var isInputFocused: Bool
    let isRunning: Bool
    /// Stop applies though no turn runs (a compaction, a message on its way): an empty composer offers Stop.
    let canStop: Bool
    let isConnected: Bool
    let isSending: Bool
    let editingQueueItem: QueuedMessage?
    /// What the message replies to.
    let quote: MessageQuote?
    let onRemoveQuote: () -> Void
    let onSend: () -> Void
    let onQueue: () -> Void
    let onSaveQueueEdit: () -> Void
    let onCancelQueueEdit: () -> Void
    let onAbort: () -> Void
    let onPickPhotos: (PhotoSelection) -> Void
    let onPickFiles: ([URL]) -> Void
    let onPasteImages: ([Data]) -> Void
    let onCapturePhoto: (UIImage) -> Void
    let onRetryAttachment: (UUID) -> Void
    let onRemoveAttachment: (UUID) -> Void
    let onPreviewImages: (QueuePreviewPayload) -> Void

    @State private var showAttachSheet = false
    @State private var pendingAction: AttachAction?
    @Binding var attachNotice: String?
    @State private var showCamera = false
    @State private var showFileImporter = false
    /// The full library, opened once the attach sheet has closed, with what that sheet had chosen.
    @State private var library: LibraryRequest?

    init(
        placeholder: String,
        tone: ChatBubbleTone,
        text: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>,
        isInputFocused: Binding<Bool>,
        isRunning: Bool,
        canStop: Bool = false,
        isConnected: Bool,
        isSending: Bool,
        editingQueueItem: QueuedMessage? = nil,
        quote: MessageQuote? = nil,
        onRemoveQuote: @escaping () -> Void = {},
        onSend: @escaping () -> Void,
        onQueue: @escaping () -> Void = {},
        onSaveQueueEdit: @escaping () -> Void = {},
        onCancelQueueEdit: @escaping () -> Void = {},
        onAbort: @escaping () -> Void,
        attachNotice: Binding<String?>,
        onPickPhotos: @escaping (PhotoSelection) -> Void,
        onPickFiles: @escaping ([URL]) -> Void = { _ in },
        onPasteImages: @escaping ([Data]) -> Void = { _ in },
        onCapturePhoto: @escaping (UIImage) -> Void = { _ in },
        onRetryAttachment: @escaping (UUID) -> Void = { _ in },
        onRemoveAttachment: @escaping (UUID) -> Void,
        onPreviewImages: @escaping (QueuePreviewPayload) -> Void = { _ in }
    ) {
        self.placeholder = placeholder
        self.tone = tone
        self._text = text
        self._stagedAttachments = stagedAttachments
        self._isInputFocused = isInputFocused
        self.isRunning = isRunning
        self.canStop = canStop
        self.isConnected = isConnected
        self.isSending = isSending
        self.editingQueueItem = editingQueueItem
        self.quote = quote
        self.onRemoveQuote = onRemoveQuote
        self.onSend = onSend
        self.onQueue = onQueue
        self.onSaveQueueEdit = onSaveQueueEdit
        self.onCancelQueueEdit = onCancelQueueEdit
        self.onAbort = onAbort
        self._attachNotice = attachNotice
        self.onPickPhotos = onPickPhotos
        self.onPickFiles = onPickFiles
        self.onPasteImages = onPasteImages
        self.onCapturePhoto = onCapturePhoto
        self.onRetryAttachment = onRetryAttachment
        self.onRemoveAttachment = onRemoveAttachment
        self.onPreviewImages = onPreviewImages
    }

    private var isEditingQueue: Bool {
        editingQueueItem != nil
    }

    private var hasSubmittableContent: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || stagedAttachments.contains { $0.uploadedFile != nil }
    }

    private var isUploadingAny: Bool {
        stagedAttachments.contains { $0.uploadedFile == nil && $0.error == nil }
    }

    private var isBusy: Bool {
        isSending || isUploadingAny
    }

    private var canSend: Bool {
        isConnected && hasSubmittableContent && !isBusy
    }

    private var canAddAttachments: Bool {
        isConnected && stagedAttachments.count < Self.maxAttachments
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let editing = editingQueueItem {
                HStack(spacing: 6) {
                    Image(systemName: "pencil")
                        .font(GookoFont.badgeSemibold)
                        .foregroundStyle(.primary)
                    Text(editing.isSteer ? L10n.t("composer.editingMessage") : L10n.t("composer.editingQueue"))
                        .font(GookoFont.metaSemibold)
                        .foregroundStyle(.primary)
                    Text(L10n.t("composer.clearToDelete"))
                        .font(GookoFont.badge)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Button(L10n.t("common.cancel")) {
                        onCancelQueueEdit()
                    }
                    .font(GookoFont.metaMedium)
                    .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 14)
                .padding(.top, 10)
                .padding(.bottom, 6)
                Divider().opacity(0.35)
            }

            if let quote {
                ChatQuoteBar(quote: quote, onRemove: isEditingQueue ? nil : onRemoveQuote)
                    .motionTransition(.opacity.combined(with: .move(edge: .bottom)))
            }

            if !stagedAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(stagedAttachments) { item in
                            stagedChip(item)
                                .motionTransition(.scale(scale: 0.85).combined(with: .opacity))
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.top, 10)
                    .padding(.bottom, 2)
                }
            }
            if let message = trayLine {
                Text(message)
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .padding(.horizontal, 14)
                    .padding(.top, 6)
                    .padding(.bottom, 2)
            }

            // Single-row concentric pill: 34 pt circles inside 44 pt hit targets + 2 pt outer padding = 7 pt inset
            // (7 + 17 = 24 pt outer corner radius). Buttons stay bottom-aligned as multi-line text grows upward.
            HStack(alignment: .bottom, spacing: 0) {
                attachMenu
                PasteableComposerTextView(
                    text: $text,
                    isFocused: $isInputFocused,
                    placeholder: isEditingQueue
                        ? L10n.t("composer.editPlaceholder")
                        : (isRunning ? L10n.t("composer.queuePlaceholder") : placeholder),
                    canPasteImages: canAddAttachments,
                    onPasteImages: onPasteImages
                )
                actionButton
            }
            .padding(.horizontal, 2)
            .padding(.vertical, 2)
        }
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .animation(.snappy(duration: 0.22), value: stagedAttachments.map(\.id))
        .animation(.snappy(duration: 0.22), value: quote)
        .animation(.snappy(duration: 0.2), value: canSend)
        .animation(.snappy(duration: 0.2), value: isRunning)
        .animation(.snappy(duration: 0.2), value: canStop)
        .animation(.snappy(duration: 0.2), value: isBusy)
        .fullScreenCover(isPresented: $showCamera) {
            // Downsample and JPEG-encode once off the main actor instead of double-encoding a full-res shot.
            CameraPicker { image in
                onCapturePhoto(image)
            }
            .ignoresSafeArea()
        }
        .sheet(isPresented: $showAttachSheet, onDismiss: finishSelection) {
            AttachSheet(staged: stagedAttachments, limit: Self.maxAttachments, action: $pendingAction)
        }
        .sheet(item: $library) { request in
            LibraryPicker(selection: request.selection) { selection in
                library = nil
                onPickPhotos(selection)
            }
        }
        .task(id: attachNotice) {
            guard attachNotice != nil else { return }
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { attachNotice = nil }
        }
        .fileImporter(
            isPresented: $showFileImporter,
            allowedContentTypes: [.item],
            allowsMultipleSelection: true
        ) { result in
            if case .success(let urls) = result, !urls.isEmpty {
                onPickFiles(urls)
            }
        }
    }

    private var trayLine: String? {
        if let attachNotice { return attachNotice }
        let failed = stagedAttachments.filter { $0.error != nil }
        guard let message = failed.first?.error else { return nil }
        let text = failed.count > 1 ? L10n.t("composer.someFailed", failed.count) : message
        return failed.contains(where: \.canRetry) ? "\(text) · \(L10n.t("composer.tapToRetry"))" : text
    }

    private func finishSelection() {
        if let selection = pendingAction?.committedSelection {
            onPickPhotos(selection)
        } else if case .camera = pendingAction {
            showCamera = true
        } else if case .files = pendingAction {
            showFileImporter = true
        } else if case .library(let selection) = pendingAction {
            library = LibraryRequest(selection: selection)
        }
        pendingAction = nil
    }

    private var attachMenu: some View {
        Button {
            isInputFocused = false
            showAttachSheet = true
        } label: {
            // The same round shape as Send, in grey: a control, quieter than the one that sends.
            Image(systemName: "plus")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(isConnected ? Color.primary : Color(.tertiaryLabel))
                .frame(width: 34, height: 34)
                .background(Circle().fill(Color(.secondarySystemFill)))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!isConnected)
        .accessibilityLabel(L10n.t("composer.addAttachmentA11y"))
    }

    /// A round control of the bottom row: filled when it acts, quiet when it cannot (glass would sit on the card's glass).
    private func roundAction(_ systemImage: String, size: CGFloat = 15, enabled: Bool = true) -> some View {
        Image(systemName: systemImage)
            .font(.system(size: size, weight: .bold))
            .foregroundStyle(enabled ? Color(uiColor: tone.onSend) : Color(.tertiaryLabel))
            .frame(width: 34, height: 34)
            .background(
                Circle().fill(enabled ? Color(uiColor: tone.send) : Color(.tertiarySystemFill))
            )
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
    }

    private var busyAction: some View {
        ProgressView()
            .controlSize(.small)
            .tint(Color(uiColor: tone.onSend))
            .frame(width: 34, height: 34)
            .background(Circle().fill(Color(uiColor: tone.send)))
            .frame(width: 44, height: 44)
    }

    @ViewBuilder
    private var actionButton: some View {
        if isEditingQueue {
            if isBusy {
                busyAction
            } else {
                Button(action: onSaveQueueEdit) {
                    roundAction(hasSubmittableContent ? "checkmark" : "trash", size: 14, enabled: isConnected)
                }
                .buttonStyle(.plain)
                .disabled(!isConnected)
                .accessibilityLabel(
                    hasSubmittableContent ? L10n.t("composer.saveEditA11y") : L10n.t("composer.clearDeleteA11y"))
            }
        } else if (isRunning || (canStop && !isBusy)) && !hasSubmittableContent {
            Button(action: onAbort) {
                roundAction("stop.fill", size: 12, enabled: isConnected)
            }
            .buttonStyle(.plain)
            .disabled(!isConnected)
            .accessibilityLabel(L10n.t("composer.stopA11y"))
        } else if isBusy {
            busyAction
                .accessibilityLabel(isUploadingAny ? L10n.t("composer.uploadingA11y") : L10n.t("composer.sendingA11y"))
        } else if canSend && isRunning {
            Button(action: onQueue) {
                HStack(spacing: 3) {
                    Image(systemName: "arrow.up")
                        .font(GookoFont.badgeSemibold)
                    Text(L10n.t("composer.queueButton"))
                        .font(GookoFont.metaSemibold)
                }
                .foregroundStyle(Color(uiColor: tone.onSend))
                .padding(.horizontal, 12)
                .frame(minHeight: 34)
                .background(Capsule().fill(Color(uiColor: tone.send)))
                .padding(5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("composer.enqueueA11y"))
        } else {
            Button(action: onSend) {
                roundAction("arrow.up", size: 16, enabled: canSend)
            }
            .buttonStyle(.plain)
            .disabled(!canSend)
            .accessibilityLabel(L10n.t("composer.sendA11y"))
        }
    }

    @ViewBuilder
    private func stagedChip(_ item: StagedAttachment) -> some View {
        if let img = item.previewImage {
            stagedImageChip(item, image: img)
        } else if item.uploadedFile?.isRenderableInlineImage == true || item.uploadedFile?.isVideo == true
            || (item.isPicture && item.error == nil && item.uploadedFile == nil)
        {
            // Reserve the thumb frame while the host preview loads so the tray never jumps from a file card.
            let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
            ZStack(alignment: .topTrailing) {
                ZStack {
                    Color(.tertiarySystemFill)
                    ProgressView()
                        .controlSize(.small)
                }
                .frame(width: Self.thumbSize, height: Self.thumbSize)
                .clipShape(shape)
                .overlay {
                    shape.strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5)
                }
                Button {
                    onRemoveAttachment(item.id)
                } label: {
                    ZStack {
                        Circle()
                            .fill(Color.black.opacity(0.64))
                            .frame(width: 20, height: 20)
                        Image(systemName: "xmark")
                            .font(.system(size: 9, weight: .bold))
                            .foregroundStyle(.white)
                    }
                    .frame(width: 40, height: 40, alignment: .topTrailing)
                    .padding(.top, 4)
                    .padding(.trailing, 4)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L10n.t("composer.removeAttachmentA11y", item.name))
            }
            .frame(width: Self.thumbSize, height: Self.thumbSize)
        } else {
            stagedFileChip(item)
        }
    }

    @ViewBuilder
    private func stagedImageChip(_ item: StagedAttachment, image: UIImage) -> some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        ZStack(alignment: .topTrailing) {
            Color.clear
                .overlay {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .allowsHitTesting(false)
                }
                .frame(width: Self.thumbSize, height: Self.thumbSize)
                .clipShape(shape)
                .overlay {
                    if item.uploadedFile == nil && item.error == nil {
                        shape.fill(.black.opacity(0.42))
                        ProgressView(value: item.uploadProgress)
                            .progressViewStyle(.circular)
                            .controlSize(.small)
                            .tint(.white)
                    } else if item.error != nil {
                        shape.fill(.black.opacity(0.42))
                        Image(systemName: item.canRetry ? "arrow.clockwise" : "exclamationmark.triangle.fill")
                            .font(GookoFont.meta)
                            .foregroundStyle(.white)
                    } else if item.isVideo {
                        Image(systemName: "play.fill")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(.white)
                            .frame(width: 22, height: 22)
                            .background(.black.opacity(0.5), in: Circle())
                    }
                }
                .overlay {
                    shape.strokeBorder(
                        item.error != nil ? Color.orange.opacity(0.6) : Color.primary.opacity(0.1),
                        lineWidth: item.error != nil ? 1 : 0.5
                    )
                }
                .contentShape(shape)
                .onTapGesture {
                    if item.canRetry {
                        onRetryAttachment(item.id)
                    } else if item.error == nil {
                        preview(item)
                    }
                }
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(L10n.t("attach.photo"))

            // Inset close pill inside top-right corner (matching affectUI desktop `.composer-file-rm`), with generous hit target.
            Button {
                onRemoveAttachment(item.id)
            } label: {
                ZStack {
                    Circle()
                        .fill(Color.black.opacity(0.64))
                        .frame(width: 20, height: 20)
                    Image(systemName: "xmark")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(.white)
                }
                .frame(width: 40, height: 40, alignment: .topTrailing)
                .padding(.top, 4)
                .padding(.trailing, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("composer.removeAttachmentA11y", item.name))
        }
        .frame(width: Self.thumbSize, height: Self.thumbSize)
    }

    /// The pictures in the tray, full screen from the one tapped: the host's copy once uploaded, the tray's until then.
    private func preview(_ item: StagedAttachment) {
        let pictures = stagedAttachments.filter { $0.previewImage != nil && !$0.isVideo && $0.error == nil }
        guard let index = pictures.firstIndex(where: { $0.id == item.id }) else { return }
        let items = pictures.map {
            QueuePreviewItem(
                id: $0.id.uuidString, name: $0.name, fileId: $0.uploadedFile?.id, localImage: $0.previewImage)
        }
        onPreviewImages(QueuePreviewPayload(items: items, initialIndex: index))
    }

    @ViewBuilder
    private func stagedFileChip(_ item: StagedAttachment) -> some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        let isUploading = item.uploadedFile == nil && item.error == nil
        let subtitle: String = {
            if let err = item.error { return err }
            if isUploading { return L10n.t("composer.uploading") }
            if let size = item.byteSize {
                return Int64(size).formatted(.byteCount(style: .file))
            }
            return L10n.t("common.file")
        }()

        ZStack(alignment: .topTrailing) {
            HStack(spacing: 8) {
                ZStack {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(item.error != nil ? Color.orange.opacity(0.12) : Color(.tertiarySystemFill))
                        .frame(width: 34, height: 34)
                    if isUploading {
                        ProgressView()
                            .controlSize(.mini)
                    } else if item.error != nil {
                        Image(systemName: item.canRetry ? "arrow.clockwise" : "exclamationmark.triangle.fill")
                            .font(GookoFont.badge)
                            .foregroundStyle(.orange)
                    } else {
                        Image(systemName: Self.fileSymbol(for: item.name))
                            .font(GookoFont.secondaryMedium)
                            .foregroundStyle(.primary)
                    }
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(item.name)
                        .font(GookoFont.metaMedium)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(subtitle)
                        .font(GookoFont.badgeDigits)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .padding(.trailing, 18)
            }
            .padding(.horizontal, 10)
            .frame(
                minWidth: 138, maxWidth: 210, minHeight: Self.thumbSize, maxHeight: Self.thumbSize, alignment: .leading
            )
            .background(Color(.secondarySystemBackground).opacity(0.85), in: shape)
            .contentShape(shape)
            .onTapGesture {
                if item.canRetry { onRetryAttachment(item.id) }
            }
            .overlay {
                shape.strokeBorder(
                    item.error != nil ? Color.orange.opacity(0.6) : Color.primary.opacity(0.1),
                    lineWidth: item.error != nil ? 1 : 0.5
                )
            }

            Button {
                onRemoveAttachment(item.id)
            } label: {
                ZStack {
                    Circle()
                        .fill(Color(.tertiarySystemFill))
                        .frame(width: 20, height: 20)
                    Image(systemName: "xmark")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(.secondary)
                }
                .frame(width: 40, height: 40, alignment: .topTrailing)
                .padding(.top, 5)
                .padding(.trailing, 5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.t("composer.removeAttachmentA11y", item.name))
        }
        .frame(height: Self.thumbSize)
    }

    private static func fileSymbol(for name: String) -> String {
        let ext = URL(fileURLWithPath: name).pathExtension.lowercased()
        switch ext {
        case "pdf": return "doc.richtext"
        case "zip", "gz", "tar", "7z", "rar": return "doc.zipper"
        case "md", "txt", "log", "csv", "json", "yml", "yaml", "xml": return "doc.text"
        case "swift", "ts", "tsx", "js", "jsx", "py", "rs", "go", "c", "cpp", "h", "sh", "css", "html":
            return "chevron.left.forwardslash.chevron.right"
        default: return "doc"
        }
    }
}

/// The library asked for from the attach sheet: a new one each time, so the picker starts from what that sheet had chosen.
private struct LibraryRequest: Identifiable {
    let id = UUID()
    let selection: PhotoSelection
}
