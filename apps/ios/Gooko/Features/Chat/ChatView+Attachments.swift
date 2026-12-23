import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// What the person adds to the composer: each is in the tray at once (a placeholder while a picture is read), then
/// uploaded; one that cannot be read stays as a failed chip, and what goes past the limit is said, not dropped quietly.
extension ChatView {
    func handlePickedPhotos(_ selection: PhotoSelection) {
        let store = appState.draftStore
        for id in selection.removedIds { store.removeAttachment(id: id, for: conversationId) }
        let current = store.attachments(for: conversationId)
        var items: [StagedAttachment] = []
        var additions: [(id: UUID, source: PhotoSelection.Source)] = []
        var room = roomFor(selection.entries.count { $0.stagedId == nil })
        for entry in selection.entries {
            if let id = entry.stagedId {
                if let item = current.first(where: { $0.id == id }) { items.append(item) }
                continue
            }
            let isVideo = entry.isVideo
            guard room > 0 else { continue }
            room -= 1
            let placeholder = StagedAttachment(
                name: L10n.t(isVideo ? "attach.video" : "attach.photo"),
                isVideo: isVideo, isPicture: true, assetId: entry.assetId)
            items.append(placeholder)
            additions.append((placeholder.id, entry.source))
        }
        // Keep attachments received from another device while the sheet was open.
        let retained = Set(items.map(\.id))
        items += current.filter { !retained.contains($0.id) }
        if items != current { store.setAttachments(items, for: conversationId) }
        refreshStaged()
        guard !additions.isEmpty else { return }
        Task {
            for (index, item) in additions.enumerated() where isStaged(item.id) {
                await load(item.source, into: item.id, index: index)
            }
        }
    }

    private func load(_ source: PhotoSelection.Source, into id: UUID, index: Int) async {
        let maxBytes = appState.uploadLimits.maxFileBytes
        let data: Data?
        switch source {
        case .staged: return
        case .recent(let asset):
            if asset.mediaType == .video {
                return finishVideo(id, await VideoAttachment.prepare(asset, maxBytes: maxBytes))
            }
            data = await RecentPhotos.imageData(asset)
        case .picker(let item):
            if VideoAttachment.isVideo(item) {
                return finishVideo(id, await VideoAttachment.prepare(item, maxBytes: maxBytes))
            }
            data = try? await item.loadTransferable(type: Data.self)
        }
        guard let data else { return fail(id, L10n.t("error.photo.unreadable")) }
        await finishImage(id, rawData: data, index: index)
    }

    func handlePastedImages(_ images: [Data]) async {
        let accepted = images.filter { !$0.isEmpty }.prefix(roomFor(images.count))
        let ids = accepted.map { _ in stagePlaceholder(StagedAttachment(name: L10n.t("attach.photo"), isPicture: true))
        }
        for (idx, (rawData, id)) in zip(accepted, ids).enumerated() {
            await finishImage(id, rawData: rawData, index: idx)
        }
    }

    func handleCapturedPhoto(_ image: UIImage) async {
        guard roomFor(1) > 0 else { return }
        let id = stagePlaceholder(StagedAttachment(name: L10n.t("attach.photo"), isPicture: true))
        guard let prepared = await FileCache.preparePhotoForUpload(image: image, index: 0) else {
            return fail(id, L10n.t("error.photo.unreadable"))
        }
        upload(id, prepared)
    }

    func handlePickedFiles(_ urls: [URL]) async {
        // Reserve the whole batch before the first file read yields to another picker or paste.
        let files = urls.prefix(roomFor(urls.count)).enumerated().map { idx, url in
            let fileName = url.lastPathComponent.isEmpty ? "file-\(idx + 1)" : url.lastPathComponent
            let ext = url.pathExtension
            let utType = ext.isEmpty ? nil : UTType(filenameExtension: ext)
            let mimeType = utType?.preferredMIMEType ?? "application/octet-stream"
            let isPicture = mimeType.hasPrefix("image/") && mimeType != "image/svg+xml"
            let item = StagedAttachment(name: fileName, isVideo: VideoAttachment.isVideo(url), isPicture: isPicture)
            _ = stagePlaceholder(item)
            return (url, item, mimeType)
        }
        let maxBytes = appState.uploadLimits.maxFileBytes
        for (idx, file) in files.enumerated() {
            let (url, item, mimeType) = file
            let id = item.id
            guard isStaged(id) else { continue }
            if item.isVideo {
                finishVideo(id, await VideoAttachment.prepare(url, maxBytes: maxBytes))
                continue
            }
            switch await PickedFile.copy(url, maxBytes: maxBytes) {
            case .failure(let error):
                fail(id, error.localizedDescription)
            case .success(let copy):
                // Mapped, not read in: a picture can be as large as any file.
                if item.isPicture, let rawData = try? Data(contentsOf: copy.file, options: .mappedIfSafe),
                    let prepared = await FileCache.preparePhotoForUpload(rawData: rawData, index: idx)
                {
                    try? FileManager.default.removeItem(at: copy.file)
                    upload(id, prepared)
                    continue
                }
                guard isStaged(id) else {
                    try? FileManager.default.removeItem(at: copy.file)
                    continue
                }
                // A picture it cannot read (a PSD, an icon) goes as the file it is, shown as one.
                appState.draftStore.updateAttachment(id: id, for: conversationId) {
                    if $0.isPicture { $0 = StagedAttachment(id: id, name: item.name) }
                    $0.byteSize = copy.size
                }
                refreshStaged()
                startUploadTask(
                    id: id, byteSize: copy.size, data: nil, file: copy.file, name: item.name, mimeType: mimeType)
            }
        }
    }

