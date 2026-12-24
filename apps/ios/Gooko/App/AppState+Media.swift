import Foundation

extension AppState {
    /// What the server takes as attachments.
    var uploadLimits: UploadLimits { hostInfo?.uploads ?? .unlimited }

    /// Downloads raw bytes of a content-addressed file (`GET /v1/files/<id>[?variant=thumb]`) over pinned TLS.
    public func readFileData(fileId: String, thumb: Bool = false) async throws -> Data {
        guard let target = await connection.currentHTTPSTarget() else { throw TransportError.disconnected }
        return try await PinnedHTTPSClient.downloadFileBytes(target: target, id: fileId, thumb: thumb)
    }

    /// Downloads raw bytes of a live host file (`GET /v1/fs?kind=file&path=<abs>`) over pinned TLS.
    public func readFsData(path: String) async throws -> Data {
        guard let target = await connection.currentHTTPSTarget() else { throw TransportError.disconnected }
        return try await PinnedHTTPSClient.downloadFsBytes(target: target, path: path)
    }

    private func wrapProgress(_ onProgress: (@MainActor (Double) -> Void)?) -> (@Sendable (Double) -> Void)? {
        guard let onProgress else { return nil }
        return { progress in
            Task { @MainActor in
                onProgress(progress)
            }
        }
    }

    /// Uploads binary data directly via pinned-TLS `POST /v1/files` (zero Base64 bloat).
    public func uploadFile(
        conversation id: String,
        data: Data,
        name: String,
        mimeType: String,
        purpose: String? = nil,
        onProgress: (@MainActor (Double) -> Void)? = nil
    ) async throws -> FileObject {
        guard let target = await connection.currentHTTPSTarget() else { throw TransportError.disconnected }
        return try await PinnedHTTPSClient.uploadFile(
            target: target,
            conversation: id,
            data: data,
            name: name,
            mimeType: mimeType,
            purpose: purpose,
            onProgress: wrapProgress(onProgress)
        )
    }

    /// Streams a local file (e.g. video) directly from disk via pinned-TLS `POST /v1/files`.
    public func uploadFile(
        conversation id: String,
        file: URL,
        name: String,
        mimeType: String,
        purpose: String? = nil,
        onProgress: (@MainActor (Double) -> Void)? = nil
    ) async throws -> FileObject {
        guard let target = await connection.currentHTTPSTarget() else { throw TransportError.disconnected }
        return try await PinnedHTTPSClient.uploadFile(
            target: target,
            conversation: id,
            fileURL: file,
            name: name,
            mimeType: mimeType,
            purpose: purpose,
            onProgress: wrapProgress(onProgress)
        )
    }

