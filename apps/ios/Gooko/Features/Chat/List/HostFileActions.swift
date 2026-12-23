import Photos
import UIKit
import UniformTypeIdentifiers

/// A file on the host as a menu or the image viewer acts on it: its kept copy, its live path, or both.
struct HostFile: Sendable, Equatable {
    var fileId: String?
    var sourcePath: String?
    let name: String
    var isDir = false

    /// The very bytes a picture was shown from; nil while the host still writes it.
    init?(image source: ChatImageSource) {
        switch source {
        case .file(let file): self.init(fileId: file.id, name: Self.named(file.name, mediaType: file.mediaType))
        case .fs(let path): self.init(sourcePath: path, name: (path as NSString).lastPathComponent)
        case .pending: return nil
        }
    }

    init(video: ChatVideoInfo) {
        self.init(fileId: video.fileId, name: Self.named(video.name, mediaType: video.mediaType))
    }

    init(fileId: String? = nil, sourcePath: String? = nil, name: String, isDir: Bool = false) {
        self.fileId = fileId
        self.sourcePath = sourcePath
        self.name = name
        self.isDir = isDir
    }

    /// A name that is only a caption gets its type's extension: Photos, Files and other apps go by it.
    static func named(_ name: String, mediaType: String) -> String {
        guard FilePreviewRules.kind(forName: name) == nil,
            let mime = mediaType.split(separator: ";").first.map(String.init),
            let ext = UTType(mimeType: mime)?.preferredFilenameExtension
        else { return name }
        return "\(name).\(ext)"
    }
}

/// What can be done with a file of the host besides opening it. Each downloads it first (`HostFileOpener.fetch`), or
/// uses the copy already here.
@MainActor
struct HostFileActions {
    let appState: AppState
    let presenter: () -> UIViewController?
    /// Tells the person it is done, where nothing else shows it.
    var done: (String) -> Void = { _ in }

    func copyImage(_ file: HostFile) {
        fetch(file) { url in
            guard let data = try? Data(contentsOf: url) else { return fail(L10n.t("media.loadFailed")) }
            // The file itself where every app can read it, so an animation still moves; other formats as a picture.
            let type = UTType(filenameExtension: url.pathExtension)
            if let type, [.png, .jpeg, .gif].contains(type) {
                UIPasteboard.general.setData(data, forPasteboardType: type.identifier)
            } else if let image = UIImage(data: data) {
                UIPasteboard.general.image = image
            } else {
                return fail(L10n.t("media.loadFailed"))
            }
            done(L10n.t("common.copied"))
        }
    }

    func share(_ file: HostFile) {
        fetch(file) { url in
            presenter()?.present(
                UIActivityViewController(activityItems: [url], applicationActivities: nil), animated: true)
        }
    }

    func saveToFiles(_ file: HostFile) {
        fetch(file) { url in
            presenter()?.present(UIDocumentPickerViewController(forExporting: [url], asCopy: true), animated: true)
        }
    }

    func saveToPhotos(_ file: HostFile, as type: PHAssetResourceType) {
        fetch(file) { url in
            Task {
                do {
                    try await Self.addToPhotos(url, as: type)
                    done(L10n.t("media.savedToPhotos"))
                } catch {
                    fail(error.localizedDescription)
                }
            }
        }
    }

    // Not on the main actor: Photos runs the change on a queue of its own.
    private nonisolated static func addToPhotos(_ url: URL, as type: PHAssetResourceType) async throws {
        guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else {
            throw TransportError.requestFailed(L10n.t("media.photosDenied"))
        }
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetCreationRequest.forAsset().addResource(with: type, fileURL: url, options: nil)
        }
    }

    private func fetch(_ file: HostFile, then: @escaping (URL) -> Void) {
        HostFileOpener.shared.fetch(file, appState: appState, presenter: presenter) { url, _ in then(url) }
    }

    private func fail(_ message: String) {
        let alert = UIAlertController(title: message, message: nil, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: L10n.t("common.close"), style: .cancel))
        presenter()?.present(alert, animated: true)
    }
}

extension ChatHistoryController {
    var fileActions: HostFileActions {
        HostFileActions(
            appState: appState, presenter: { [weak self] in self?.topMostPresenter() },
            done: { [weak self] message in self?.notifyDone(message) })
    }

    /// The menu of a picture or a video in a message.
    func mediaMenu(_ node: ChatImageNode) -> UIMenu? {
        guard let file = node.video.map(HostFile.init(video:)) ?? HostFile(image: node.source) else { return nil }
        let actions = fileActions
        var items: [UIMenuElement] = []
        if node.video == nil {
            items.append(item(L10n.t("media.copyImage"), "doc.on.doc") { actions.copyImage(file) })
        }
        items.append(
            item(L10n.t("media.saveToPhotos"), "square.and.arrow.down") {
                actions.saveToPhotos(file, as: node.video == nil ? .photo : .video)
            })
        items.append(item(L10n.t("common.share"), "square.and.arrow.up") { actions.share(file) })
        return UIMenu(children: items)
    }

    /// The menu of a file or folder, on a link to it and on its chip.
    func fileMenu(_ file: HostFile) -> UIMenu {
        let actions = fileActions
        var items = [
            item(L10n.t("chat.file.open"), file.isDir ? "folder" : "eye") { [weak self] in
                self?.openFile(
                    fileId: file.fileId, sourcePath: file.sourcePath, displayName: file.name, isDir: file.isDir)
            }
        ]
        if !file.isDir {
            items.append(item(L10n.t("chat.file.saveToFiles"), "square.and.arrow.down") { actions.saveToFiles(file) })
            items.append(item(L10n.t("common.share"), "square.and.arrow.up") { actions.share(file) })
        }
        if let path = file.sourcePath, !path.isEmpty {
            items.append(
                item(L10n.t("chat.file.copyPath"), "link") { [weak self] in
                    UIPasteboard.general.string = path
                    self?.notifyCopied()
                })
        }
        return UIMenu(title: file.name, options: .displayInline, children: items)
    }

    private func item(_ title: String, _ symbol: String, _ action: @escaping () -> Void) -> UIAction {
        UIAction(title: title, image: UIImage(systemName: symbol)) { _ in action() }
    }
}

extension ChatRowLayout {
    /// The file whose chip is at `point`.
    func file(at point: CGPoint) -> HostFile? {
        for case .tap(let frame, .openFile(let fileId, let sourcePath, let name, let isDir)) in nodes
        where frame.contains(point) {
            return HostFile(fileId: fileId, sourcePath: sourcePath, name: name, isDir: isDir)
        }
        return nil
    }
}
