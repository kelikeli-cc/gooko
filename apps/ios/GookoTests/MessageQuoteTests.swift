import Foundation
import SwiftUI
import Testing
import UIKit

@testable import Gooko

/// Replying to a passage: what is quoted, where the quote goes back to, and that the draft keeps it.
@MainActor
@Suite("Messages that reply to a quote")
struct MessageQuoteTests {
    private let quote = MessageQuote(text: "All green\nShip it?", seq: 4)

    private func conversation() -> ConversationViewModel {
        let vm = ConversationViewModel(id: "s-1")
        let entries: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 1, id: "u1", text: "Is it **ready**?")),
            .assistant(ProjectedAssistantEntry(seq: 2, id: "a1", parts: [.text(text: "Let me look.")])),
            .hidden(seq: 3, id: "h1", timestamp: nil),
            .assistant(ProjectedAssistantEntry(seq: 4, id: "a2", parts: [.text(text: "## All green\n\n- Ship it?")])),
            .user(ProjectedUserEntry(seq: 5, id: "u2", text: "Yes", quote: quote)),
        ]
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "s-1", epoch: 1, seq: 5, entries: entries, total: 5, state: .idle, draft: .empty,
                unsent: []))
        return vm
    }

    @Test("A quote of a turn goes back to its last words, not to its first step; one still being sent goes nowhere")
    func goesBackToTheWordsQuoted() {
        let vm = conversation()
        #expect(vm.displayItems.count == 3)
        #expect(vm.displayItems.map { vm.quotedSeq(itemId: $0.id) } == [1, 4, 5])
        #expect(vm.quotedSeq(itemId: "sending-k1") == nil)
        #expect(vm.displayItemId(containingSeq: 4) == vm.displayItems[1].id)
    }

    @Test("A whole reply is quoted as it reads, the owner's words and code as written")
    func quotesWordsNotMarkdown() {
        let rows = ChatRow.rows(items: conversation().displayItems, draft: [], isGenerating: false)
        #expect(rows[0].quotableText == "Is it **ready**?")
        #expect(rows[1].quotableText?.contains("All green") == true)
        #expect(rows[1].quotableText?.contains("#") == false)
        #expect(
            MarkdownPlainText.lines("Run **this**:\n```sh\n# all of it\n  make -j\n```")
                == "Run this:\n# all of it\n  make -j")
    }

    @Test("The message shows its quote over the bubble, and a tap on it goes back; without an entry it is only shown")
    func showsTheQuote() throws {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        func taps(_ quote: MessageQuote?) -> (height: CGFloat, actions: [ChatAction]) {
            let row = ChatRow(id: "u2", kind: .user(text: "Yes", files: [], answers: [], quote: quote), gapAbove: 0)
            let layout = ChatRowLayoutEngine.layout(
                row, context: ChatLayoutContext(width: 393, palette: palette, expanded: []))
            return (layout.height, layout.nodes.compactMap { if case .tap(_, let action) = $0 { action } else { nil } })
        }
        #expect(taps(quote).actions == [.openQuote(seq: 4)])
        #expect(taps(MessageQuote(text: "All green")).actions.isEmpty)
        #expect(taps(MessageQuote(text: "All green")).height > taps(nil).height)
    }

    @Test("The message is drawn with its quote while it is sent, and sent with it")
    func sendsTheQuote() throws {
        let vm = conversation()
        vm.addSending(key: "k1", text: "Yes", files: [], quote: quote)
        guard case .user(_, _, _, _, _, _, let drawn) = try #require(vm.outgoing.first).item else {
            Issue.record("not a message")
            return
        }
        #expect(drawn == quote)
        for command in [
            Command.prompt(message: "Yes", quote: quote), .steer(message: "Yes", quote: quote),
            .followUp(message: "Yes", quote: quote),
        ] {
            let sent = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(command))
            #expect(sent["quote"]?["text"]?.stringValue == quote.text)
        }
    }

    @Test("A draft keeps its quote while it is typed, over a relaunch and between devices")
    func draftKeepsTheQuote() async throws {
        let suite = "gooko.tests.quote.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var clockMs: Double = 1_700_000_000_000
        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0, nowMs: { clockMs })
        var pushed: [DraftRecord] = []
        store.cloudPusher = { _, draft in
            pushed.append(draft)
            return true
        }
        store.setQuote(quote, for: "s-1")
        // A quote alone is a draft: the list says what it is about, each time it is asked.
        #expect(store.hasDraft(for: "s-1"))
        #expect(store.draftPreview(for: "s-1") == "“All green Ship it?”")
        #expect(store.draftPreview(for: "s-1") == "“All green Ship it?”")
        store.setText("Yes", for: "s-1")
        store.setText("", for: "s-1")
        store.setText("Yes, ship", for: "s-1")
        try? await Task.sleep(for: .milliseconds(30))
        #expect(pushed.last?.text == "Yes, ship")
        #expect(pushed.last?.quote == quote)
        store.flush()
        #expect(ComposerDraftStore(defaults: defaults, nowMs: { clockMs }).quote(for: "s-1") == quote)

        // Taken out on another device, with the words kept.
        clockMs += 10
        store.applyRemoteDraft(conversation: "s-1", text: "Yes, ship", updatedAt: clockMs)
        #expect(store.quote(for: "s-1") == nil)
        #expect(store.text(for: "s-1") == "Yes, ship")
        clockMs += 10
        store.applyRemoteSnapshot(["s-1": DraftRecord(text: "", updatedAt: clockMs, quote: quote)])
        #expect(store.quote(for: "s-1") == quote)
    }

    @Test("Sending takes the quote out of the draft, unless another passage was picked meanwhile")
    func sendingClearsTheQuote() throws {
        let suite = "gooko.tests.quote.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0)
        store.setQuote(quote, for: "s-1")
        store.setText("Yes", for: "s-1")
        store.clearSubmitted(for: "s-1", expectedText: "Yes", submittedAttachmentIds: [], quote: quote)
        #expect(!store.hasDraft(for: "s-1"))

        store.setText("Yes", for: "s-1")
        store.setQuote(MessageQuote(text: "Another"), for: "s-1")
        store.clearSubmitted(for: "s-1", expectedText: "Yes", submittedAttachmentIds: [], quote: quote)
        #expect(store.quote(for: "s-1")?.text == "Another")
    }

    @Test(
        "Editing a queued message puts the draft's own quote aside and brings it back; a stopped one returns its quote")
    func queueEditingKeepsTheQuote() throws {
        let suite = "gooko.tests.quote.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let app = AppState(
            historyCache: HistoryCacheStore(databaseURL: nil), draftStore: ComposerDraftStore(defaults: defaults))
        var text = "Yes"
        var staged: [StagedAttachment] = []
        var focused = false
        let draftText = Binding(get: { text }, set: { text = $0 })
        let attachments = Binding(get: { staged }, set: { staged = $0 })
        app.draftStore.setText(text, for: "s-1")
        app.draftStore.setQuote(quote, for: "s-1")

        let editor = ChatQueueEditor()
        let item = QueuedMessage(
            id: "q1", mode: "follow_up", text: "And then?", quote: MessageQuote(text: "Let me look."))
        editor.beginEdit(
            item, appState: app, conversationId: "s-1", draftText: draftText, stagedAttachments: attachments,
            focus: Binding(get: { focused }, set: { focused = $0 }))
        // The draft waits as it is; the composer shows the edited message's own quote.
        #expect(app.draftStore.quote(for: "s-1") == quote)
        #expect(app.draftStore.text(for: "s-1") == "Yes")
        editor.cancelEdit(
            appState: app, conversationId: "s-1", draftText: draftText, stagedAttachments: attachments)
        #expect(app.draftStore.quote(for: "s-1") == quote)
        #expect(text == "Yes")

        app.draftStore.clear(for: "s-1")
        editor.takeBack(
            [item], appState: app, conversationId: "s-1", draftText: draftText, stagedAttachments: attachments)
        #expect(app.draftStore.quote(for: "s-1")?.text == "Let me look.")
    }

    @MainActor
    @Test("A queued message open for editing does not cost the draft set aside, nor a send that fails meanwhile")
    func editKeepsDraft() throws {
        let suite = "gooko.edit.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let app = AppState(
            historyCache: HistoryCacheStore(databaseURL: nil), draftStore: ComposerDraftStore(defaults: defaults))
        var text = "my draft"
        var staged: [StagedAttachment] = []
        let draftText = Binding(get: { text }, set: { text = $0 })
        let attachments = Binding(get: { staged }, set: { staged = $0 })
        let editor = ChatQueueEditor()
        editor.beginEdit(
            QueuedMessage(id: "q1", mode: "follow_up", text: "first"), appState: app, conversationId: "s-1",
            draftText: draftText, stagedAttachments: attachments, focus: .constant(false))
        #expect(text == "first")
        #expect(app.draftStore.text(for: "s-1") == "my draft")
        // The failed send goes back into the draft, as `performSend` does it.
        app.draftStore.setText(
            ComposerDraftStore.joined("failed", app.draftStore.text(for: "s-1")), for: "s-1")
        #expect(text == "first")
        text = "first edited"
        editor.reconcile(
            queue: [], appState: app, conversationId: "s-1", draftText: draftText, stagedAttachments: attachments)
        #expect(text == "failed\n\nmy draft\n\nfirst edited")
        #expect(app.draftStore.text(for: "s-1") == text)

        // Only a file was put to it: that is kept too.
        editor.beginEdit(
            QueuedMessage(id: "q2", mode: "follow_up", text: "second"), appState: app, conversationId: "s-1",
            draftText: draftText, stagedAttachments: attachments, focus: .constant(false))
        let added = StagedAttachment(name: "photo.jpg", byteSize: 3)
        app.draftStore.appendAttachment(added, for: ComposerDraftStore.queueEditKey("s-1"))
        staged = [added]
        editor.reconcile(
            queue: [], appState: app, conversationId: "s-1", draftText: draftText, stagedAttachments: attachments)
        #expect(staged.map(\.id) == [added.id])
    }

    /// "first" open for editing over "my draft", its words changed.
    @MainActor
    private final class OpenEdit {
        let app: AppState
        let editor = ChatQueueEditor()
        var text = "my draft"
        private var staged: [StagedAttachment] = []
        var draftText: Binding<String> { Binding(get: { self.text }, set: { self.text = $0 }) }
        var attachments: Binding<[StagedAttachment]> { Binding(get: { self.staged }, set: { self.staged = $0 }) }

        init(_ defaults: UserDefaults) {
            app = AppState(
                historyCache: HistoryCacheStore(databaseURL: nil), draftStore: ComposerDraftStore(defaults: defaults))
            begin("q1", "first")
            text = "first edited"
        }

        func begin(_ id: String, _ words: String) {
            editor.beginEdit(
                QueuedMessage(id: id, mode: "follow_up", text: words), appState: app, conversationId: "s-1",
                draftText: draftText, stagedAttachments: attachments, focus: .constant(false))
        }

        func save() async -> String? {
            await editor.saveEdit(
                appState: app, conversationId: "s-1", draftText: draftText, stagedAttachments: attachments)
        }
    }

    @MainActor
    @Test(
        "An edit whose message the agent takes while it is being stored is kept once if it came too late, else not at all",
        arguments: [true, false])
    func editTakenWhileStored(tooLate: Bool) async throws {
        let suite = "gooko.edit.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let edit = OpenEdit(defaults)
        edit.editor.storeEdit = { app, _, _, _, _ in
            // The queue without the message is here before the answer.
            edit.editor.reconcile(
                queue: [], appState: app, conversationId: "s-1", draftText: edit.draftText,
                stagedAttachments: edit.attachments)
            return UpdateQueueResponse(ok: true, alreadySent: tooLate, queue: [])
        }
        #expect(await edit.save() == nil)
        #expect(edit.text == (tooLate ? "my draft\n\nfirst edited" : "my draft"))
        #expect(edit.app.draftStore.text(for: "s-1") == edit.text)
        #expect(!edit.editor.isEditing)
    }

    @MainActor
    @Test("One edit at a time; one that could not be stored goes to the draft when its message is gone")
    func editNotStored() async throws {
        let suite = "gooko.edit.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let edit = OpenEdit(defaults)
        edit.begin("q2", "second")
        #expect(edit.editor.editingItem?.id == "q1")
        #expect(edit.text == "first edited")
        // Not connected, and the conversation's queue is empty by now: nothing says so again.
        #expect(await edit.save() != nil)
        #expect(!edit.editor.isEditing)
        #expect(edit.text == "my draft\n\nfirst edited")
    }

    @MainActor
    @Test("An edit that could not be stored once its chat was left goes to the draft, though its message still waits")
    func editNotStoredAfterLeaving() async throws {
        let suite = "gooko.edit.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let edit = OpenEdit(defaults)
        edit.app.subscribe(conversation: "s-1")
        edit.app.viewModel(for: "s-1").applyLiveEvent(
            .object([
                "type": .string("gooko_dock"),
                "dock": .object([
                    "queue": .array([
                        .object([
                            "id": .string("q1"), "mode": .string("follow_up"), "text": .string("first"),
                            "createdAt": .number(1),
                        ])
                    ]),
                    "handoff": .array([]), "notes": .array([]), "attention": .array([]), "notices": .array([]),
                ]),
            ]))
        #expect(edit.app.viewModel(for: "s-1").queuedMessages.map(\.id) == ["q1"])
        #expect(await edit.save() != nil)
        #expect(edit.editor.isEditing, "still open here, to try again")

        edit.app.unsubscribe(conversation: "s-1")
        #expect(await edit.save() != nil)
        #expect(edit.app.draftStore.text(for: "s-1") == "my draft\n\nfirst edited")
    }

    @MainActor
    @Test("Files upload on, in the draft and in a queued message, while that message is open for editing")
    func editKeepsUploads() throws {
        let suite = "gooko.edit.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ComposerDraftStore(defaults: defaults)
        let app = AppState(historyCache: HistoryCacheStore(databaseURL: nil), draftStore: store)
        var text = "see these"
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent("gooko-\(UUID().uuidString)")
        try Data([1]).write(to: copy)
        defer { try? FileManager.default.removeItem(at: copy) }
        let uploading = StagedAttachment(name: "log.txt", byteSize: 3)
        var failed = StagedAttachment(name: "backup.zip", byteSize: 1)
        failed.error = "offline"
        failed.retryFile = copy
        store.setAttachments([uploading, failed], for: "s-1")
        var staged = store.attachments(for: "s-1")
        let draftText = Binding(get: { text }, set: { text = $0 })
        let attachments = Binding(get: { staged }, set: { staged = $0 })
        let upload = Task<Void, Never> { try? await Task.sleep(for: .seconds(60)) }
        defer { upload.cancel() }
        store.registerUploadTask(id: uploading.id, task: upload)

        let editor = ChatQueueEditor()
        editor.beginEdit(
            QueuedMessage(id: "q1", mode: "follow_up", text: "first"), appState: app, conversationId: "s-1",
            draftText: draftText, stagedAttachments: attachments, focus: .constant(false))
        #expect(staged.isEmpty)
        #expect(!upload.isCancelled)
        // Both uploads end while the message is open: one of the draft, one of the message itself.
        func file(_ digit: String, _ name: String) -> FileObject {
            FileObject(id: String(repeating: digit, count: 64), name: name, mediaType: "text/plain", size: 3)
        }
        let key = ComposerDraftStore.queueEditKey("s-1")
        let added = StagedAttachment(name: "more.txt", byteSize: 3)
        store.appendAttachment(added, for: key)
        store.updateAttachment(id: uploading.id) { $0.uploadedFile = file("a", "log.txt") }
        store.updateAttachment(id: added.id) { $0.uploadedFile = file("b", "more.txt") }
        #expect(store.attachments(for: key).map(\.uploadedFile?.name) == ["more.txt"])

        // Left like that and opened again, a chat starts from the draft.
        #expect(store.text(for: "s-1") == "see these")
        #expect(store.attachments(for: "s-1").map(\.id) == [uploading.id, failed.id])

        editor.cancelEdit(
            appState: app, conversationId: "s-1", draftText: draftText, stagedAttachments: attachments)
        #expect(text == "see these")
        #expect(staged.map(\.uploadedFile?.name) == ["log.txt", nil])
        #expect(FileManager.default.fileExists(atPath: copy.path))
        #expect(store.attachments(for: key).isEmpty)
    }
}
