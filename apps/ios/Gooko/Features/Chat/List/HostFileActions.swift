import Photos
import UIKit
import UniformTypeIdentifiers

/// A file or folder on the host as a menu, a chip or the image viewer acts on it: its kept copy, its live path, or both.
struct HostFile: Sendable, Hashable {
    var fileId: String?
    var sourcePath: String?
    let name: String
    var isDir = false
}

extension HostFile {
    init(_ file: FileObject) {
        let path = file.sourcePath.flatMap { $0.isEmpty ? nil : $0 }
        let name = file.name.isEmpty ? (path.map { ($0 as NSString).lastPathComponent } ?? file.id) : file.name
        self.init(fileId: file.id, sourcePath: path, name: name)
    }

    init(path: String, isDir: Bool = false) {
        self.init(sourcePath: path, name: (path as NSString).lastPathComponent, isDir: isDir)
    }

    /// The very bytes a picture was shown from; nil while the host still writes it.
    init?(image source: ChatImageSource) {
        switch source {
        case .file(let file): self.init(fileId: file.id, name: Self.named(file.name, mediaType: file.mediaType))
        case .fs(let path): self.init(path: path)
        case .pending: return nil
        }
    }

    init(video: ChatVideoInfo) {
        self.init(fileId: video.fileId, name: Self.named(video.name, mediaType: video.mediaType))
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

    /// The menu of a file: opening it first (without `open` it is on screen already), then what its kind allows.
    func menu(for file: HostFile, open: (() -> Void)? = nil) -> UIMenu {
        let kind = FilePreviewRules.kind(forName: file.name)
        var items: [UIMenuElement] = []
        func add(_ title: String, _ symbol: String, _ action: @escaping () -> Void) {
            items.append(UIAction(title: title, image: UIImage(systemName: symbol)) { _ in action() })
        }
        if let open { add(L10n.t("chat.file.open"), file.isDir ? "folder" : "eye", open) }
        if !file.isDir {
            if kind == "image" { add(L10n.t("media.copyImage"), "doc.on.doc") { copyImage(file) } }
            if kind == "image" || kind == "video" {
                add(L10n.t("media.saveToPhotos"), "photo.badge.plus") {
                    saveToPhotos(file, as: kind == "image" ? .photo : .video)
                }
            }
            add(L10n.t("chat.file.saveToFiles"), "folder.badge.plus") { saveToFiles(file) }
            add(L10n.t("common.share"), "square.and.arrow.up") { share(file) }
        }
        if let path = file.sourcePath {
            add(L10n.t("chat.file.copyPath"), "link") {
                UIPasteboard.general.string = path
                done(L10n.t("common.copied"))
            }
        }
        return UIMenu(title: open == nil ? "" : file.name, options: .displayInline, children: items)
    }

    func copyImage(_ file: HostFile) {
        fetch(file) { url in
            Task {
                switch await Self.copied(url) {
                case .file(let data, let type): UIPasteboard.general.setData(data, forPasteboardType: type)
                case .picture(let image): UIPasteboard.general.image = image
                case nil: return fail(L10n.t("media.loadFailed"))
                }
                done(L10n.t("common.copied"))
            }
        }
    }

    private enum Copied: Sendable {
        case file(Data, type: String)
        case picture(UIImage)
    }

    /// The pasteboard holds the file in memory, and so does the app it is pasted into.
    private nonisolated static let maxCopiedBytes = 50 * 1024 * 1024
    private nonisolated static let maxCopiedSide: CGFloat = 8192

    /// The file itself where every app can read it, so an animation still moves; other formats and larger files as a
    /// picture. Read away from the main actor.
    private nonisolated static func copied(_ url: URL) async -> Copied? {
        await Task.detached(priority: .userInitiated) { () -> Copied? in
            if let type = UTType(filenameExtension: url.pathExtension), [.png, .jpeg, .gif].contains(type),
                let data = try? Data(contentsOf: url, options: .mappedIfSafe), data.count <= maxCopiedBytes
            {
                return .file(data, type: type.identifier)
            }
            return FileCache.decode(at: url, maxPixelSize: maxCopiedSide, topOnly: false).map { .picture($0.image) }
        }.value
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

    /// The menu of a picture or a video in a message, which a tap opens.
    func mediaMenu(_ node: ChatImageNode) -> UIMenu? {
        let file = node.video.map(HostFile.init(video:)) ?? HostFile(image: node.source)
        return file.map { fileActions.menu(for: $0) }
    }

    /// The menu of a file or folder, on a link to it and on its chip.
    func fileMenu(_ file: HostFile) -> UIMenu {
        fileActions.menu(for: file) { [weak self] in self?.openFile(file) }
    }
}

extension ChatRowLayout {
    /// The file whose chip is at `point`.
    func file(at point: CGPoint) -> HostFile? {
        for case .tap(let frame, .openFile(let file)) in nodes where frame.contains(point) { return file }
        return nil
    }
}
