import SwiftUI

public struct SecretsSettingsView: View {
    @Bindable var appState: AppState

    @State private var snapshot = SecretsSnapshot.empty
    @State private var loading = true
    @State private var errorMessage: String?
    @State private var showAddSheet = false
    @State private var updatingSecret: PermanentSecretInfo?
    @State private var deletingSecret: PermanentSecretInfo?
    @State private var confirmClearTemporary = false
    @State private var busy = false

    public init(appState: AppState) {
        self.appState = appState
    }

    public var body: some View {
        List {
            if let errorMessage {
                Section {
                    Text(errorMessage)
                        .font(GookoFont.meta)
                        .foregroundStyle(.primary)
                }
            }

            if !snapshot.temporary.isEmpty {
                temporarySection
            }
            permanentSection
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("secrets.title"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    showAddSheet = true
                } label: {
                    Image(systemName: "plus")
                }
                .disabled(appState.connectionStatus != .connected || busy)
                .accessibilityLabel(L10n.t("secrets.addLongTermA11y"))
            }
        }
        .refreshable {
            await reload()
        }
        .task {
            await reload()
        }
        .sheet(isPresented: $showAddSheet) {
            ChatSecretInjectSheet(appState: appState, conversationId: nil) { updated in
                snapshot = updated
            }
        }
        .sheet(item: $updatingSecret) { item in
            ChatSecretInjectSheet(
                appState: appState,
                conversationId: nil,
                initialName: item.name,
                initialLabel: item.label ?? "",
                lockName: true
            ) { updated in
                snapshot = updated
            }
        }
        .confirmationDialog(
            L10n.t("secrets.deleteTitle"),
            isPresented: Binding(
                get: { deletingSecret != nil },
                set: { if !$0 { deletingSecret = nil } }
            ),
            titleVisibility: .visible
        ) {
            if let target = deletingSecret {
                Button(L10n.t("secrets.deleteConfirm", target.name), role: .destructive) {
                    deletingSecret = nil
                    Task { await deletePermanent(target) }
                }
            }
            Button(L10n.t("common.cancel"), role: .cancel) {
                deletingSecret = nil
            }
        } message: {
            Text(L10n.t("secrets.deleteMessage"))
        }
        .confirmationDialog(
            L10n.t("secrets.clearTempTitle"),
            isPresented: $confirmClearTemporary,
            titleVisibility: .visible
        ) {
            Button(L10n.t("common.clearAll"), role: .destructive) {
                Task { await clearAllTemporary() }
            }
            Button(L10n.t("common.cancel"), role: .cancel) {}
        }
    }

    private var temporarySection: some View {
        Section {
            if loading && snapshot.temporary.isEmpty && snapshot.permanent.isEmpty {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(L10n.t("common.loading"))
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                }
            } else if snapshot.temporary.isEmpty {
                Text(L10n.t("secrets.tempEmpty"))
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(snapshot.temporary) { item in
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Text(item.name)
                                    .font(GookoFont.secondaryMonoMedium)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Text(temporaryScopeLabel(item))
                                    .font(GookoFont.badgeMedium)
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color(.tertiarySystemFill), in: Capsule())
                                    .fixedSize()
                            }
                            Text(item.conversationTitle ?? item.conversationId)
                                .font(GookoFont.meta)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 6)
                        Button(L10n.t("common.clear"), role: .destructive) {
                            Task { await revokeTemporary(item) }
                        }
                        .font(GookoFont.metaMedium)
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                        .disabled(busy)
                    }
                    .padding(.vertical, 2)
                }
            }
        } header: {
            HStack {
                gookoSectionHeader(L10n.t("secrets.tempHeader"))
                Spacer()
                if !snapshot.temporary.isEmpty {
                    Button(L10n.t("common.clearAll")) {
                        confirmClearTemporary = true
                    }
                    .font(GookoFont.metaMedium)
                    .foregroundStyle(Color(uiColor: Palette.danger))
                    .textCase(nil)
                    .disabled(busy)
                }
            }
        }
    }

    private var permanentSection: some View {
        Section {
            if loading && snapshot.permanent.isEmpty {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(L10n.t("common.loading"))
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                }
            } else if snapshot.permanent.isEmpty {
                Text(L10n.t("secrets.savedEmpty"))
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(snapshot.permanent) { item in
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(item.name)
                                .font(GookoFont.secondaryMonoMedium)
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            if let label = item.label, !label.isEmpty {
                                Text(label)
                                    .font(GookoFont.secondary)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                            Text(permanentMetaLine(item))
                                .font(GookoFont.meta)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 6)
                        Button(L10n.t("common.update")) {
                            updatingSecret = item
                        }
                        .font(GookoFont.metaMedium)
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                        .disabled(busy)
                    }
                    .padding(.vertical, 2)
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button(L10n.t("common.delete"), role: .destructive) {
                            deletingSecret = item
                        }
                        Button(L10n.t("common.update")) {
                            updatingSecret = item
                        }
                        .tint(.gray)
                    }
                }
            }
        } header: {
            gookoSectionHeader(L10n.t("secrets.savedHeader"))
        } footer: {
            Text(L10n.t("secrets.savedFooter"))
                .font(GookoFont.meta)
        }
    }

    private func temporaryScopeLabel(_ item: TemporarySecretInfo) -> String {
        if let expiresAt = item.expiresAt {
            let remainingSec = max(0, Int((expiresAt - Date().timeIntervalSince1970 * 1000) / 1000))
            let mins = max(1, (remainingSec + 59) / 60)
            return L10n.plural("secrets.remainingMinutes", count: mins)
        }
        return item.scope.displayLabel
    }

    @MainActor
    private static let relativeFormatter: RelativeDateTimeFormatter = {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .short
        return formatter
    }()

    private func permanentMetaLine(_ item: PermanentSecretInfo) -> String {
        let formatter = Self.relativeFormatter
        let locale = L10n.currentLocale
        if formatter.locale != locale {
            formatter.locale = locale
        }
        let now = Date()
        let updated = formatter.localizedString(
            for: Date(timeIntervalSince1970: item.updatedAt / 1000), relativeTo: now)
        if let lastUsedAt = item.lastUsedAt {
            let used = formatter.localizedString(for: Date(timeIntervalSince1970: lastUsedAt / 1000), relativeTo: now)
            return L10n.t("secrets.meta.updatedUsed", updated, used)
        }
        return L10n.t("secrets.meta.updatedUnused", updated)
    }

    private func reload() async {
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            snapshot = try await appState.listSecrets()
        } catch {
            if let text = error.textUnlessCancelled { errorMessage = text }
        }
    }

    private func revokeTemporary(_ item: TemporarySecretInfo) async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            snapshot = try await appState.deleteSecret(
                name: item.name, scope: "temporary", conversation: item.conversationId)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func clearAllTemporary() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            snapshot = try await appState.revokeConversationSecrets(scope: "temporary")
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func deletePermanent(_ item: PermanentSecretInfo) async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            snapshot = try await appState.deleteSecret(name: item.name, scope: "permanent")
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
