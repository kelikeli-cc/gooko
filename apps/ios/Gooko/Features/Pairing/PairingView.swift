import SwiftUI
import UIKit

public struct PairingView: View {
    @Bindable var appState: AppState
    @State private var showScanner = false
    @State private var showLinkSheet = false
    @State private var pastedText = ""
    @State private var localError: String?
    @State private var scanSuccessTick = 0
    @State private var linkSheetHeight: CGFloat = 260

    public init(appState: AppState) {
        self.appState = appState
    }

    public var body: some View {
        NavigationStack {
            ViewThatFits(in: .vertical) {
                pairingContent
                ScrollView {
                    pairingContent
                        .padding(.top, 12)
                }
            }
            .sensoryFeedback(.success, trigger: scanSuccessTick)
            .sheet(isPresented: $showScanner) {
                QRScannerSheet { raw in
                    if parseAndConfirm(raw) {
                        scanSuccessTick += 1
                    }
                }
            }
            .sheet(isPresented: $showLinkSheet) {
                linkInputSheet
            }
            .sheet(
                item: Binding(
                    get: { appState.pendingPairLink.map(IdentifiablePairingLink.init) },
                    set: { if $0 == nil { appState.cancelPairing() } }
                )
            ) { wrapper in
                PairingConfirmSheet(
                    link: wrapper.link,
                    isPairing: appState.isPairing,
                    error: appState.pairingError,
                    onConfirm: {
                        Task { await appState.pair(with: wrapper.link) }
                    },
                    onCancel: {
                        appState.cancelPairing()
                    }
                )
            }
        }
    }

    private var pairingContent: some View {
        VStack(spacing: 0) {
            Spacer()

            VStack(spacing: 18) {
                Image("GookoLogo")
                    .resizable()
                    .scaledToFill()
                    .allowsHitTesting(false)
                    .frame(width: 88, height: 88)
                    .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                    // Nearly black at its edge: the hairline sets it off from a black page.
                    .overlay {
                        RoundedRectangle(cornerRadius: 22, style: .continuous)
                            .strokeBorder(Color.primary.opacity(0.16), lineWidth: 0.5)
                    }
                    .shadow(color: .black.opacity(0.18), radius: 14, y: 6)

                VStack(spacing: 8) {
                    Text("Gooko")
                        .font(GookoFont.hero)

                    Text(L10n.t("pairing.subtitle"))
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
            }
            .padding(.horizontal, 32)

            if appState.connectionStatus.isTerminalError {
                terminalErrorCard
                    .padding(.top, 28)
                    .padding(.horizontal, 24)
            }

            if let error = localError ?? appState.pairingError {
                Text(error)
                    .font(GookoFont.meta)
                    .foregroundStyle(AlertTone.failed.ink)
                    .multilineTextAlignment(.center)
                    .padding(.top, 16)
                    .padding(.horizontal, 28)
            }

            Spacer()

            VStack(spacing: 8) {
                let actionFill = Color(uiColor: ChatPalette.composerActionFill)
                let actionLabel = Color(uiColor: ChatPalette.composerActionIcon)
                Button {
                    localError = nil
                    showScanner = true
                } label: {
                    Label(L10n.t("pairing.scanQR"), systemImage: "qrcode.viewfinder")
                        .font(GookoFont.bodySemibold)
                        .foregroundStyle(appState.isPairing ? actionLabel.opacity(0.45) : actionLabel)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 4)
                        .frame(minHeight: GookoButton.heroMinHeight)
                        .contentShape(Capsule())
                }
                .buttonStyle(.glassProminent)
                .tint(actionFill)
                .disabled(appState.isPairing)

                Button {
                    localError = nil
                    pastedText = ""
                    showLinkSheet = true
                } label: {
                    Text(L10n.t("pairing.useLink"))
                        .font(GookoFont.secondaryMedium)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(appState.isPairing)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 20)
        }
    }

    private var terminalErrorCard: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(AlertTone.failed.color)
            VStack(alignment: .leading, spacing: 4) {
                Text(appState.connectionStatus.displayLabel)
                    .font(GookoFont.secondarySemibold)
                Text(L10n.t("pairing.stoppedReconnect"))
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
    }

    private var linkInputSheet: some View {
        let hasText = !pastedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty

        return NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    ZStack(alignment: .topTrailing) {
                        TextField("gooko://pair#…", text: $pastedText, axis: .vertical)
                            .lineLimit(3...5)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .font(GookoFont.metaMono)
                            .padding(12)
                            .padding(.trailing, hasText ? 34 : 0)
                            .frame(minHeight: 84, alignment: .topLeading)
                            .background(
                                Color(.secondarySystemBackground),
                                in: RoundedRectangle(cornerRadius: 14, style: .continuous))

                        if hasText {
                            Button {
                                pastedText = ""
                                localError = nil
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(GookoFont.secondary)
                                    .foregroundStyle(.secondary)
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(L10n.t("common.clear"))
                        }
                    }

                    if let localError {
                        Label(localError, systemImage: "exclamationmark.circle")
                            .font(GookoFont.meta)
                            .foregroundStyle(AlertTone.failed.ink)
                    }

                    let actionFill = Color(uiColor: ChatPalette.composerActionFill)
                    let actionLabel = Color(uiColor: ChatPalette.composerActionIcon)
                    Button {
                        if hasText {
                            if parseAndConfirm(pastedText) {
                                showLinkSheet = false
                            }
                        } else if let clip = UIPasteboard.general.string,
                            !clip.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        {
                            pastedText = clip
                            if parseAndConfirm(clip) {
                                showLinkSheet = false
                            }
                        } else {
                            localError = L10n.t("pairing.clipboardEmpty")
                        }
                    } label: {
                        Label(
                            hasText ? L10n.t("pairing.parseAndConnect") : L10n.t("pairing.pasteAndConnect"),
                            systemImage: hasText ? "arrow.right.circle.fill" : "doc.on.clipboard"
                        )
                        .font(GookoFont.secondarySemibold)
                        .foregroundStyle(actionLabel)
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: GookoButton.sheetMinHeight)
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.glassProminent)
                    .tint(actionFill)
                    .padding(.top, 4)
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 16)
                .onGeometryChange(for: CGFloat.self) {
                    $0.size.height
                } action: { height in
                    linkSheetHeight = min(max(ceil(height) + 64, 260), 420)
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .navigationTitle(L10n.t("pairing.linkSheetTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel")) { showLinkSheet = false }
                }
            }
        }
        .presentationDetents([.height(linkSheetHeight), .medium])
        .presentationDragIndicator(.visible)
    }

    @discardableResult
    private func parseAndConfirm(_ raw: String) -> Bool {
        do {
            let parsed = try PairingLinkParser.parse(raw)
            localError = nil
            appState.pairingError = nil
            appState.pendingPairLink = parsed
            return true
        } catch {
            localError = error.localizedDescription
            return false
        }
    }
}

