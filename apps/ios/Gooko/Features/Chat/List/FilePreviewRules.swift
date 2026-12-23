import CoreGraphics
import Foundation

/// What a file is, by its name, and which pictures are tall: `src/shared/file-preview.json`, the table the server and
/// the desktop app read (`src/shared/file-preview.ts`), shipped in the app (`project.yml`).
enum FilePreviewRules {
    private struct Table: Decodable, Sendable {
        struct TallImage: Decodable, Sendable {
            let ratio: CGFloat
            let box: CGFloat
        }

        var tallImage = TallImage(ratio: 2.5, box: 240)
        var maxImagePixels: CGFloat = 120_000_000
        var extensions: [String: [String]] = [:]
        var names: [String: [String]] = [:]
        var icons: [String: String] = [:]
    }

    private static let table = SharedTable.load("file-preview", empty: Table())

    private static func inverted(_ kinds: [String: [String]]) -> [String: String] {
        var out: [String: String] = [:]
        for (kind, words) in kinds {
            for word in words { out[word] = kind }
        }
        return out
    }

    private static let kindByExtension = inverted(table.extensions)
    private static let kindByName = inverted(table.names)

    /// The kind of a file by its name (`pdf`, `table`, `text`, …); nil for one the table does not know.
    static func kind(forName pathOrName: String) -> String? {
        // What follows the last slash: nothing in `archive.zip/`, a folder.
        let name = (pathOrName.split(separator: "/", omittingEmptySubsequences: false).last ?? "")
            .trimmingCharacters(in: .whitespaces).lowercased()
        if let kind = kindByName[name] { return kind }
        // A leading dot is a hidden file's (`.env`), not an extension's.
        guard let dot = name.lastIndex(of: "."), dot > name.startIndex else { return nil }
        return kindByExtension[String(name[name.index(after: dot)...])]
    }

    /// The mark of a file by its name; nil for an unknown kind.
    static func icon(forName name: String) -> ChatLinkIcon? {
        kind(forName: name).flatMap { table.icons[$0] }.flatMap(ChatLinkIcon.init(rawValue:))
    }

    /// The side of the square a tall picture is cut to in a conversation, in points.
    static var tallImageBox: CGFloat { table.tallImage.box }

    /// Decoded whole it would take hundreds of megabytes (four bytes a pixel), more than a phone gives an app.
    static func isOversized(_ size: CGSize) -> Bool {
        size.width * size.height > table.maxImagePixels
    }

    /// A long screenshot or poster, by its width over its height: shown cut to its top in a conversation, and by width
    /// with scrolling when opened.
    static func isTall(aspect: CGFloat) -> Bool {
        aspect > 0 && 1 / aspect > table.tallImage.ratio
    }
}
