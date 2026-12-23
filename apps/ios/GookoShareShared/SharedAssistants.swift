import Foundation

/// The folder the app shares with its share extension: the App Group's. A build signed without App Groups (a free Apple
/// ID) keeps it to the app alone, which still serves Shortcuts; its share extension then finds no assistants.
enum SharedContainer {
    static let url: URL =
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: PushHostIdentity.appGroupID())
        ?? URL.applicationSupportDirectory.appending(path: "Gooko", directoryHint: .isDirectory)
}

/// An assistant (or the person's own Gooko) as the system shows it outside the app: its name and its picture, never
/// anything said in its chat.
struct SharedAssistant: Codable, Sendable, Equatable, Identifiable {
    /// Its conversation's id.
    let id: String
    let name: String
    /// A square PNG.
    let avatar: Data
}

/// What the app leaves for its share extension and for Shortcuts, which run without a connection: the assistants, the
/// last one talked with first, and the language chosen in the app.
struct SharedAssistants: Codable, Sendable, Equatable {
    var language: String
    var assistants: [SharedAssistant]

    static let defaultURL = SharedContainer.url.appending(path: "assistants.json")

    static func load(from url: URL = defaultURL) -> SharedAssistants? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(SharedAssistants.self, from: data)
    }

    func save(to url: URL = defaultURL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(self).write(to: url, options: .atomic)
    }

    static func clear(at url: URL = defaultURL) {
        try? FileManager.default.removeItem(at: url)
    }
}
