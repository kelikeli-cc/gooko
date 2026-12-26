import SwiftUI

struct SettingsRowLabel: View {
    let title: String
    let systemImage: String

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: systemImage)
                .font(GookoFont.body)
                .foregroundStyle(.secondary)
                .symbolVariant(.none)
                .frame(width: 22, alignment: .center)
                .accessibilityHidden(true)
            Text(title)
                .font(GookoFont.body)
                .foregroundStyle(.primary)
        }
        // Snap PingFang SC's 23.8pt line height to an integer pt so iOS 26 insetGrouped cells never leave a 1px dark seam.
        .frame(minHeight: 24)
    }
}

func settingsSectionHeader(_ title: String) -> some View {
    gookoSectionHeader(title)
}

public struct ConnectionSettingsView: View {
    @Bindable var appState: AppState
    @State private var language = AppLanguage.shared
    @AppStorage(AppAppearance.defaultsKey) private var appearance = AppAppearance.system.rawValue
    @State private var showRepairConfirm = false
    @State private var reconnectHapticTick = 0

    public init(appState: AppState) {
        self.appState = appState
    }

    public var body: some View {
        List {
            generalSection
            workspaceSection
            connectionSection
            securityAndDiagnosticsSection
            repairSection
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("settings.title"))
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            L10n.t("settings.repair.confirmTitle"), isPresented: $showRepairConfirm, titleVisibility: .visible
        ) {
            Button(L10n.t("settings.repair.confirmAction"), role: .destructive) {
                Task { await appState.forceRepair() }
            }
            Button(L10n.t("common.cancel"), role: .cancel) {}
        } message: {
            Text(L10n.t("settings.repair.footer"))
        }
        .sensoryFeedback(.impact(flexibility: .soft), trigger: reconnectHapticTick)
    }

    // MARK: - Sections

    private var generalSection: some View {
        Section {
            Picker(selection: $language.setting) {
                ForEach(AppLanguageSetting.allCases) { option in
                    Text(option.displayName).tag(option)
                }
            } label: {
                SettingsRowLabel(title: L10n.t("settings.language"), systemImage: "globe")
            }

            Picker(
                selection: Binding(
                    get: { AppAppearance(rawValue: appearance) ?? .system },
                    set: { next in
                        appearance = next.rawValue
                        next.apply()
                    }
                )
            ) {
                ForEach(AppAppearance.allCases) { option in
                    Text(option.label).tag(option)
                }
            } label: {
                SettingsRowLabel(title: L10n.t("settings.appearance"), systemImage: "sun.max")
            }

            NavigationLink {
                NotificationSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("notify.title"), systemImage: "bell")
            }
        }
    }

    private var workspaceSection: some View {
        Section {
            NavigationLink {
                RoutinesView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("routines.title"), systemImage: "clock")
            }
        } header: {
            settingsSectionHeader(L10n.t("settings.section.workspace"))
        }
    }

    private var connectionSection: some View {
        Section {
            HStack(alignment: .center, spacing: 12) {
                Image(systemName: "desktopcomputer")
                    .font(GookoFont.body)
                    .foregroundStyle(.secondary)
                    .symbolVariant(.none)
                    .frame(width: 22, alignment: .center)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 3) {
                    Text(appState.hostInfo.map { Self.friendlyDeviceName($0.name) } ?? L10n.t("settings.hostFallback"))
                        .font(GookoFont.bodyMedium)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .truncationMode(.middle)

                    connectionMetaStrip
                }

                Spacer(minLength: 8)

                if !appState.connectionStatus.isTerminalError {
                    Button {
                        reconnectHapticTick += 1
                        appState.reconnectNow()
                    } label: {
                        Text(L10n.t("settings.reconnect"))
                            .font(GookoFont.metaMedium)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 11)
                            .frame(minHeight: GookoButton.pillMinHeight)
                            .background(Color(.tertiarySystemFill), in: Capsule())
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .frame(minHeight: 44)

            if let user = appState.selfInfo?.user {
                LabeledContent {
                    Text(user.name)
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                } label: {
                    SettingsRowLabel(title: L10n.t("settings.signedInAs"), systemImage: "person")
                }
            }

            NavigationLink {
                DevicesSettingsView(appState: appState)
            } label: {
                LabeledContent {
                    if !appState.onlineDevices.isEmpty {
                        Text(L10n.plural("devices.onlineCount", count: appState.onlineDevices.count))
                            .font(GookoFont.secondaryDigits)
                            .foregroundStyle(.secondary)
                    }
                } label: {
                    SettingsRowLabel(title: L10n.t("devices.title"), systemImage: "laptopcomputer.and.iphone")
                }
            }
        } header: {
            settingsSectionHeader(L10n.t("settings.section.connection"))
        }
    }

    private var connectionMetaStrip: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(statusColor)
                .frame(width: 6, height: 6)
                .accessibilityHidden(true)
            Text(appState.connectionStatus.displayLabel)
                .foregroundStyle(appState.connectionStatus.alert?.ink ?? .secondary)
            if let kind = appState.activeRouteKind, appState.connectionStatus == .connected {
                Text("·")
                    .foregroundStyle(.quaternary)
                    .accessibilityHidden(true)
                Text(kind.displayName)
                    .foregroundStyle(.secondary)
            }
            if let rttMs = appState.rttMs, appState.connectionStatus == .connected {
                Text("·")
                    .foregroundStyle(.quaternary)
                    .accessibilityHidden(true)
                Text("\(rttMs) ms")
                    .foregroundStyle(.secondary)
            }
        }
        .font(GookoFont.metaDigits)
        .lineLimit(1)
    }

    private var securityAndDiagnosticsSection: some View {
        Section {
            NavigationLink {
                SecretsSettingsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("settings.secrets"), systemImage: "key")
            }

            NavigationLink {
                DataExportView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("export.title"), systemImage: "square.and.arrow.up")
            }

            NavigationLink {
                AdvancedDiagnosticsView(appState: appState)
            } label: {
                SettingsRowLabel(title: L10n.t("settings.section.diagnostics"), systemImage: "stethoscope")
            }
        } header: {
            settingsSectionHeader(L10n.t("settings.section.security"))
        }
    }

    private var repairSection: some View {
        Section {
            Button(L10n.t("settings.repair.button"), role: .destructive) {
                showRepairConfirm = true
            }
            .font(GookoFont.body)
        }
    }

    // MARK: - Helpers

    private var statusColor: Color {
        appState.connectionStatus == .connected
            ? Color(uiColor: Palette.ok) : appState.connectionStatus.alert?.color ?? .secondary
    }

    static func platformSymbol(_ platform: DevicePlatform) -> String {
        switch platform {
        case .ios: "iphone"
        case .macos: "laptopcomputer"
        case .android: "smartphone"
        case .windows, .linux: "desktopcomputer"
        case .web: "globe"
        case .unknown: "display"
        }
    }

    /// Mechanical display cleanup: removes unambiguous local DNS suffixes without guessing or rewriting the
    /// user's chosen device name.
    static func friendlyDeviceName(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }

        let cleaned = trimmed.replacingOccurrences(
            of: #"\.(?:local|lan|home\.arpa|home|localdomain|internal)$"#,
            with: "",
            options: [.regularExpression, .caseInsensitive]
        ).trimmingCharacters(in: .whitespacesAndNewlines)

        return cleaned.isEmpty ? trimmed : cleaned
    }
}

