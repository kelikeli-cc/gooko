import Foundation
import Observation
import SwiftUI
import UIKit

/// Coordinates queued-message editing, immediate steer promotion, deletion, and fullscreen image preview in `ChatView`.
@MainActor
@Observable
public final class ChatQueueEditor {
    public var editingItem: QueuedMessage?
    public var busyItemId: String?
    public var previewPayload: QueuePreviewPayload?
    public var noticeMessage: String?

    @ObservationIgnored private var savedDraft: (text: String, attachments: [StagedAttachment], quote: MessageQuote?)?

    public var isEditing: Bool { editingItem != nil }

    public init() {}

    private func restoreSavedDraft(
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>
    ) {
        let saved = savedDraft
        savedDraft = nil
        appState.draftStore.clear(for: conversationId)
        if let saved {
            appState.draftStore.setText(saved.text, for: conversationId)
            appState.draftStore.setQuote(saved.quote, for: conversationId)
            for att in saved.attachments {
                appState.draftStore.appendAttachment(att, for: conversationId)
            }
            draftText.wrappedValue = saved.text
            stagedAttachments.wrappedValue = appState.draftStore.attachments(for: conversationId)
        } else {
            draftText.wrappedValue = ""
            stagedAttachments.wrappedValue = []
        }
    }

    /// Starts editing a queued item: stashes any existing composer draft, loads the item's text & attachments,
    /// and hydrates host image thumbnails asynchronously so they can be previewed in the composer.
    public func beginEdit(
        _ item: QueuedMessage,
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>,
        focus: Binding<Bool>
    ) {
        guard item.sender == nil else { return }
        if editingItem == nil {
            savedDraft = (
                text: draftText.wrappedValue, attachments: stagedAttachments.wrappedValue,
                quote: appState.draftStore.quote(for: conversationId)
            )
        }
        editingItem = item
        noticeMessage = nil
        appState.draftStore.clear(for: conversationId)
        draftText.wrappedValue = item.text

        var seeded: [StagedAttachment] = []
        for file in item.files ?? [] {
            var staged = StagedAttachment(
                name: file.name, previewImage: nil, byteSize: file.size, isVideo: file.isVideo)
            staged.uploadedFile = file
            staged.uploadProgress = 1
            seeded.append(staged)
        }
        for s in seeded {
            appState.draftStore.appendAttachment(s, for: conversationId)
        }
        stagedAttachments.wrappedValue = appState.draftStore.attachments(for: conversationId)
        focus.wrappedValue = true

        let targetId = item.id
        for staged in seeded {
            guard let file = staged.uploadedFile, file.isRenderableInlineImage || file.isVideo else { continue }
            let stagedId = staged.id
            let fileId = file.id
            Task { @MainActor [weak self] in
                guard
                    let img = try? await appState.fileCache.image(
                        for: "file:\(fileId)#thumb", maxPixelSize: 256,
                        fetcher: { _ in
                            try await appState.readFileData(fileId: fileId, thumb: true)
                        })
                else { return }
                guard let self, self.editingItem?.id == targetId else { return }
                appState.draftStore.updateAttachment(id: stagedId, for: conversationId) { current in
                    var updated = StagedAttachment(
                        id: current.id, name: current.name, previewImage: img, byteSize: current.byteSize,
                        isVideo: current.isVideo)
                    updated.uploadedFile = current.uploadedFile
                    updated.uploadProgress = current.uploadProgress
                    updated.error = current.error
                    current = updated
                }
                stagedAttachments.wrappedValue = appState.draftStore.attachments(for: conversationId)
            }
        }
    }

    public func cancelEdit(
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>
    ) {
        editingItem = nil
        restoreSavedDraft(
            appState: appState, conversationId: conversationId, draftText: draftText,
            stagedAttachments: stagedAttachments)
    }

    public func reconcile(
        queue: [QueuedMessage],
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>
    ) {
        guard let editing = editingItem else { return }
        if !queue.contains(where: { $0.id == editing.id }) {
            editingItem = nil
            let currentTrimmed = draftText.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
            if currentTrimmed == editing.text.trimmingCharacters(in: .whitespacesAndNewlines) {
                restoreSavedDraft(
                    appState: appState, conversationId: conversationId, draftText: draftText,
                    stagedAttachments: stagedAttachments)
                noticeMessage = L10n.t("queue.notice.alreadySent")
            } else {
                savedDraft = nil
                appState.draftStore.setText(draftText.wrappedValue, for: conversationId)
                noticeMessage = L10n.t("queue.notice.sentKeptDraft")
            }
        }
    }

