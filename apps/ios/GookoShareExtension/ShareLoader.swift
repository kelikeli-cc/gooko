import Foundation
import UniformTypeIdentifiers

/// Reads what another app shares into a parcel. Files are moved on disk, never read into memory: an extension that
/// uses more than about 120 MB is ended.
@MainActor
enum ShareLoader {
    struct Loaded {
        let text: String
        let files: Int
        /// How many things could not be read.
        let unreadable: Int

        var isEmpty: Bool { text.isEmpty && files == 0 }
    }

    static func load(_ items: [NSExtensionItem], into parcel: ShareInbox.Parcel) async -> Loaded {
        var texts: [String] = []
        var links: [URL] = []
        var files = 0
        var unreadable = 0
        for provider in items.flatMap({ $0.attachments ?? [] }) {
            if Task.isCancelled { break }
            // A file says its own type beside being a file URL, so a shared .txt is a file and a selection is text.
            if !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
                    if let link = await link(provider) { links.append(link) } else { unreadable += 1 }
                    continue
                }
                if provider.hasItemConformingToTypeIdentifier(UTType.text.identifier),
                    let text = await text(provider)
                {
                    texts.append(text)
                    continue
                }
            }
            if await file(provider, into: parcel, at: files) { files += 1 } else { unreadable += 1 }
        }
        let caption = items.compactMap { $0.attributedContentText?.string ?? $0.attributedTitle?.string }.first
        return Loaded(
            text: SharedText.compose(caption: caption, texts: texts, links: links), files: files,
            unreadable: unreadable)
    }

    private static func link(_ provider: NSItemProvider) async -> URL? {
        await withCheckedContinuation { continuation in
            _ = provider.loadObject(ofClass: URL.self) { @Sendable url, _ in continuation.resume(returning: url) }
        }
    }

    private static func text(_ provider: NSItemProvider) async -> String? {
        guard provider.canLoadObject(ofClass: String.self) else { return nil }
        return await withCheckedContinuation { continuation in
            _ = provider.loadObject(ofClass: String.self) { @Sendable text, _ in continuation.resume(returning: text) }
        }
    }

    private static func file(_ provider: NSItemProvider, into parcel: ShareInbox.Parcel, at index: Int) async -> Bool {
        // The first type is the richest one the app offers; the file URL itself is only where that file is.
        let type =
            provider.registeredTypeIdentifiers.first { $0 != UTType.fileURL.identifier } ?? UTType.data.identifier
        let suggested = provider.suggestedName
        return await withCheckedContinuation { continuation in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type) { @Sendable url, _ in
                // The file is gone once this returns.
                let placed: Void? = url.flatMap { url in
                    try? parcel.place(url, named: name(suggested, for: url), at: index)
                }
                continuation.resume(returning: placed != nil)
            }
        }
    }

    /// The name the app suggests, which often lacks the extension, or the file's own.
    nonisolated private static func name(_ suggested: String?, for url: URL) -> String {
        guard let suggested, !suggested.isEmpty else { return url.lastPathComponent }
        let ext = url.pathExtension
        guard !ext.isEmpty, (suggested as NSString).pathExtension.lowercased() != ext.lowercased() else {
            return suggested
        }
        return "\(suggested).\(ext)"
    }
}