private struct AdvancedDiagnosticsView: View {
    @Bindable var appState: AppState
    @State private var proxyURL: String?
    @State private var proxyLoaded = false

    var body: some View {
        List {
            if proxyLoaded {
                Section {
                    LabeledContent {
                        Text(proxyURL ?? L10n.t("settings.httpProxyDirect"))
                            .font(GookoFont.secondary)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    } label: {
                        Text(L10n.t("settings.httpProxy"))
                            .font(GookoFont.body)
                            .foregroundStyle(.primary)
                            .frame(minHeight: 24)
                    }
                }
            }

            Section {
                NavigationLink {
                    CandidateURLsView(appState: appState)
                } label: {
                    Text(L10n.t("settings.candidateUrls"))
                        .font(GookoFont.body)
                        .foregroundStyle(.primary)
                }
                NavigationLink {
                    DiagnosticsLogView(logs: appState.diagnosticsLog)
                } label: {
                    Text(L10n.t("settings.diagnosticsLogs"))
                        .font(GookoFont.body)
                        .foregroundStyle(.primary)
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("settings.section.diagnostics"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: appState.connectionStatus == .connected) {
            guard appState.connectionStatus == .connected,
                let snapshot = try? await appState.request(method: "get_settings")
            else { return }
            proxyURL = snapshot["httpProxy"]?.stringValue
            proxyLoaded = true
        }
    }
}

private struct CandidateURLsView: View {
    @Bindable var appState: AppState
    @State private var newURLText = ""
    @State private var urlError: String?

    var body: some View {
        List {
            if let pairing = appState.pairing {
                Section {
                    ForEach(pairing.urls, id: \.self) { url in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(url)
                                    .font(GookoFont.secondaryMono)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Text(PairingLinkParser.routeKind(for: url).displayName)
                                    .font(GookoFont.meta)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            if url == appState.activeURL {
                                Image(systemName: "checkmark")
                                    .font(GookoFont.metaSemibold)
                                    .foregroundStyle(.primary)
                            }
                        }
                        .padding(.vertical, 1)
                    }
                    .onDelete { offsets in
                        for index in offsets {
                            appState.removeCandidateURL(pairing.urls[index])
                        }
                    }
                } header: {
                    settingsSectionHeader(L10n.t("settings.urls.current"))
                }

                Section {
                    HStack(spacing: 8) {
                        TextField("wss://100.x.y.z:4801", text: $newURLText)
                            .font(GookoFont.secondaryMono)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Button(L10n.t("common.add")) {
                            urlError = appState.addCandidateURL(newURLText)
                            if urlError == nil { newURLText = "" }
                        }
                        .font(GookoFont.body)
                        .disabled(newURLText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    if let urlError {
                        Text(urlError)
                            .font(GookoFont.meta)
                            .foregroundStyle(.primary)
                    }
                } header: {
                    settingsSectionHeader(L10n.t("settings.urls.addSection"))
                }

                Section {
                    Text(TLSFingerprint.shortDisplay(pairing.fp))
                        .font(GookoFont.secondaryMono)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                } header: {
                    settingsSectionHeader(L10n.t("settings.fingerprint"))
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("settings.candidateUrls"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct DiagnosticsLogView: View {
    let logs: [ConnectionLogEntry]

    var body: some View {
        List {
            if logs.isEmpty {
                ContentUnavailableView(L10n.t("settings.logs.empty"), systemImage: "doc.text")
            } else {
                ForEach(logs.reversed()) { entry in
                    HStack(alignment: .top, spacing: 10) {
                        Text(entry.timestamp.formatted(date: .omitted, time: .standard))
                            .font(GookoFont.metaDigits)
                            .foregroundStyle(.secondary)
                            .fixedSize()
                        Text(entry.message)
                            .font(GookoFont.secondary)
                            .foregroundStyle(.primary)
                    }
                    .padding(.vertical, 1)
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("settings.diagnosticsLogs"))
        .navigationBarTitleDisplayMode(.inline)
    }
}
