import Foundation
import Observation
import SwiftUI
import UIKit

/// Coordinates queued-message editing, immediate steer promotion, and deletion in `ChatView`.
@MainActor
@Observable
public final class ChatQueueEditor {
    public var editingItem: QueuedMessage?
    public var busyItemId: String?
    public var noticeMessage: String?

    public var isEditing: Bool { editingItem != nil }

    /// The message the host is asked to store the edit of: its answer says what became of it, not the queue.
    private var savingItemId: String?

    typealias StoreEdit =
        @MainActor (AppState, _ conversation: String, _ item: String, _ text: String, _ files: [FileObject])
        async throws -> UpdateQueueResponse
    /// Asks the host to store an edit; a test answers it itself.
    @ObservationIgnored var storeEdit: StoreEdit = { appState, conversation, item, text, files in
        try await appState.updateQueue(
            conversation: conversation, .conversationsQueueEdit, itemId: item, text: text, files: files)
    }

    public init() {}

    /// The edit is over: the composer shows the draft again.
    private func restoreSavedDraft(
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>
    ) {
        let store = appState.draftStore
        store.clear(for: ComposerDraftStore.queueEditKey(conversationId))
        draftText.wrappedValue = store.text(for: conversationId)
        stagedAttachments.wrappedValue = store.attachments(for: conversationId)
    }

    /// Whether the edit holds something the queued message did not: other words, or an attachment put to it (one on its
    /// way up has no file yet).
    private func wasEdited(_ item: QueuedMessage, text: String, attachments: [StagedAttachment]) -> Bool {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty && words != item.text.trimmingCharacters(in: .whitespacesAndNewlines) { return true }
        let had = Set((item.files ?? []).map(\.id))
        return attachments.contains { attachment in attachment.uploadedFile.map { !had.contains($0.id) } ?? true }
    }

    /// Starts editing a queued item in the composer: its text & attachments in a draft of their own, so the
    /// conversation's stays as it is, uploads included. One at a time: another one would take the place of its words.
    public func beginEdit(
        _ item: QueuedMessage,
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>,
        focus: Binding<Bool>
    ) {
        guard item.sender == nil, editingItem == nil, savingItemId == nil else { return }
        let store = appState.draftStore
        store.setText(draftText.wrappedValue, for: conversationId)
        editingItem = item
        noticeMessage = nil
        let key = ComposerDraftStore.queueEditKey(conversationId)
        store.clear(for: key)
        store.setText(item.text, for: key)
        store.setAttachments((item.files ?? []).map(ComposerDraftStore.staged), for: key)
        draftText.wrappedValue = item.text
        stagedAttachments.wrappedValue = store.attachments(for: key)
        focus.wrappedValue = true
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
        guard let editing = editingItem, editing.id != savingItemId else { return }
        if !queue.contains(where: { $0.id == editing.id }) {
            editingItem = nil
            if wasEdited(editing, text: draftText.wrappedValue, attachments: stagedAttachments.wrappedValue) {
                keepEdited(
                    appState: appState, conversationId: conversationId, draftText: draftText,
                    stagedAttachments: stagedAttachments)
            } else {
                restoreSavedDraft(
                    appState: appState, conversationId: conversationId, draftText: draftText,
                    stagedAttachments: stagedAttachments)
                noticeMessage = L10n.t("queue.notice.alreadySent")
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
        savingItemId = item.id
        defer {
            busyItemId = nil
            savingItemId = nil
        }
        let rawDraft = draftText.wrappedValue
        let trimmed = rawDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let readyFiles = stagedAttachments.wrappedValue.compactMap(\.uploadedFile)
        do {
            let res = try await storeEdit(appState, conversationId, item.id, trimmed, readyFiles)
            // Over already: cancelled, or ended by a Stop, which put the draft back.
            guard editingItem?.id == item.id else { return nil }
            editingItem = nil
            if res.alreadySent {
                if wasEdited(item, text: rawDraft, attachments: stagedAttachments.wrappedValue) {
                    keepEdited(
                        appState: appState, conversationId: conversationId, draftText: draftText,
                        stagedAttachments: stagedAttachments)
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
            // As above: what is open now is not this edit.
            guard editingItem?.id == item.id else { return nil }
            savingItemId = nil
            guard appState.subscribed.contains(conversationId) else {
                // The chat was left meanwhile, and with it what is open here: the draft is the only place to keep it.
                editingItem = nil
                let key = ComposerDraftStore.queueEditKey(conversationId)
                if wasEdited(item, text: rawDraft, attachments: appState.draftStore.attachments(for: key)) {
                    keepEdited(
                        appState: appState, conversationId: conversationId, draftText: draftText,
                        stagedAttachments: stagedAttachments)
                }
                return error.localizedDescription
            }
            // It may have left the queue while the answer was awaited.
            reconcile(
                queue: appState.viewModel(for: conversationId).queuedMessages, appState: appState,
                conversationId: conversationId, draftText: draftText, stagedAttachments: stagedAttachments)
            return error.localizedDescription
        }
    }

    public func steerNow(_ item: QueuedMessage, appState: AppState, conversationId: String) async -> String? {
        guard item.sender == nil, busyItemId == nil else { return nil }
        busyItemId = item.id
        defer { busyItemId = nil }
        do {
            let res = try await appState.updateQueue(
                conversation: conversationId, .conversationsQueueSendNow, itemId: item.id)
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
            let res = try await appState.updateQueue(
                conversation: conversationId, .conversationsQueueDelete, itemId: item.id)
            if res.alreadySent {
                noticeMessage = L10n.t("queue.notice.alreadySent")
            }
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// A Stop took these out of the queue: back into the composer, words and attachments, under what was there.
    public func takeBack(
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
        let store = appState.draftStore
        store.setText(draftText.wrappedValue, for: conversationId)
        let taken = store.putBack(items, for: conversationId)
        draftText.wrappedValue = store.text(for: conversationId)
        stagedAttachments.wrappedValue = store.attachments(for: conversationId)
        appState.dismissUnsent(taken.map(\.id), conversation: conversationId)
    }

    /// The message being edited is out of the queue: what was edited stays, under the draft.
    private func keepEdited(
        appState: AppState,
        conversationId: String,
        draftText: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>
    ) {
        let store = appState.draftStore
        let text = ComposerDraftStore.joined(store.text(for: conversationId), draftText.wrappedValue)
        store.setText(text, for: conversationId)
        store.moveAttachments(from: ComposerDraftStore.queueEditKey(conversationId), to: conversationId)
        restoreSavedDraft(
            appState: appState, conversationId: conversationId, draftText: draftText,
            stagedAttachments: stagedAttachments)
        noticeMessage = L10n.t("queue.notice.sentKeptDraft")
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
            _ = try await appState.updateQueue(conversation: conversationId, .conversationsQueueClear)
            return nil
        } catch {
            return error.localizedDescription
        }
    }
}