    /// How many more fit; when fewer than `wanted`, the person is told the rest were left out.
    private func roomFor(_ wanted: Int) -> Int {
        let limit = appState.uploadLimits.maxFiles
        let room = max(0, limit - appState.draftStore.attachments(for: conversationId).count)
        if wanted > room {
            attachNotice = L10n.t("composer.attachLimit", limit)
            errorHapticTick += 1
        }
        return min(wanted, room)
    }

    private func stagePlaceholder(_ staged: StagedAttachment) -> UUID {
        appState.draftStore.appendAttachment(staged, for: conversationId)
        refreshStaged()
        return staged.id
    }

    private func refreshStaged() {
        stagedAttachments = appState.draftStore.attachments(for: conversationId)
    }

    /// Still in the tray: one taken out while it was read is not uploaded.
    private func isStaged(_ id: UUID) -> Bool {
        appState.draftStore.attachments(for: conversationId).contains { $0.id == id }
    }

    private func fail(_ id: UUID, _ message: String) {
        guard isStaged(id) else { return }
        appState.draftStore.updateAttachment(id: id, for: conversationId) { $0.error = message }
        refreshStaged()
        errorHapticTick += 1
    }

    private func finishImage(_ id: UUID, rawData: Data, index: Int) async {
        guard let prepared = await FileCache.preparePhotoForUpload(rawData: rawData, index: index) else {
            return fail(id, L10n.t("error.photo.unreadable"))
        }
        upload(id, prepared)
    }

    private func upload(_ id: UUID, _ prepared: PreparedPhotoUpload) {
        guard isStaged(id) else { return }
        appState.draftStore.updateAttachment(id: id, for: conversationId) {
            $0.name = prepared.fileName
            $0.previewImage = prepared.previewImage ?? $0.previewImage
            $0.byteSize = prepared.data.count
        }
        refreshStaged()
        startUploadTask(
            id: id, byteSize: prepared.data.count, data: prepared.data, file: nil, name: prepared.fileName,
            mimeType: prepared.mimeType)
    }

    private func finishVideo(_ id: UUID, _ result: Result<VideoAttachment.Prepared, Error>) {
        switch result {
        case .success(let video):
            guard isStaged(id) else {
                try? FileManager.default.removeItem(at: video.file)
                return
            }
            appState.draftStore.updateAttachment(id: id, for: conversationId) {
                $0.name = video.name
                $0.previewImage = video.poster ?? $0.previewImage
                $0.byteSize = video.size
            }
            refreshStaged()
            startUploadTask(
                id: id, byteSize: video.size, data: nil, file: video.file, name: video.name, mimeType: video.mimeType)
        case .failure(let error):
            fail(id, error.localizedDescription)
        }
    }

    /// Retries a failed upload when the user taps its error chip.
    func retryStagedAttachment(id: UUID) {
        guard let existing = appState.draftStore.attachments(for: conversationId).first(where: { $0.id == id }),
            existing.canRetry, let mimeType = existing.retryMimeType
        else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        appState.draftStore.updateAttachment(id: id, for: conversationId) {
            $0.error = nil
            $0.uploadProgress = 0
            $0.retryData = nil
            $0.retryFile = nil
            $0.retryMimeType = nil
        }
        refreshStaged()
        startUploadTask(
            id: id, byteSize: existing.byteSize ?? existing.retryData?.count ?? 0, data: existing.retryData,
            file: existing.retryFile, name: existing.name, mimeType: mimeType)
    }

    /// Uploads `data`, or `file`: a temporary copy of ours, read chunk by chunk and removed afterwards, or kept to be
    /// sent again when it failed.
    private func startUploadTask(id: UUID, byteSize: Int, data: Data?, file: URL?, name: String, mimeType: String) {
        let store = appState.draftStore
        let convId = conversationId
        let appState = appState
        let task = Task { @MainActor in
            var kept = false
            defer {
                store.finishUploadTask(id: id)
                if let file, !kept { try? FileManager.default.removeItem(at: file) }
            }
            do {
                let onProgress: @MainActor (Double) -> Void = { progress in
                    store.updateAttachment(id: id, for: convId) { $0.uploadProgress = progress }
                }
                let uploaded =
                    if let file {
                        try await appState.uploadFile(
                            conversation: convId, file: file, name: name, mimeType: mimeType,
                            onProgress: onProgress)
                    } else {
                        try await appState.uploadFile(
                            conversation: convId, data: data ?? Data(), name: name, mimeType: mimeType,
                            onProgress: onProgress)
                    }
                guard !Task.isCancelled else { return }
                store.updateAttachment(id: id, for: convId) {
                    $0.uploadedFile = uploaded
                    $0.uploadProgress = 1
                    $0.retryData = nil
                    $0.retryFile = nil
                    $0.retryMimeType = nil
                }
            } catch {
                guard !Task.isCancelled else { return }
                kept = store.attachments(for: convId).contains { $0.id == id }
                store.updateAttachment(id: id, for: convId) {
                    $0.error = error.localizedDescription
                    $0.retryData = data
                    $0.retryFile = file
                    $0.retryMimeType = mimeType
                }
            }
        }
        store.registerUploadTask(id: id, task: task)
    }
}
