import Network
import SwiftUI
import UIKit

/// The computers nearby that say they are waiting to be paired, looked for while the sheet shows.
@MainActor @Observable
final class NearbyServers {
    private(set) var found: [NearbyServer] = []

    func look() async {
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: "_gooko._tcp", domain: "local."), using: .tcp)
        let (updates, updated) = AsyncStream.makeStream(of: [NearbyServer].self)
        browser.browseResultsChangedHandler = { results, _ in
            updated.yield(
                results.compactMap { result in
                    guard case .bonjour(let record) = result.metadata else { return nil }
                    return NearbyServer(name: record["name"], url: record["url"])
                })
        }
        browser.start(queue: .main)
        defer { browser.cancel() }
        for await servers in updates {
            found = Dictionary(servers.map { ($0.url, $0) }, uniquingKeysWith: { first, _ in first }).values
                .sorted { $0.name < $1.name }
        }
    }
}

/// Pairing by typing the 8 digits a computer shows. One nearby is found by itself; only without one, or on request, is
/// there an address to type.
struct PairingCodeSheet: View {
    @Bindable var appState: AppState
    /// A pairing link instead of the digits: it goes on to be confirmed.
    let onLink: (SafePairingLink) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var nearby = NearbyServers()
    @State private var digits = ""
    @State private var picked: String?
    /// What was typed for an address; nil while a computer nearby is chosen instead.
    @State private var typedAddress: String?
    @State private var problem: String?
    @FocusState private var focus: Field?

    private enum Field { case code, address }

    private var typing: Bool { typedAddress != nil || nearby.found.isEmpty }
    /// One that is gone from the network is not chosen any more, and with several the person says which.
    private var chosen: NearbyServer? {
        nearby.found.first { $0.url == picked } ?? (nearby.found.count == 1 ? nearby.found.first : nil)
    }
    private var ready: Bool {
        let known = typing ? !(typedAddress ?? "").isEmpty : chosen != nil
        return digits.count == PairingCodeText.digitCount && known && !appState.isPairing
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField("0000 0000", text: Binding(get: { PairingCodeText.spaced(digits) }, set: enter))
                        .font(GookoFont.hero.monospacedDigit())
                        .keyboardType(.numberPad)
                        .multilineTextAlignment(.center)
                        .focused($focus, equals: .code)
                        .accessibilityLabel(L10n.t("pairing.code"))
                } footer: {
                    Text(L10n.t("pairing.codeFooter")).font(GookoFont.meta)
                }

                if typing {
                    Section {
                        TextField(
                            "192.168.1.20", text: Binding(get: { typedAddress ?? "" }, set: { typedAddress = $0 })
                        )
                        .font(GookoFont.body)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.go)
                        .focused($focus, equals: .address)
                        .onSubmit(connect)
                        .accessibilityLabel(L10n.t("pairing.address"))
                    } header: {
                        gookoSectionHeader(L10n.t("pairing.address"))
                    } footer: {
                        if nearby.found.isEmpty {
                            Text(L10n.t("pairing.addressFooter")).font(GookoFont.meta)
                        } else {
                            quietButton(L10n.t("pairing.addressNearby")) { typedAddress = nil }
                        }
                    }
                } else {
                    Section {
                        ForEach(nearby.found) { server in
                            Button {
                                picked = server.url
                            } label: {
                                HStack {
                                    Text(server.name).font(GookoFont.body).foregroundStyle(.primary)
                                    Spacer()
                                    if server == chosen {
                                        Image(systemName: "checkmark").foregroundStyle(.secondary)
                                    }
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(server == chosen ? .isSelected : [])
                        }
                    } header: {
                        gookoSectionHeader(L10n.t("pairing.nearby"))
                    } footer: {
                        quietButton(L10n.t("pairing.addressByHand")) {
                            typedAddress = ""
                            focus = .address
                        }
                    }
                }

                // In ink: a typo or a computer that is off is no danger.
                if let problem = problem ?? appState.pairingError {
                    Section {
                        Text(problem).font(GookoFont.meta).foregroundStyle(.primary)
                    }
                }

                Section {
                    Button(L10n.t("pairing.pasteLink"), action: pasteLink)
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .buttonStyle(.plain)
                }
            }
            .listStyle(.insetGrouped)
            .disabled(appState.isPairing)
            .navigationTitle(L10n.t("pairing.code"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel")) {
                        appState.cancelPairing()
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if appState.isPairing {
                        ProgressView()
                    } else {
                        Button(L10n.t("pairing.confirmConnect"), action: connect).disabled(!ready)
                    }
                }
            }
        }
        .presentationDetents([.large])
        .task { await nearby.look() }
        .onAppear {
            appState.pairingError = nil
            focus = .code
        }
    }

    private func quietButton(_ label: String, action: @escaping () -> Void) -> some View {
        Button(label, action: action)
            .font(GookoFont.meta)
            .foregroundStyle(.secondary)
            .buttonStyle(.plain)
    }

    private func enter(_ text: String) {
        problem = nil
        if let link = PairingLinkParser.parseSafe(text) { return onLink(link) }
        if let typed = PairingCodeText.digits(in: text) { digits = typed }
    }

    private func pasteLink() {
        do {
            onLink(try PairingLinkParser.parse(UIPasteboard.general.string ?? ""))
        } catch {
            problem = L10n.t("pairing.clipboardEmpty")
        }
    }

    private func connect() {
        guard ready else { return }
        problem = nil
        guard let url = typing ? PairingCodeText.addressURL(typedAddress ?? "") : chosen?.url else {
            problem = L10n.t("pairing.badAddress")
            return
        }
        Task { await appState.pair(digits: digits, at: url) }
    }
}
