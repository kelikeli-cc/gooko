import Network
import SwiftUI
import UIKit
import dnssd

/// The computers nearby that say they are waiting to be paired, looked for while the sheet shows.
@MainActor @Observable
final class NearbyServers {
    /// How long a computer nearby may take to be found before the sheet says there is none.
    private static let foundWithin: Duration = .milliseconds(2500)

    private(set) var found: [NearbyServer] = []
    /// Until one had time to be found.
    private(set) var looking = true
    /// The person has not let the app onto the local network: nothing nearby can be found, nor reached.
    private(set) var denied = false

    private enum Update: Sendable {
        case found([NearbyServer])
        case denied(Bool)
        case waited
    }

    func look() async {
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: "_gooko._tcp", domain: "local."), using: .tcp)
        let (updates, updated) = AsyncStream.makeStream(of: Update.self)
        browser.browseResultsChangedHandler = { results, _ in
            updated.yield(
                .found(
                    results.compactMap { result in
                        guard case .bonjour(let record) = result.metadata else { return nil }
                        return NearbyServer(name: record["name"], url: record["url"])
                    }))
        }
        browser.stateUpdateHandler = { state in
            switch state {
            case .waiting(.dns(DNSServiceErrorType(kDNSServiceErr_PolicyDenied))): updated.yield(.denied(true))
            case .ready: updated.yield(.denied(false))
            default: break
            }
        }
        browser.start(queue: .main)
        let patience = Task {
            try await Task.sleep(for: Self.foundWithin)
            updated.yield(.waited)
        }
        defer {
            patience.cancel()
            browser.cancel()
        }
        for await update in updates {
            switch update {
            case .found(let servers):
                found = Dictionary(servers.map { ($0.url, $0) }, uniquingKeysWith: { first, _ in first }).values
                    .sorted { $0.name < $1.name }
                if !found.isEmpty { looking = false }
            case .denied(let now):
                denied = now
                if now { looking = false }
            case .waited:
                looking = false
            }
        }
    }
}

/// Pairing by typing the 6 digits a computer shows. One nearby is found by itself; only with the digits in and
/// none found, or on request, is there an address to type.
struct PairingCodeSheet: View {
    @Bindable var appState: AppState
    /// A pairing link instead of the digits: it goes on to be confirmed.
    let onLink: (SafePairingLink) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var nearby = NearbyServers()
    @State private var digits = ""
    @State private var picked: String?
    /// What was typed for an address; nil while a computer nearby is chosen instead.
    @State private var typedAddress: String?
    @State private var codeProblem: String?
    @State private var addressProblem: String?
    @State private var failureTick = 0
    /// The digits last tried: they are not tried again unless the person says so.
    @State private var tried: String?
    @FocusState private var focus: Field?

    private enum Field { case code, address }

