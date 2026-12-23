import UIKit

/// Attachments a draft brought from another device are on the host already: their pictures load for the tray here
/// (as the queue editor does for a queued message's).
@MainActor
enum ComposerHostPreviews {
    static func load(_ items: [StagedAttachment], appState: AppState, key: String) async {
        for item in items where item.previewImage == nil {
            guard let file = item.uploadedFile, file.isRenderableInlineImage || file.isVideo else { continue }
            guard
                let image = try? await appState.fileCache.image(
                    for: "file:\(file.id)#thumb", maxPixelSize: 256, topOnly: true,
                    fetcher: { _ in
                        try await appState.readFileData(fileId: file.id, thumb: true)
                    })
            else { continue }
            guard !Task.isCancelled else { return }
            appState.draftStore.updateAttachment(id: item.id, for: key) { current in
                current.previewImage = image
            }
        }
    }
}
