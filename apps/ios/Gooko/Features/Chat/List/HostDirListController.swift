import UIKit

/// Lists a linked host directory over `GET /v1/fs?kind=dir&path=`: subdirectories push a new level, files open via QuickLook.
@MainActor
final class HostDirListController: UITableViewController {
    private let dirPath: String
    private let appState: AppState
    private var listing: PinnedHTTPSClient.HostDirListing?
    private var errorMessage: String?
    private var loading = true
    private var loadTask: Task<Void, Never>?

    init(path: String, appState: AppState) {
        self.dirPath = path
        self.appState = appState
        super.init(style: .insetGrouped)
        let trimmed = path.hasSuffix("/") ? String(path.dropLast()) : path
        let name = (trimmed as NSString).lastPathComponent
        self.title = name.isEmpty ? path : name
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    deinit {
        loadTask?.cancel()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            barButtonSystemItem: .done, target: self, action: #selector(closeSheet))
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "entry")
        load()
    }

    @objc private func closeSheet() {
        dismiss(animated: true)
    }

    private func load() {
        loadTask?.cancel()
        loading = true
        errorMessage = nil
        updateBackgroundView()
        loadTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let result = try await appState.hostDirectory(path: dirPath)
                guard !Task.isCancelled else { return }
                self.listing = result
                self.loading = false
                self.updateBackgroundView()
                self.tableView.reloadData()
            } catch {
                guard !Task.isCancelled else { return }
                self.errorMessage = error.localizedDescription
                self.loading = false
                self.updateBackgroundView()
                self.tableView.reloadData()
            }
        }
    }

    private func updateBackgroundView() {
        if loading {
            let spinner = UIActivityIndicatorView(style: .medium)
            spinner.startAnimating()
            tableView.backgroundView = spinner
            return
        }
        if let errorMessage {
            tableView.backgroundView = centeredMessage(errorMessage, color: .systemRed, retry: true)
            return
        }
        if listing?.entries.isEmpty == true {
            tableView.backgroundView = centeredMessage(L10n.t("chat.dir.empty"), color: .secondaryLabel, retry: false)
            return
        }
        tableView.backgroundView = nil
    }

    private func centeredMessage(_ text: String, color: UIColor, retry: Bool) -> UIView {
        let container = UIView()
        let stack = UIStackView()
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        let label = UILabel()
        label.text = text
        label.textColor = color
        label.font = .preferredFont(forTextStyle: .footnote)
        label.textAlignment = .center
        label.numberOfLines = 0
        stack.addArrangedSubview(label)
        if retry {
            var config = UIButton.Configuration.tinted()
            config.title = L10n.t("common.retry")
            config.buttonSize = .small
            let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in self?.load() })
            stack.addArrangedSubview(button)
        }
        container.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: container.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -24),
        ])
        return container
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        listing?.entries.count ?? 0
    }

    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        listing?.truncated == true ? L10n.t("chat.dir.truncated") : listing?.path
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "entry", for: indexPath)
        guard let entry = listing?.entries[indexPath.row] else { return cell }
        var config = cell.defaultContentConfiguration()
        config.text = entry.name
        config.textProperties.lineBreakMode = .byTruncatingMiddle
        if entry.isDirectory {
            config.image = UIImage(systemName: "folder")
            config.secondaryText = nil
            cell.accessoryType = .disclosureIndicator
        } else {
            config.image = ChatFileMarks.image(.forFile(entry.name), side: 24, traits: traitCollection)
            config.secondaryText = ByteCountFormatter.string(fromByteCount: Int64(entry.size), countStyle: .file)
            config.secondaryTextProperties.color = .secondaryLabel
            cell.accessoryType = .none
        }
        cell.contentConfiguration = config
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        if let file = file(at: indexPath) { open(file) }
    }

    override func tableView(
        _ tableView: UITableView, contextMenuConfigurationForRowAt indexPath: IndexPath, point: CGPoint
    ) -> UIContextMenuConfiguration? {
        guard let file = file(at: indexPath) else { return nil }
        let actions = HostFileActions(
            appState: appState, presenter: { [weak self] in self },
            done: { _ in UINotificationFeedbackGenerator().notificationOccurred(.success) })
        return UIContextMenuConfiguration(actionProvider: { [weak self] _ in
            actions.menu(for: file) { self?.open(file) }
        })
    }

    private func file(at indexPath: IndexPath) -> HostFile? {
        guard let listing, indexPath.row < listing.entries.count else { return nil }
        let entry = listing.entries[indexPath.row]
        return HostFile(path: (listing.path as NSString).appendingPathComponent(entry.name), isDir: entry.isDirectory)
    }

    private func open(_ file: HostFile) {
        if file.isDir, let path = file.sourcePath {
            navigationController?.pushViewController(
                HostDirListController(path: path, appState: appState), animated: true)
        } else {
            HostFileOpener.shared.open(file, appState: appState) { [weak self] in self }
        }
    }
}