    public func saveEdit(
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>
    ) async -> String? {
        guard let item = editingItem, busyItemId == nil else { return nil }
        busyItemId = item.id
        defer { busyItemId = nil }
        let rawDraft = draftText.wrappedValue
        let trimmed = rawDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let readyFiles = stagedAttachments.wrappedValue.compactMap(\.uploadedFile)
        do {
            let res = try await appState.updateQueue(
                conversation: conversationId,
                action: "edit",
                itemId: item.id,
                text: trimmed,
                files: readyFiles
            )
            editingItem = nil
            if res.alreadySent {
                if !trimmed.isEmpty && trimmed != item.text.trimmingCharacters(in: .whitespacesAndNewlines) {
                    savedDraft = nil
                    appState.draftStore.setText(rawDraft, for: conversationId)
                    noticeMessage = L10n.t("queue.notice.sentKeptDraft")
                } else {
                    restoreSavedDraft(
                        appState: appState, conversationId: conversationId, draftText: draftText,
                        stagedAttachments: stagedAttachments)
                    noticeMessage = L10n.t("queue.notice.alreadySent")
                }
            } else {
                restoreSavedDraft(
                    appState: appState, conversationId: conversationId, draftText: draftText,
                    stagedAttachments: stagedAttachments)
            }
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    public func steerNow(_ item: QueuedMessage, appState: AppState, conversationId: String) async -> String? {
        guard item.sender == nil, busyItemId == nil else { return nil }
        busyItemId = item.id
        defer { busyItemId = nil }
        do {
            let res = try await appState.updateQueue(conversation: conversationId, action: "steer_now", itemId: item.id)
            if res.alreadySent {
                noticeMessage = L10n.t("queue.notice.alreadySent")
            }
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    public func deleteItem(
        _ item: QueuedMessage,
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>
    ) async -> String? {
        guard item.sender == nil, busyItemId == nil else { return nil }
        busyItemId = item.id
        defer { busyItemId = nil }
        if editingItem?.id == item.id {
            cancelEdit(
                appState: appState, conversationId: conversationId, draftText: draftText,
                stagedAttachments: stagedAttachments)
        }
        do {
            let res = try await appState.updateQueue(conversation: conversationId, action: "delete", itemId: item.id)
            if res.alreadySent {
                noticeMessage = L10n.t("queue.notice.alreadySent")
            }
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// A Stop took these out of the queue: back into the composer, words and attachments, under what was there.
    public func restoreStopped(
        _ items: [QueuedMessage],
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>
    ) {
        guard !items.isEmpty else { return }
        if editingItem != nil {
            cancelEdit(
                appState: appState, conversationId: conversationId, draftText: draftText,
                stagedAttachments: stagedAttachments)
        }
        let words = items.map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(
            separator: "\n\n")
        let before = draftText.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let text = before.isEmpty ? words : (words.isEmpty ? draftText.wrappedValue : "\(before)\n\n\(words)")
        appState.draftStore.setText(text, for: conversationId)
        appState.draftStore.appendUploaded(items.flatMap { $0.files ?? [] }, for: conversationId)
        if appState.draftStore.quote(for: conversationId) == nil {
            appState.draftStore.setQuote(items.compactMap(\.quote).first, for: conversationId)
        }
        draftText.wrappedValue = text
        stagedAttachments.wrappedValue = appState.draftStore.attachments(for: conversationId)
    }

    public func clearAll(
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>
    ) async -> String? {
        guard busyItemId == nil else { return nil }
        busyItemId = "__all__"
        defer { busyItemId = nil }
        if editingItem != nil {
            cancelEdit(
                appState: appState, conversationId: conversationId, draftText: draftText,
                stagedAttachments: stagedAttachments)
        }
        do {
            _ = try await appState.updateQueue(conversation: conversationId, action: "clear_all")
            return nil
        } catch {
            return error.localizedDescription
        }
    }
}
