import SwiftUI

/// Settings → Export your data: everything the server keeps for this person as one ZIP, to save or send with the share
/// sheet. The download shows its progress and Cancel in the sheet every file has (`HostFileOpener`).
struct DataExportView: View {
    let appState: AppState

    private enum Offer {
        case loading
        case ready(PinnedHTTPSClient.ExportOffer)
        case unsupported
        case failed(String)
    }

    @State private var offer = Offer.loading
    @State private var withFiles = true

    var body: some View {
        List {
            Section {
                switch offer {
                case .loading:
                    ProgressView().frame(maxWidth: .infinity)
                case .ready(let export):
                    if export.filesBytes > 0 { filesToggle(export.filesBytes) }
                    Button(L10n.t("export.action")) { start(export) }
                        .font(GookoFont.body)
                case .unsupported:
                    note(L10n.t("export.unsupported"))
                case .failed(let reason):
                    note(reason)
                }
            } footer: {
                Text("\(L10n.t("export.hint"))\n\n\(L10n.t("export.keepOpen"))").font(GookoFont.meta)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("export.title"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: appState.connectionStatus == .connected) { await look() }
    }

    private func filesToggle(_ bytes: Int64) -> some View {
        Toggle(isOn: $withFiles) {
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.t("export.withFiles")).font(GookoFont.body)
                Text(bytes.formatted(.byteCount(style: .file))).font(GookoFont.meta).foregroundStyle(.secondary)
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(text).font(GookoFont.secondary).foregroundStyle(.secondary)
    }

    /// What the server offers. An offer already here stays when the connection drops: the download says if it cannot.
    private func look() async {
        do {
            offer = try await appState.exportOffer().map(Offer.ready) ?? .unsupported
        } catch {
            if case .ready = offer { return }
            if !Task.isCancelled { offer = .failed(error.localizedDescription) }
        }
    }

    private func start(_ export: PinnedHTTPSClient.ExportOffer) {
        let presenter = { UIWindow.current?.topPresenter }
        let measured = withFiles && export.filesBytes > 0
        HostFileOpener.shared.fetch(name: export.name, measured: measured, presenter: presenter) { onProgress in
            // A phone that locks itself stops the download.
            UIApplication.shared.isIdleTimerDisabled = true
            defer { UIApplication.shared.isIdleTimerDisabled = false }
            return try await appState.downloadExport(export, withFiles: withFiles, onProgress: onProgress)
        } then: { file in
            let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            // Called for each app tried: the file goes once one took it, or the sheet is closed.
            share.completionWithItemsHandler = { activity, completed, _, _ in
                if completed || activity == nil { appState.discardExports() }
            }
            presenter()?.present(share, animated: true)
        }
    }
}
