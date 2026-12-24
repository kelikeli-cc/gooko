import Foundation
import UIKit
import Testing
@testable import Gooko

@MainActor
@Suite("ComposerDraftStore")
struct ComposerDraftStoreTests {
    private func makeDefaults() -> (UserDefaults, String) {
        let suite = "gooko.tests.drafts.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        return (defaults, suite)
    }

    @Test("Persists per-conversation text drafts across reload and strips whitespace-only entries")
    func persistsAndReloads() {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0)
        store.setText("等会记得发版", for: "main")
        store.setText("切走回来别丢", for: "sess-1")
        store.flush()

        #expect(store.text(for: "main") == "等会记得发版")
        #expect(store.draftPreview(for: "sess-1") == "切走回来别丢")

        store.setText("   \n ", for: "sess-1")
        store.flush()
        #expect(!store.hasDraft(for: "sess-1"))

        let reloaded = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0)
        #expect(reloaded.text(for: "main") == "等会记得发版")
        #expect(reloaded.text(for: "sess-1").isEmpty)
    }

    @Test("clearSubmitted preserves newer typing while dropping submitted text")
    func clearSubmittedGuardsConcurrentEdits() {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0)
        store.setText("first", for: "main")
        store.setText("second", for: "main")
        store.clearSubmitted(for: "main", expectedText: "first", submittedAttachmentIds: [])
        #expect(store.text(for: "main") == "second")

        store.clearSubmitted(for: "main", expectedText: "second", submittedAttachmentIds: [])
        #expect(!store.hasDraft(for: "main"))
    }

    @Test("Expires drafts after 14 days and reconciles cloud snapshots with LWW and offline protection")
    func cloudSyncAndTTL() async {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        var clockMs: Double = 1_700_000_000_000
        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0, nowMs: { clockMs })
        store.setText("offline edit", for: "offline-conv")
        store.applyRemoteDraft(conversation: "cleared-elsewhere", text: "from mac", updatedAt: clockMs - 1000)

        var pushed: [(String, String)] = []
        store.cloudPusher = { conv, draft in
            pushed.append((conv, draft.text))
            return true
        }

        store.applyRemoteSnapshot([
            "main": DraftRecord(text: "synced from mac", updatedAt: clockMs + 500)
        ])
        try? await Task.sleep(for: .milliseconds(30))

        #expect(store.text(for: "main") == "synced from mac")
        #expect(store.text(for: "cleared-elsewhere").isEmpty)
        #expect(store.text(for: "offline-conv") == "offline edit")
        #expect(pushed.contains(where: { $0.0 == "offline-conv" && $0.1 == "offline edit" }))

        // Advance past 14-day TTL -> drafts expire automatically.
        clockMs += ComposerDraftStore.draftTTLMs + 1000
        #expect(store.text(for: "main").isEmpty)
        #expect(!store.hasDraft(for: "main"))
    }

    @Test("Offline draft clear leaves a tombstone that beats older cloud drafts on reconnect")
    func offlineDeleteTombstoneWinsOverOlderSnapshot() async {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }

        var clockMs: Double = 1_700_000_000_000
        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0, nowMs: { clockMs })
        store.applyRemoteDraft(conversation: "main", text: "stale from desktop", updatedAt: clockMs)
        #expect(store.text(for: "main") == "stale from desktop")

        // User clears offline while disconnected.
        clockMs += 5_000
        store.setText("", for: "main")
        #expect(store.text(for: "main").isEmpty)

        // Reconnect snapshot arrives with the older cloud copy; tombstone wins and pushes empty clear.
        var pushed: [(String, String)] = []
        store.cloudPusher = { conv, draft in
            pushed.append((conv, draft.text))
            return true
        }
        store.applyRemoteSnapshot([
            "main": DraftRecord(text: "stale from desktop", updatedAt: clockMs - 5_000)
        ])
        try? await Task.sleep(for: .milliseconds(30))

        #expect(store.text(for: "main").isEmpty)
        #expect(pushed.contains(where: { $0.0 == "main" && $0.1.isEmpty }))
    }

    @Test(
        "A draft's uploaded files travel with it: sent along, kept across a relaunch, taken from another device")
    func attachmentsTravelWithTheDraft() async throws {
        let suite = "composer-draft-attachments-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let clockMs: Double = 1_700_000_000_000
        let photo = FileObject(
            id: String(repeating: "a", count: 64), name: "photo.png", mediaType: "image/png", size: 10)

        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0, nowMs: { clockMs })
        var pushed: [(String, [String])] = []
        store.cloudPusher = { _, draft in
            pushed.append((draft.text, (draft.files ?? []).map(\.id)))
            return true
        }
        store.setText("看这张", for: "main")
        var staged = StagedAttachment(name: "photo.png", byteSize: 10)
        store.appendAttachment(staged, for: "main")
        staged.uploadedFile = photo
        staged.uploadProgress = 1
        store.updateAttachment(id: staged.id, for: "main") { $0 = staged }
        try? await Task.sleep(for: .milliseconds(30))
        #expect(pushed.last?.0 == "看这张")
        #expect(pushed.last?.1 == [photo.id])
        store.flush()

        let relaunched = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0, nowMs: { clockMs })
        #expect(relaunched.attachments(for: "main").map(\.uploadedFile?.id) == [photo.id])

        let other = ComposerDraftStore(
            defaults: try #require(UserDefaults(suiteName: suite + "-other")), cloudDebounceMs: 0, nowMs: { clockMs })
        defer { UserDefaults().removePersistentDomain(forName: suite + "-other") }
        other.applyRemoteDraft(conversation: "main", text: "看这张", updatedAt: clockMs + 10, files: [photo])
        #expect(other.text(for: "main") == "看这张")
        #expect(other.attachments(for: "main").map(\.uploadedFile?.id) == [photo.id])
        other.applyRemoteDraft(conversation: "main", text: "看这张", updatedAt: clockMs + 20, files: [])
        #expect(other.attachments(for: "main").isEmpty)
    }

    @Test("A picture loaded later for a draft's attachment counts as a change, so the tray shows it")
    func loadedPreviewIsAChange() {
        let photo = FileObject(
            id: String(repeating: "b", count: 64), name: "photo.png", mediaType: "image/png", size: 10)
        var waiting = StagedAttachment(name: "photo.png", byteSize: 10)
        waiting.uploadedFile = photo
        waiting.uploadProgress = 1
        var loaded = StagedAttachment(id: waiting.id, name: "photo.png", previewImage: UIImage(), byteSize: 10)
        loaded.uploadedFile = photo
        loaded.uploadProgress = 1
        #expect(waiting != loaded)
    }

    @Test("A failed file's copy goes with its attachment, however the draft is emptied")
    func dropsTheCopiesOfFailedFiles() throws {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 0)

        func stageFailed(for key: String) throws -> (id: UUID, copy: URL) {
            let copy = FileManager.default.temporaryDirectory.appendingPathComponent("gooko-\(UUID().uuidString)")
            try Data([1]).write(to: copy)
            var item = StagedAttachment(name: "backup.zip", byteSize: 1)
            item.error = "offline"
            item.retryFile = copy
            store.appendAttachment(item, for: key)
            return (item.id, copy)
        }
        let removed = try stageFailed(for: "main")
        store.removeAttachment(id: removed.id, for: "main")
        let cleared = try stageFailed(for: "main")
        store.clear(for: "main")
        let unpaired = try stageFailed(for: "main")
        store.clearAll()
        for copy in [removed.copy, cleared.copy, unpaired.copy] {
            #expect(!FileManager.default.fileExists(atPath: copy.path))
        }
    }

    @Test("File storage persists across relaunches")
    @MainActor
    func fileStoragePersistence() throws {
        let suite = "gooko.drafts.file.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { UserDefaults().removePersistentDomain(forName: suite) }

        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
            "gooko-drafts-\(UUID().uuidString)", isDirectory: true)
        let fileURL = dir.appendingPathComponent("composer-drafts-v2.json")
        defer { try? FileManager.default.removeItem(at: dir) }

        let first = ComposerDraftStore(defaults: defaults, storageURL: fileURL, cloudDebounceMs: 0)
        first.setText("新版草稿", for: "main")
        first.flush()
        #expect(FileManager.default.fileExists(atPath: fileURL.path))
        #expect(defaults.data(forKey: "gooko.composerDrafts.v2") == nil)

        let relaunched = ComposerDraftStore(defaults: defaults, storageURL: fileURL, cloudDebounceMs: 0)
        #expect(relaunched.text(for: "main") == "新版草稿")

        // The host lets go of a message put back right after: it is on disk by then, and one with no room is not taken.
        let file = FileObject(id: String(repeating: "1", count: 64), name: "shot.png", mediaType: "image/png", size: 12)
        let back = QueuedMessage(id: "k1", mode: "follow_up", text: "one more thing", files: [file, file])
        let long = QueuedMessage(id: "k2", mode: "follow_up", text: String(repeating: "x", count: 64 * 1024))
        #expect(relaunched.putBack([back, long], for: "main").map(\.id) == ["k1"])
        let again = ComposerDraftStore(defaults: defaults, storageURL: fileURL, cloudDebounceMs: 0)
        #expect(again.text(for: "main") == "新版草稿\n\none more thing")
        #expect(again.attachments(for: "main").count == 1)
    }
}
