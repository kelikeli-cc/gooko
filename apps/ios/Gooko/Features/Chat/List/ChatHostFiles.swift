import QuickLook
import UIKit
import UniformTypeIdentifiers

extension ChatHistoryController {
    /// Looks up a projected `FileObject` inside the given row by `fileId`.
    func fileObject(id: String, inRowId rowId: String?) -> FileObject? {
        guard let row = rows.first(where: { $0.id == rowId }) else { return nil }
        switch row.kind {
        case .user(_, let files, _, _):
            return files.first { $0.id == id }
        case .assistant(_, _, _, let files, _, _, _, _):
            return files[id]
        case .runResultCards(let cards, _, _):
            for card in cards {
                if let hit = card.files[id] { return hit }
            }
            return nil
        default:
            return nil
        }
    }

    /// Opens a file or directory: directories open `HostDirListController`, files try live `/v1/fs` first when
    /// `sourcePath` is known and fall back to the immutable `/v1/files/<id>` CAS copy in QuickLook.
    func openFile(fileId: String?, sourcePath: String?, displayName: String, isDir: Bool) {
        if isDir, let path = sourcePath, !path.isEmpty {
            let nav = UINavigationController(
                rootViewController: HostDirListController(path: path, appState: appState))
            topMostPresenter().present(nav, animated: true)
            return
        }
        let name =
            displayName.isEmpty
            ? (sourcePath.map { ($0 as NSString).lastPathComponent } ?? fileId ?? "file")
            : displayName
        HostFileOpener.shared.open(
            HostFile(fileId: fileId, sourcePath: sourcePath, name: name), appState: appState
        ) { [weak self] in
            self?.topMostPresenter()
        }
    }

    /// Resolves and opens a tapped `gooko://` link inside `rowId`.
    func openGookoURI(_ uri: GookoURI, rowId: String?) {
        switch uri {
        case .file(let id, _, _):
            let file = fileObject(id: id, inRowId: rowId)
            openFile(
                fileId: id,
                sourcePath: file?.sourcePath,
                displayName: file?.name ?? id,
                isDir: false
            )
        case .fs(let path, let kind, _, _):
            openFile(
                fileId: nil,
                sourcePath: path,
                displayName: (path as NSString).lastPathComponent,
                isDir: kind == "dir"
            )
        case .pending, .unknown:
            break
        }
    }

    /// The long-press menu of a link: open and copy a web page, or what can be done with a `gooko://` file or folder.
    func linkMenu(_ link: URL, rowId: String) -> UIMenu {
        if let uri = GookoURI.parse(link.absoluteString) {
            switch uri {
            case .file(let id, _, _):
                let file = fileObject(id: id, inRowId: rowId)
                return fileMenu(HostFile(fileId: id, sourcePath: file?.sourcePath, name: file?.name ?? id))
            case .fs(let path, let kind, _, _):
                return fileMenu(
                    HostFile(sourcePath: path, name: (path as NSString).lastPathComponent, isDir: kind == "dir"))
            case .pending(_, let name): return copyMenu(name.isEmpty ? "file" : name)
            case .unknown(let raw): return copyMenu(raw)
            }
        }
        return UIMenu(
            title: link.host ?? link.absoluteString,
            options: .displayInline,
            children: [
                UIAction(
                    title: L10n.t("search.openInBrowser"),
                    image: UIImage(systemName: "safari")
                ) { [weak self] _ in self?.openLink(link, rowId: rowId) },
                UIAction(
                    title: L10n.t("search.copyLink"),
                    image: UIImage(systemName: "link")
                ) { [weak self] _ in
                    UIPasteboard.general.string = link.absoluteString
                    self?.notifyCopied()
                },
            ])
    }

    /// For a link that leads nowhere (yet): its text can still be copied.
    private func copyMenu(_ text: String) -> UIMenu {
        let copy = UIAction(title: L10n.t("common.copy"), image: UIImage(systemName: "doc.on.doc")) { [weak self] _ in
            UIPasteboard.general.string = text
            self?.notifyCopied()
        }
        return UIMenu(title: text, options: .displayInline, children: [copy])
    }
}

/// Downloads one file at a time and presents it; a sheet with its progress shows only when that takes a moment.
@MainActor
final class HostFileOpener {
    static let shared = HostFileOpener()
    private var task: Task<Void, Never>?
    private var reveal: Task<Void, Never>?

    /// Shows a file in Quick Look.
    func open(_ file: HostFile, appState: AppState, presenter: @escaping () -> UIViewController?) {
        fetch(file, appState: appState, presenter: presenter) { url, copy in
            presenter()?.present(HostFilePreviewController(file: url, copy: copy), animated: true)
        }
    }