    private var typing: Bool { typedAddress != nil }
    private var none: Bool { nearby.found.isEmpty && !nearby.looking }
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
                codeSection
                Group {
                    if typing { addressSection } else { nearbySection }
                }
                .disabled(appState.isPairing)
                helpSection
            }
            .listStyle(.insetGrouped)
            .navigationTitle(L10n.t("pairing.code"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel")) {
                        appState.cancelPairing()
                        dismiss()
                    }
                }
            }
            .safeAreaInset(edge: .bottom) { connectButton }
        }
        .presentationDetents([.large])
        // Swiped away while it pairs, it would take the reason of a failure with it.
        .interactiveDismissDisabled(appState.isPairing)
        .sensoryFeedback(.error, trigger: failureTick)
        .task { await nearby.look() }
        .onAppear {
            appState.pairingError = nil
            focus = .code
        }
        // Being filled in, it stays: a computer found meanwhile does not take its place.
        .onChange(of: digits) { connectNow() }
        .onChange(of: chosen) { connectNow() }
        .onChange(of: none) { connectNow() }
        .onChange(of: typing) { connectNow() }
        .onChange(of: focus) { if focus == .address, typedAddress == nil { typedAddress = "" } }
    }

    private var codeSection: some View {
        Section {
            PairingCodeField(
                digits: digits, wrong: codeProblem != nil, focused: focus == .code, locked: appState.isPairing,
                onText: enter
            )
            .focused($focus, equals: .code)
            // In line with the text of the rows below, clear of the section's round corners.
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            .listRowBackground(Color.clear)
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                // In ink: a typo or a computer that is off is no danger.
                if let codeProblem { Text(codeProblem).foregroundStyle(Color.primary) }
                quietButton(L10n.t("pairing.paste"), action: paste).disabled(appState.isPairing)
            }
            .font(GookoFont.meta)
        }
    }

    private var addressSection: some View {
        Section {
            TextField(
                "192.168.1.20",
                text: Binding(
                    get: { typedAddress ?? "" },
                    set: {
                        typedAddress = $0
                        addressProblem = nil
                    })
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
            VStack(alignment: .leading, spacing: 4) {
                if let addressProblem {
                    Text(addressProblem).foregroundStyle(Color.primary)
                }
                if nearby.denied {
                    localNetworkDenied
                } else if !nearby.found.isEmpty {
                    quietButton(L10n.t("pairing.addressNearby")) {
                        typedAddress = nil
                        addressProblem = nil
                        focus = .code
                    }
                }
            }
            .font(GookoFont.meta)
        }
    }

    @ViewBuilder private var localNetworkDenied: some View {
        Text(L10n.t("pairing.localNetworkDenied"))
        quietButton(L10n.t("attach.openSettings")) {
            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
        }
    }

    private var nearbySection: some View {
        Section {
            if nearby.found.isEmpty {
                HStack(spacing: 10) {
                    if nearby.looking { ProgressView() }
                    Text(L10n.t(nearby.looking ? "pairing.looking" : "pairing.none"))
                        .font(GookoFont.body)
                        .foregroundStyle(.secondary)
                }
            }
            ForEach(nearby.found) { server in
                Button {
                    picked = server.url
                    addressProblem = nil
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
            VStack(alignment: .leading, spacing: 4) {
                if let addressProblem { Text(addressProblem).foregroundStyle(Color.primary) }
                if nearby.denied { localNetworkDenied }
                quietButton(L10n.t("pairing.addressByHand")) {
                    typedAddress = ""
                    addressProblem = nil
                    focus = .address
                }
            }
            .font(GookoFont.meta)
        }
    }

    /// Where the code is, for who does not see it yet: closed, as most people have it before them.
    private var helpSection: some View {
        Section {
            DisclosureGroup(L10n.t("pairing.help")) {
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 16, verticalSpacing: 10) {
                    GridRow {
                        Text(verbatim: "Mac")
                        Text(L10n.t("pairing.helpMac")).foregroundStyle(Color.primary)
                    }
                    GridRow {
                        Text(verbatim: "Linux")
                        Text(verbatim: "gooko-server pair").font(GookoFont.metaMono).foregroundStyle(Color.primary)
                    }
                }
                .listRowBackground(Color.clear)
            }
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
        .font(GookoFont.meta)
        .foregroundStyle(.secondary)
        .tint(.secondary)
    }

    private var connectButton: some View {
        let label = Color(uiColor: ChatPalette.composerActionIcon)
        return Button(action: connect) {
            Group {
                if appState.isPairing {
                    ProgressView().tint(label)
                } else {
                    Text(L10n.t("pairing.confirmConnect"))
                        .font(GookoFont.secondarySemibold)
                        .foregroundStyle(ready ? label : Color.secondary)
                }
            }
            .frame(maxWidth: .infinity)
            .frame(minHeight: GookoButton.sheetMinHeight)
            .contentShape(Capsule())
        }
        .buttonStyle(.glassProminent)
        .tint(Color(uiColor: ChatPalette.composerActionFill))
        .disabled(!ready)
        .accessibilityLabel(L10n.t("pairing.confirmConnect"))
        .padding(.horizontal, 20)
        .padding(.bottom, 12)
    }

    private func quietButton(_ label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(GookoFont.metaMedium)
                .foregroundStyle(Color.primary)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .padding(.vertical, -8)
    }

    /// Takes what the field holds after a change and gives back the digits it is to hold.
    private func enter(_ text: String) -> String {
        guard !appState.isPairing else { return digits }
        if let link = PairingLinkParser.parseSafe(text) {
            onLink(link)
            return digits
        }
        guard let typed = PairingCodeText.digits(in: text, replacing: digits) else { return digits }
        let completed = typed.count == PairingCodeText.digitCount && typed != digits
        if typed != digits {
            codeProblem = nil
            tried = nil
        }
        digits = typed
        // Nothing is left to say once the computer is known too: it connects by itself, once per code typed in full.
        if completed { connect() }
        return typed
    }

    private func paste() {
        let text = UIPasteboard.general.string ?? ""
        if let link = PairingLinkParser.parseSafe(text) { return onLink(link) }
        guard let code = PairingCodeText.digits(in: text), code.count == PairingCodeText.digitCount else {
            codeProblem = L10n.t("pairing.clipboardEmpty")
            return
        }
        codeProblem = nil
        tried = nil
        digits = code
        connect()
    }

    /// With the digits in before the computer is found or chosen, it connects as soon as it is; with none to find, the
    /// address is what is left to say.
    private func connectNow() {
        guard !typing, !appState.isPairing, digits.count == PairingCodeText.digitCount, digits != tried else { return }
        if chosen != nil {
            connect()
        } else if none {
            typedAddress = ""
            focus = .address
        }
    }

    private func connect() {
        guard ready else { return }
        codeProblem = nil
        addressProblem = nil
        guard let url = typing ? PairingCodeText.addressURL(typedAddress ?? "") : chosen?.url else {
            addressProblem = L10n.t("pairing.badAddress")
            return
        }
        tried = digits
        Task {
            await appState.pair(digits: digits, at: url)
            guard let failure = appState.pairingError else { return }
            failureTick += 1
            // Said here, beside what it is about.
            appState.pairingError = nil
            if let refusal = appState.pairingRefusal {
                codeProblem = failure
                if refusal.refusesCode { digits = "" }
                focus = .code
            } else {
                addressProblem = failure
            }
        }
    }
}