private struct IdentifiablePairingLink: Identifiable {
    let link: SafePairingLink
    var id: String { link.link }
}

private struct PairingConfirmSheet: View {
    let link: SafePairingLink
    let isPairing: Bool
    let error: String?
    let onConfirm: () -> Void
    let onCancel: () -> Void
    @State private var showAddresses = false

    /// The Mac's name when an address carries it (`host.local` → "host").
    private var hostName: String? {
        for url in link.urls {
            guard let host = URLComponents(string: url)?.host, host.lowercased().hasSuffix(".local") else { continue }
            let name = String(host.dropLast(".local".count))
            if !name.isEmpty { return name }
        }
        return nil
    }

    var body: some View {
        NavigationStack {
            List {
                // The name the link's address carries: a hint, not proof (the security code is the proof).
                if let hostName {
                    Section {
                        LabeledContent {
                            Text(hostName)
                                .font(GookoFont.secondary)
                                .foregroundStyle(.secondary)
                        } label: {
                            Text(L10n.t("pairing.hostName"))
                                .font(GookoFont.body)
                        }
                    }
                }
                Section {
                    Text(TLSFingerprint.shortDisplay(link.fp))
                        .font(GookoFont.secondaryMono)
                        .textSelection(.enabled)
                } header: {
                    gookoSectionHeader(L10n.t("pairing.fingerprintSection"))
                } footer: {
                    Text(L10n.t("pairing.fingerprintFooter"))
                        .font(GookoFont.meta)
                }

                Section {
                    DisclosureGroup(isExpanded: $showAddresses) {
                        ForEach(link.urls, id: \.self) { url in
                            HStack {
                                Text(url)
                                    .font(GookoFont.metaMono)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Spacer()
                                Text(PairingLinkParser.routeKind(for: url).displayName)
                                    .font(GookoFont.meta)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    } label: {
                        LabeledContent {
                            Text("\(link.urls.count)")
                                .font(GookoFont.secondaryDigits)
                                .foregroundStyle(.secondary)
                        } label: {
                            Text(L10n.t("pairing.urlsSection"))
                                .font(GookoFont.body)
                        }
                    }
                }

                if let error {
                    Section {
                        Text(error)
                            .font(GookoFont.meta)
                            .foregroundStyle(AlertTone.failed.ink)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(L10n.t("pairing.confirmHostTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel"), action: onCancel)
                }
            }
            .safeAreaInset(edge: .bottom) {
                let actionFill = Color(uiColor: ChatPalette.composerActionFill)
                let actionLabel = Color(uiColor: ChatPalette.composerActionIcon)
                Button(action: onConfirm) {
                    Group {
                        if isPairing {
                            ProgressView()
                                .tint(actionLabel)
                        } else {
                            Text(L10n.t("pairing.confirmConnect"))
                                .font(GookoFont.secondarySemibold)
                                .foregroundStyle(actionLabel)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: GookoButton.sheetMinHeight)
                    .contentShape(Capsule())
                }
                .buttonStyle(.glassProminent)
                .tint(actionFill)
                .disabled(isPairing)
                .padding(.horizontal, 20)
                .padding(.bottom, 12)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}
