import Photos
import UIKit

/// Choosing messages to share as one image, from "Share" in a message's menu until the image is saved or sent, or the
/// person cancels. The list draws the marks and changes the choice (`ChatHistoryController+Share`); the page shows the
/// count, the buttons and what went wrong (`ChatShareBar`).
@MainActor
@Observable
final class ChatShareSession {
    enum Action { case save, share }

    enum Problem: Equatable {
        case tooLong(messages: Int)
        case photosOff
        case missingPictures(Int, Action)
        case failed(String)
    }

    /// The message "Share" was chosen on.
    let pressed: String
    private(set) var chosen: Set<String>
    /// What the image is being made for.
    private(set) var running: Action?
    var problem: Problem?

    /// The chosen messages in the order of the conversation: asked when an image is made.
    @ObservationIgnored var messages: () -> [ChatShareContent] = { [] }
    /// The image was saved (with the words that say so) or sent: nothing is left to choose.
    @ObservationIgnored var onFinished: (String?) -> Void = { _ in }
    private let appState: AppState
    private let tone: ChatBubbleTone
    @ObservationIgnored private var task: Task<Void, Never>?

    init(appState: AppState, tone: ChatBubbleTone, pressed: String, chosen: Set<String>) {
        self.appState = appState
        self.tone = tone
        self.pressed = pressed
        self.chosen = chosen
    }

    func toggle(_ id: String) {
        guard running == nil else { return }
        if chosen.remove(id) == nil { chosen.insert(id) }
    }

    /// Messages that left the list, or can no longer be chosen, are not counted.
    func keep(_ ids: Set<String>) {
        if !chosen.isSubset(of: ids) { chosen.formIntersection(ids) }
    }

    /// - Parameter withoutMissing: pictures that do not load are drawn as empty boxes.
    func run(_ action: Action, withoutMissing: Bool = false) {
        guard running == nil, !chosen.isEmpty else { return }
        running = action
        let messages = messages()
        task = Task { [weak self] in
            await self?.make(messages, for: action, withoutMissing: withoutMissing)
            self?.running = nil
        }
    }

    func cancel() {
        task?.cancel()
    }

    private func make(_ messages: [ChatShareContent], for action: Action, withoutMissing: Bool) async {
        if action == .save, await PHPhotoLibrary.requestAuthorization(for: .addOnly) != .authorized {
            problem = .photosOff
            return
        }
        do {
            let (pictures, missing) = try await loadPictures(of: messages)
            try Task.checkCancellation()
            if missing > 0, !withoutMissing {
                problem = .missingPictures(missing, action)
                return
            }
            let file = try await Self.draw(messages, tone: tone, pictures: pictures)
            guard !Task.isCancelled else { return Self.discard(file) }
            switch action {
            case .save:
                defer { Self.discard(file) }
                try await HostFileActions.addToPhotos(file, as: .photo)
                onFinished(L10n.t("media.savedToPhotos"))
            case .share:
                present(file)
            }
        } catch ChatShareImage.Failure.tooLong {
            problem = .tooLong(messages: messages.count)
        } catch is CancellationError {
        } catch {
            problem = .failed(L10n.t("chat.share.failed"))
        }
    }

    /// Waits for every picture, from the cache or the host. A choice already too long without them asks for none.
    private func loadPictures(of messages: [ChatShareContent]) async throws -> ([String: DecodedImage], missing: Int) {
        let nodes = try await Self.pictures(in: messages, tone: tone)
        let appState = appState
        return await withTaskGroup(of: (String, DecodedImage?).self) { group in
            for node in nodes {
                group.addTask {
                    (node.source.cacheKey, await ChatImageNodeView.fetch(node, appState: appState, topOnly: false))
                }
            }
            var loaded: [String: DecodedImage] = [:]
            var missing = 0
            for await (key, image) in group {
                if let image { loaded[key] = image } else { missing += 1 }
            }
            return (loaded, missing)
        }
    }

    // Not on the main actor, both: a long reply takes a while to lay out and to draw.
    nonisolated private static func pictures(
        in messages: [ChatShareContent], tone: ChatBubbleTone
    ) async throws -> [ChatImageNode] {
        let layout = ChatShareLayout.make(messages, tone: tone)
        guard ChatShareImage.fits(layout) else { throw ChatShareImage.Failure.tooLong }
        return layout.images
    }

    nonisolated private static func draw(
        _ messages: [ChatShareContent], tone: ChatBubbleTone, pictures: [String: DecodedImage]
    ) async throws -> URL {
        let layout = ChatShareLayout.make(messages, tone: tone, sizes: pictures.mapValues(\.fullSize))
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(
            "share-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent("Gooko.png")
        do {
            try ChatShareImage.write(layout, pictures: pictures.mapValues(\.image), to: file)
        } catch {
            discard(file)
            throw error
        }
        return file
    }

    nonisolated private static func discard(_ file: URL) {
        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    }

    private func present(_ file: URL) {
        guard let presenter = UIWindow.current?.topPresenter else { return Self.discard(file) }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        // Closed without sending it: the choice is still there.
        sheet.completionWithItemsHandler = { [weak self] activity, completed, _, _ in
            // An app that was only opened from the sheet says so before the sheet closes.
            guard completed || activity == nil else { return }
            Self.discard(file)
            if completed { self?.onFinished(nil) }
        }
        presenter.present(sheet, animated: true)
    }
}