    /// Downloads (or returns cached) content-addressed video blob and exposes a playable URL with proper extension.
    public func videoFile(
        fileId: String,
        mediaType: String = "video/mp4",
        onProgress: @escaping @MainActor (Double) -> Void
    ) async throws -> URL {
        let ext = Self.videoExtension(for: mediaType)
        if let existing = fileCache.existingBlobURL(for: fileId, ext: ext) {
            return existing
        }
        guard let target = await connection.currentHTTPSTarget() else { throw TransportError.disconnected }
        let dest = fileCache.blobDiskURL(for: fileId, ext: ext)
        let partial = dest.deletingLastPathComponent().appendingPathComponent("\(fileId)-\(UUID().uuidString).part")
        let fm = FileManager.default
        let actualMime: String
        do {
            actualMime = try await PinnedHTTPSClient.downloadFileToDisk(
                target: target, id: fileId, to: partial, onProgress: wrapProgress(onProgress))
        } catch {
            try? fm.removeItem(at: partial)
            throw error
        }
        let finalExt = Self.videoExtension(for: actualMime)
        let finalURL = fileCache.blobDiskURL(for: fileId, ext: finalExt)
        try? fm.removeItem(at: finalURL)
        try fm.moveItem(at: partial, to: finalURL)
        let size = (try? finalURL.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        await fileCache.noteBlobWritten(bytes: size)
        return finalURL
    }

    private static func videoExtension(for mediaType: String) -> String {
        let base = mediaType.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() ?? ""
        switch base {
        case "video/quicktime": return "mov"
        case "video/webm": return "webm"
        case "video/x-m4v": return "m4v"
        default: return "mp4"
        }
    }

    /// Opens a file for QuickLook:
    /// - When `sourcePath` is provided, tries the live host file (`GET /v1/fs?kind=file&path=...`) first so edits
    ///   made after the reply are visible.
    /// - If the live file is missing/unavailable (or `sourcePath` is nil) and `fileId` is present, falls back to the
    ///   immutable CAS copy (`GET /v1/files/<id>`), cached in `FileCache.blobs` and hardlinked into `open/<id>/<name>`.
    /// - `copy` is `true` when falling back from a requested `sourcePath` to the immutable kept copy.
    public func openFile(
        fileId: String?,
        sourcePath: String?,
        displayName: String,
        onProgress: @escaping @MainActor (Double) -> Void
    ) async throws -> (file: URL, copy: Bool) {
        let fm = FileManager.default
        let target = await connection.currentHTTPSTarget()

        if let sourcePath, !sourcePath.isEmpty, let target {
            let liveDest = try fileCache.liveOpenURL(for: sourcePath, displayName: displayName)
            do {
                _ = try await PinnedHTTPSClient.downloadFsToDisk(
                    target: target, path: sourcePath, to: liveDest, onProgress: wrapProgress(onProgress))
                let byteCount = (try? fm.attributesOfItem(atPath: liveDest.path)[.size] as? Int) ?? 0
                await fileCache.noteBlobWritten(bytes: byteCount)
                return (liveDest, false)
            } catch {
                try? fm.removeItem(at: liveDest)
                if Task.isCancelled || error.isCancellation {
                    throw error
                }
                guard let fileId, PinnedHTTPSClient.isValidFileId(fileId) else { throw error }
                // Fall through to immutable CAS copy below.
            }
        }

        guard let fileId, PinnedHTTPSClient.isValidFileId(fileId) else {
            throw target == nil
                ? TransportError.disconnected : TransportError.requestFailed(L10n.t("error.media.invalidImageId"))
        }

        let blobURL: URL
        // A video that was played is kept under its extension.
        let playedExt = (displayName as NSString).pathExtension
        if let cached = fileCache.existingBlobURL(for: fileId)
            ?? fileCache.existingBlobURL(for: fileId, ext: playedExt)
        {
            blobURL = cached
            onProgress(1.0)
        } else {
            guard let target else { throw TransportError.disconnected }
            let dest = fileCache.blobDiskURL(for: fileId)
            let partial = dest.deletingLastPathComponent().appendingPathComponent("\(fileId)-\(UUID().uuidString).part")
            do {
                _ = try await PinnedHTTPSClient.downloadFileToDisk(
                    target: target, id: fileId, to: partial, onProgress: wrapProgress(onProgress))
            } catch {
                try? fm.removeItem(at: partial)
                throw error
            }
            try? fm.removeItem(at: dest)
            try fm.moveItem(at: partial, to: dest)
            let size = (try? dest.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
            await fileCache.noteBlobWritten(bytes: size)
            blobURL = dest
        }

        let qlURL = try fileCache.prepareQuickLookURL(blobURL: blobURL, id: fileId, displayName: displayName)
        return (qlURL, sourcePath != nil && !(sourcePath?.isEmpty ?? true))
    }

    /// Lists a linked host directory over pinned TLS (`GET /v1/fs?kind=dir&path=`).
    public func hostDirectory(path: String) async throws -> PinnedHTTPSClient.HostDirListing {
        guard let target = await connection.currentHTTPSTarget() else { throw TransportError.disconnected }
        return try await PinnedHTTPSClient.listDirectory(target: target, path: path)
    }

    /// What an export of the person's data would be; nil from a server that has none (`HEAD /v1/export`).
    public func exportOffer() async throws -> PinnedHTTPSClient.ExportOffer? {
        guard let target = await connection.currentHTTPSTarget() else { throw TransportError.disconnected }
        return try await PinnedHTTPSClient.exportOffer(target: target)
    }

    /// Where exports wait to be shared. Emptied before each, at launch and with the pairing: what is in it is private, and may be large.
    private nonisolated static let exportsFolder = FileManager.default.temporaryDirectory
        .appendingPathComponent("gooko-export", isDirectory: true)

    /// Downloads everything of the person's as one ZIP and returns where it is; `discardExports` once it was handed over.
    public func downloadExport(
        _ offer: PinnedHTTPSClient.ExportOffer, withFiles: Bool, onProgress: @escaping @MainActor (Double) -> Void
    ) async throws -> URL {
        guard let target = await connection.currentHTTPSTarget() else { throw TransportError.disconnected }
        discardExports()
        try FileManager.default.createDirectory(at: Self.exportsFolder, withIntermediateDirectories: true)
        let file = Self.exportsFolder.appendingPathComponent(SafeFileName.of(offer.name))
        try await PinnedHTTPSClient.downloadExport(
            target: target, withFiles: withFiles, expectedBytes: withFiles ? offer.filesBytes : 0, to: file,
            onProgress: wrapProgress(onProgress))
        return file
    }

    public func discardExports() {
        try? FileManager.default.removeItem(at: Self.exportsFolder)
    }
}
