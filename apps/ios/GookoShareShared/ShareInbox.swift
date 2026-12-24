import Foundation

/// Something shared to an assistant from another app, waiting to go in its input box.
struct SharedItem: Sendable, Equatable, Identifiable {
    /// The name of its folder.
    let id: String
    let conversationId: String
    let text: String
    /// In the order they were shared, each under its own name.
    let files: [URL]
    let createdAt: Date
}

/// Where the share extension and Shortcuts leave what was shared until the app takes it: a folder each, holding
/// `note.json` and `files/<n>/<name>`. One is written beside the inbox and moved in whole, so the app never reads half.
struct ShareInbox: Sendable {
    /// As long as an unsent draft is kept (`ComposerDraftStore.draftTTLMs`).
    static let keepFor: TimeInterval = 14 * 24 * 60 * 60

    static let shared = ShareInbox(
        root: SharedContainer.url.appending(path: "share-inbox", directoryHint: .isDirectory))

    let root: URL

    private struct Note: Codable {
        let conversationId: String
        let text: String
        let createdAt: Date
    }

    /// One being put together: `place` its files, then `commit` it, or `discard` it.
    struct Parcel: Sendable {
        fileprivate let folder: URL

        /// Takes `source` as the `index`th file: moved when it can be, else copied; `keepingSource` always copies.
        func place(_ source: URL, named name: String, at index: Int, keepingSource: Bool = false) throws {
            let target = try slot(index, name)
            if !keepingSource, (try? FileManager.default.moveItem(at: source, to: target)) != nil { return }
            try FileManager.default.copyItem(at: source, to: target)
        }

        func place(_ data: Data, named name: String, at index: Int) throws {
            try data.write(to: slot(index, name))
        }

        func discard() {
            try? FileManager.default.removeItem(at: folder)
        }

        private func slot(_ index: Int, _ name: String) throws -> URL {
            // Discarded meanwhile: a large file can still arrive after the share was dismissed.
            guard FileManager.default.fileExists(atPath: folder.path) else { throw CancellationError() }
            let folder = folder.appending(path: "files/\(index)", directoryHint: .isDirectory)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            return folder.appending(path: SafeFileName.of(name))
        }
    }

    private var ready: URL { root.appending(path: "ready", directoryHint: .isDirectory) }
    private var unfinished: URL { root.appending(path: "unfinished", directoryHint: .isDirectory) }

    func newParcel() throws -> Parcel {
        let folder = unfinished.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return Parcel(folder: folder)
    }

    func commit(_ parcel: Parcel, to conversationId: String, text: String, now: Date = Date()) throws {
        let note = Note(conversationId: conversationId, text: text, createdAt: now)
        try JSONEncoder().encode(note).write(to: parcel.folder.appending(path: "note.json"))
        try FileManager.default.createDirectory(at: ready, withIntermediateDirectories: true)
        try FileManager.default.moveItem(
            at: parcel.folder, to: ready.appending(path: parcel.folder.lastPathComponent, directoryHint: .isDirectory))
    }

    /// What waits, oldest first. What nobody took in time is deleted, and so is what was never finished.
    func items(now: Date = Date()) -> [SharedItem] {
        for folder in children(unfinished) {
            let made = try? folder.resourceValues(forKeys: [.creationDateKey]).creationDate
            if now.timeIntervalSince(made ?? .distantPast) > 24 * 60 * 60 {
                try? FileManager.default.removeItem(at: folder)
            }
        }
        return children(ready).compactMap { folder in
            guard let data = try? Data(contentsOf: folder.appending(path: "note.json")),
                let note = try? JSONDecoder().decode(Note.self, from: data),
                now.timeIntervalSince(note.createdAt) < Self.keepFor
            else {
                try? FileManager.default.removeItem(at: folder)
                return nil
            }
            let slots = children(folder.appending(path: "files", directoryHint: .isDirectory))
                .sorted { (Int($0.lastPathComponent) ?? 0) < (Int($1.lastPathComponent) ?? 0) }
            return SharedItem(
                id: folder.lastPathComponent, conversationId: note.conversationId, text: note.text,
                files: slots.compactMap { children($0).first }, createdAt: note.createdAt)
        }
        .sorted { $0.createdAt < $1.createdAt }
    }

    func remove(_ item: SharedItem) {
        try? FileManager.default.removeItem(at: ready.appending(path: item.id, directoryHint: .isDirectory))
    }

    func clear() {
        try? FileManager.default.removeItem(at: root)
    }

    private func children(_ folder: URL) -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.creationDateKey])) ?? []
    }
}
