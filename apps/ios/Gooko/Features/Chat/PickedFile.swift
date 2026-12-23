import Foundation

/// A file picked in Files, copied out of its security scope off the main actor with its size checked. The upload reads
/// the copy from disk, so a large file never sits in memory whole.
enum PickedFile {
    struct Copy: Sendable {
        /// Ours to remove once uploaded.
        let file: URL
        let size: Int
    }

    static func tooLarge(_ maxBytes: Int) -> TransportError {
        TransportError.requestFailed(L10n.t("error.file.tooLarge", max(1, maxBytes / (1024 * 1024))))
    }

    static func copy(_ url: URL, maxBytes: Int) async -> Result<Copy, Error> {
        await Task.detached(priority: .userInitiated) {
            let accessed = url.startAccessingSecurityScopedResource()
            defer { if accessed { url.stopAccessingSecurityScopedResource() } }
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("gooko-\(UUID().uuidString)")
            do {
                let values = try url.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
                if values.isDirectory == true {
                    throw TransportError.requestFailed(L10n.t("error.file.folderUnsupported"))
                }
                if let size = values.fileSize, size > maxBytes { throw Self.tooLarge(maxBytes) }
                try FileManager.default.copyItem(at: url, to: file)
                // The copy's own size: a file still coming down from iCloud can say another one before.
                let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                if size > maxBytes { throw Self.tooLarge(maxBytes) }
                if size == 0 { throw TransportError.requestFailed(L10n.t("error.file.empty")) }
                return .success(Copy(file: file, size: size))
            } catch {
                try? FileManager.default.removeItem(at: file)
                return .failure(error)
            }
        }.value
    }
}