    /// Downloads a file and hands over where it is, once nothing of the download is on screen; `copy` says it is the kept
    /// one because the live file could not be had.
    func fetch(
        _ file: HostFile,
        appState: AppState,
        presenter: @escaping () -> UIViewController?,
        then: @escaping (_ url: URL, _ copy: Bool) -> Void
    ) {
        task?.cancel()
        reveal?.cancel()
        let sheet = HostFileLoadingController(name: file.name)
        // Cancelled with the download (here, Cancel, or the next file), so a late sheet never shows for a file gone.
        let reveal = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(350))
            if !Task.isCancelled { presenter()?.present(sheet, animated: true) }
        }
        let task = Task { @MainActor in
            do {
                let fetched = try await appState.openFile(
                    fileId: file.fileId, sourcePath: file.sourcePath, displayName: file.name
                ) { sheet.progress = $0 }
                reveal.cancel()
                guard !Task.isCancelled else { return sheet.finish(then: nil) }
                sheet.finish { then(fetched.file, fetched.copy) }
            } catch {
                reveal.cancel()
                guard !Task.isCancelled else { return sheet.finish(then: nil) }
                if sheet.presentingViewController == nil { presenter()?.present(sheet, animated: true) }
                sheet.fail(error.localizedDescription)
            }
        }
        sheet.onCancel = {
            reveal.cancel()
            task.cancel()
        }
        self.task = task
        self.reveal = reveal
    }
}

/// QuickLook for one local file; its own data source, so nothing else has to keep one alive. A kept copy says so in
/// its title.
final class HostFilePreviewController: QLPreviewController, QLPreviewControllerDataSource {
    private let item: HostFileItem

    init(file: URL, copy: Bool) {
        item = HostFileItem(
            previewItemURL: Self.readable(file),
            previewItemTitle: copy
                ? L10n.t("chat.file.keptCopyTitle", file.lastPathComponent) : file.lastPathComponent)
        super.init(nibName: nil, bundle: nil)
        dataSource = self
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    /// Quick Look goes by the extension and does not know most code ones: `main.go` shows as an icon, and it takes
    /// `main.ts` for a video stream. Such a file is shown through a link to it that ends in `.txt`.
    nonisolated static func readable(_ file: URL) -> URL {
        guard let kind = FilePreviewRules.kind(forName: file.lastPathComponent),
            ["text", "markdown", "table"].contains(kind),
            UTType(filenameExtension: file.pathExtension)?.conforms(to: .text) != true
        else { return file }
        let text = file.appendingPathExtension("txt")
        try? FileManager.default.removeItem(at: text)
        do {
            try FileManager.default.linkItem(at: file, to: text)
            return text
        } catch {
            return file
        }
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem {
        item
    }
}

private final class HostFileItem: NSObject, QLPreviewItem {
    let previewItemURL: URL?
    let previewItemTitle: String?

    init(previewItemURL: URL, previewItemTitle: String?) {
        self.previewItemURL = previewItemURL
        self.previewItemTitle = previewItemTitle
    }
}

/// A small sheet while a file downloads: its name, progress, and Cancel; on failure, why, and Close.
final class HostFileLoadingController: UIViewController {
    var onCancel: (() -> Void)?
    var progress: Double = 0 {
        didSet { bar.setProgress(Float(progress), animated: true) }
    }

    private let name: String
    private let bar = UIProgressView(progressViewStyle: .default)
    private let status = UILabel()
    private let button = UIButton(configuration: .gray())
    private var appeared = false
    private var pending: (() -> Void)?
    private var finished = false

    init(name: String) {
        self.name = name
        super.init(nibName: nil, bundle: nil)
        isModalInPresentation = true
        if let sheet = sheetPresentationController {
            sheet.detents = [.custom { _ in 150 }]
            sheet.prefersGrabberVisible = false
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let icon = UIImageView(
            image: ChatFileMarks.image(.forFile(name), side: 20, traits: traitCollection))
        icon.setContentHuggingPriority(.required, for: .horizontal)
        let title = UILabel()
        title.text = name
        title.font = .preferredFont(forTextStyle: .headline)
        title.lineBreakMode = .byTruncatingMiddle
        let header = UIStackView(arrangedSubviews: [icon, title])
        header.spacing = 8
        header.alignment = .center
        status.font = .preferredFont(forTextStyle: .footnote)
        status.textColor = .secondaryLabel
        status.numberOfLines = 2
        status.text = L10n.t("chat.file.downloading")
        button.configuration?.title = L10n.t("common.cancel")
        button.addAction(UIAction { [weak self] _ in self?.close() }, for: .primaryActionTriggered)
        let stack = UIStackView(arrangedSubviews: [header, bar, status, button])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor),
            stack.topAnchor.constraint(equalTo: view.topAnchor, constant: 20),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        appeared = true
        if let pending {
            self.pending = nil
            pending()
        }
    }

    /// Goes away (once it is fully on screen, if it is being shown), then runs `then`.
    func finish(then: (() -> Void)?) {
        finished = true
        guard presentingViewController != nil, !isBeingDismissed else { return then?() ?? () }
        guard appeared else {
            pending = { [weak self] in self?.dismiss(animated: true, completion: then) }
            return
        }
        dismiss(animated: true, completion: then)
    }

    func fail(_ message: String) {
        finished = true
        isModalInPresentation = false
        loadViewIfNeeded()
        bar.isHidden = true
        status.text = message
        status.textColor = .systemRed
        button.configuration?.title = L10n.t("common.close")
    }

    private func close() {
        if !finished { onCancel?() }
        finish(then: nil)
    }
}
