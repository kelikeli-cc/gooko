import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

/// One of the person's paired devices, from the settings snapshot (`get_settings` → devices, the caller's own).
struct PairedDevice: Identifiable, Equatable {
    let id: String
    let name: String
    let online: Bool
    let isLocal: Bool
    let platform: DevicePlatform
    let lastSeenAt: Double?

    init?(_ value: JSONValue) {
        guard let id = value["id"]?.stringValue, let name = value["name"]?.stringValue else { return nil }
        self.id = id
        self.name = name
        online = value["online"]?.boolValue ?? false
        isLocal = value["isLocal"]?.boolValue ?? false
        platform = DevicePlatform(rawValue: value["platform"]?.stringValue ?? "") ?? .unknown
        if case .number(let ms)? = value["lastSeenAt"] { lastSeenAt = ms } else { lastSeenAt = nil }
    }
}

/// Every device paired with this Gooko, online or not: rename with the pencil, swipe to remove, pair another.
struct DevicesSettingsView: View {
    @Bindable var appState: AppState
    @State private var devices: [PairedDevice] = []
    @State private var loading = true
    @State private var errorText: String?
    @State private var renaming: PairedDevice?
    @State private var renameDraft = ""
    @State private var removing: PairedDevice?
    @State private var busy = false
    @State private var showPair = false

    private var selfId: String? { appState.selfInfo?.deviceId }
    private var canAct: Bool { appState.connectionStatus == .connected && !busy }

