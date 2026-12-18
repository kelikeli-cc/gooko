import Foundation

/// A file picked in Files, read off the main actor with its size checked.
enum PickedFile {
    static func read(_ url: URL, maxBytes: Int) async -> Result<Data, Error> {
        await Task.detached(priority: .userInitiated) {
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }
            do {
                let values = try url.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
                if values.isDirectory == true {
                    return .failure(TransportError.requestFailed(L10n.t("error.file.folderUnsupported")))
                }
                let maxMB = max(1, maxBytes / (1024 * 1024))
                if let size = values.fileSize, size > maxBytes {
                    return .failure(TransportError.requestFailed(L10n.t("error.file.tooLarge", maxMB)))
                }
                let data = try Data(contentsOf: url)
                if data.count > maxBytes {
                    return .failure(TransportError.requestFailed(L10n.t("error.file.tooLarge", maxMB)))
                }
                if data.isEmpty {
                    return .failure(TransportError.requestFailed(L10n.t("error.file.empty")))
                }
                return .success(data)
            } catch {
                return .failure(error)
            }
        }.value
    }
}