    var body: some View {
        List {
            if let errorText {
                Section {
                    Text(errorText).font(GookoFont.meta).foregroundStyle(.primary)
                }
            }
            Section {
                if loading && devices.isEmpty {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(L10n.t("common.loading")).font(GookoFont.secondary).foregroundStyle(.secondary)
                    }
                }
                ForEach(devices) { device in
                    row(device)
                        .swipeActions {
                            if device.id != selfId && canAct {
                                Button(L10n.t("devices.remove"), role: .destructive) { removing = device }
                            }
                        }
                }
            }
            Section {
                Button {
                    showPair = true
                } label: {
                    Label(L10n.t("devices.pairNew"), systemImage: "qrcode")
                }
                .disabled(appState.connectionStatus != .connected)
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("devices.title"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task(id: appState.connectionStatus == .connected) { await load() }
        // Presence changes (a device comes or goes, or one just paired from here): read the list again.
        .onChange(of: appState.onlineDevices.map(\.deviceId).sorted()) { _, _ in Task { await load() } }
        .alert(
            L10n.t("settings.renameDevice.title"),
            isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })
        ) {
            TextField(L10n.t("settings.renameDevice.placeholder"), text: $renameDraft)
            Button(L10n.t("common.cancel"), role: .cancel) { renaming = nil }
            Button(L10n.t("common.save")) {
                let name = renameDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                if let target = renaming, !name.isEmpty {
                    Task { await act("rename_device", ["id": .string(target.id), "name": .string(name)]) }
                }
                renaming = nil
            }
            .disabled(renameDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .confirmationDialog(
            removing.map { L10n.t("devices.removeTitle", ConnectionSettingsView.friendlyDeviceName($0.name)) } ?? "",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
            titleVisibility: .visible
        ) {
            Button(L10n.t("devices.remove"), role: .destructive) {
                if let target = removing {
                    Task { await act("revoke_device", ["id": .string(target.id)]) }
                }
                removing = nil
            }
            Button(L10n.t("common.cancel"), role: .cancel) { removing = nil }
        } message: {
            Text(L10n.t("devices.removeMessage"))
        }
        .sheet(isPresented: $showPair, onDismiss: { Task { await load() } }) {
            PairNewDeviceSheet(appState: appState)
        }
    }

    private func row(_ device: PairedDevice) -> some View {
        HStack(spacing: 12) {
            Image(systemName: ConnectionSettingsView.platformSymbol(device.platform))
                .font(GookoFont.body)
                .foregroundStyle(.secondary)
                .frame(width: 22, alignment: .center)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(ConnectionSettingsView.friendlyDeviceName(device.name))
                        .font(GookoFont.bodyMedium)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    if device.id == selfId {
                        Text(L10n.t("settings.thisDevice"))
                            .font(GookoFont.meta)
                            .foregroundStyle(.secondary)
                            .fixedSize()
                    }
                }
                HStack(spacing: 5) {
                    if device.online {
                        Circle().fill(Color(uiColor: Palette.ok)).frame(width: 6, height: 6).accessibilityHidden(true)
                    }
                    Text(status(device))
                }
                .font(GookoFont.meta)
                .foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            Button {
                renameDraft = ConnectionSettingsView.friendlyDeviceName(device.name)
                renaming = device
            } label: {
                Image(systemName: "pencil")
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .disabled(!canAct)
            .accessibilityLabel(L10n.t("settings.renameDevice.title"))
            .accessibilityInputLabels([
                L10n.t("settings.renameDevice.title"), ConnectionSettingsView.friendlyDeviceName(device.name),
            ])
        }
        .accessibilityElement(children: .contain)
    }

    private func status(_ device: PairedDevice) -> String {
        if device.online {
            // isLocal: connected from the host itself (the Mac's own desktop app), not "on the same Wi-Fi".
            return L10n.t(device.isLocal ? "devices.onlineHost" : "devices.online")
        }
        guard let ms = device.lastSeenAt else { return L10n.t("devices.neverSeen") }
        let formatter = RelativeDateTimeFormatter()
        formatter.locale = L10n.currentLocale
        formatter.unitsStyle = .full
        // The host's clock may run ahead of this phone's: never "in 2 minutes".
        let seen = min(Date(timeIntervalSince1970: ms / 1000), Date())
        return L10n.t("devices.lastSeen", formatter.localizedString(for: seen, relativeTo: Date()))
    }

    private func apply(_ res: JSONValue?) {
        guard let list = res?["devices"]?.arrayValue else { return }
        // Online first, then the most recently seen.
        devices = list.compactMap(PairedDevice.init).sorted {
            if $0.online != $1.online { return $0.online }
            return ($0.lastSeenAt ?? 0) > ($1.lastSeenAt ?? 0)
        }
    }

    private func load() async {
        defer { loading = false }
        guard appState.connectionStatus == .connected else { return }
        do {
            apply(try await appState.request(method: "get_settings"))
            errorText = nil
        } catch {
            if let text = error.textUnlessCancelled { errorText = text }
        }
    }

    private func act(_ method: String, _ params: [String: JSONValue]) async {
        busy = true
        defer { busy = false }
        do {
            apply(try await appState.request(method: method, params: params))
            errorText = nil
        } catch {
            errorText = error.localizedDescription
        }
    }
}

/// A pairing code for another phone or computer, as the desktop app's "Pair new device" shows it.
private struct PairNewDeviceSheet: View {
    @Bindable var appState: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var link: String?
    @State private var code = ""
    @State private var addresses: [String] = []
    @State private var qr: UIImage?
    @State private var fingerprint = ""
    @State private var deadline: Date?
    @State private var errorText: String?
    @State private var loading = false

    var body: some View {
        NavigationStack {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let remaining = deadline.map { max(0, $0.timeIntervalSince(context.date)) } ?? 0
                let expired = deadline != nil && remaining <= 0
                VStack(spacing: 18) {
                    Text(L10n.t("devices.pairHint"))
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                    if link != nil {
                        Text(PairingCodeText.spaced(code))
                            .font(GookoFont.hero.monospacedDigit())
                            .foregroundStyle(expired ? .tertiary : .primary)
                            .textSelection(.enabled)
                    }
                    ZStack {
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .fill(Color.white)
                        if link != nil, let image = qr {
                            Image(uiImage: image)
                                .interpolation(.none)
                                .resizable()
                                .scaledToFit()
                                .padding(14)
                                .opacity(expired ? 0.15 : 1)
                                .accessibilityLabel(L10n.t("devices.qrA11y"))
                        } else if loading {
                            ProgressView()
                        }
                    }
                    .frame(width: 232, height: 232)
                    if let errorText {
                        Text(errorText).font(GookoFont.meta).foregroundStyle(.primary).multilineTextAlignment(.center)
                    } else if link != nil {
                        VStack(spacing: 4) {
                            Text(
                                expired
                                    ? L10n.t("devices.pairExpired")
                                    : L10n.t("devices.pairExpiresIn", Self.countdown(remaining))
                            )
                            .font(GookoFont.metaDigits)
                            .foregroundStyle(expired ? AlertTone.waiting.ink : .secondary)
                            if !addresses.isEmpty {
                                Text(L10n.t("devices.pairAddress", addresses.joined(separator: " · ")))
                                    .font(GookoFont.metaDigits)
                                    .foregroundStyle(.secondary)
                                    .multilineTextAlignment(.center)
                                    .textSelection(.enabled)
                            }
                            Text(L10n.t("devices.securityCode", TLSFingerprint.shortDisplay(fingerprint)))
                                .font(GookoFont.metaDigits)
                                .foregroundStyle(.secondary)
                        }
                    }
                    HStack(spacing: 12) {
                        if let link, !expired {
                            ShareLink(item: link) {
                                Label(L10n.t("common.share"), systemImage: "square.and.arrow.up")
                            }
                            .buttonStyle(.bordered)
                            .buttonBorderShape(.capsule)
                        }
                        if expired || errorText != nil {
                            Button(L10n.t("devices.pairRefresh")) { Task { await generate() } }
                                .buttonStyle(.bordered)
                                .buttonBorderShape(.capsule)
                                .disabled(loading)
                        }
                    }
                    .font(GookoFont.secondaryMedium)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 24)
                .padding(.top, 12)
            }
            .navigationTitle(L10n.t("devices.pairNew"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton(title: L10n.t("common.done")) { dismiss() }
                }
            }
        }
        .presentationDetents([.large])
        .task { await generate() }
    }

    private func generate() async {
        loading = true
        defer { loading = false }
        do {
            let res = try await appState.request(method: "create_pairing")
            guard let next = res?["link"]?.stringValue else {
                throw TransportError.requestFailed(L10n.t("devices.pairFailed"))
            }
            link = next
            code = res?["shortCode"]?.stringValue ?? ""
            addresses = res?["urls"]?.arrayValue?.compactMap(\.stringValue).map(PairingCodeText.shortAddress) ?? []
            qr = Self.qrImage(next)
            fingerprint = res?["fingerprint"]?.stringValue ?? ""
            // Against the host's clock skew: never more than the ten minutes a code lives.
            let expiresAt: Double? = {
                if case .number(let ms)? = res?["expiresAt"] { return ms } else { return nil }
            }()
            let tenMinutes = Date().addingTimeInterval(600)
            deadline = expiresAt.map { min(Date(timeIntervalSince1970: $0 / 1000), tenMinutes) } ?? tenMinutes
            errorText = nil
        } catch {
            link = nil
            qr = nil
            errorText = error.localizedDescription
        }
    }

    private static func countdown(_ seconds: TimeInterval) -> String {
        let total = Int(seconds.rounded(.up))
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    private static func qrImage(_ text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
            let cg = CIContext().createCGImage(output, from: output.extent)
        else { return nil }
        return UIImage(cgImage: cg)
    }
}
