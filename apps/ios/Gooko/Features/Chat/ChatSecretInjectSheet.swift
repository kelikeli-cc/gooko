import SwiftUI

/// Sheet for owner-initiated secret injection from a conversation's `+` menu, or adding/updating a permanent
/// host Keychain secret from Settings. Plaintext is never persisted in client drafts or chat logs.
struct ChatSecretInjectSheet: View {
    @Bindable var appState: AppState
    let conversationId: String?
    let lockName: Bool
    let onComplete: ((SecretsSnapshot) -> Void)?

    @Environment(\.dismiss) private var dismiss

    @State private var name: String
    @State private var value = ""
    @State private var label: String
    @State private var scope: SecretScope
    @State private var revealed = false
    @State private var busy = false
    @State private var authorizingName: String?
    @State private var errorMessage: String?
    @State private var snapshot: SecretsSnapshot?
    @State private var loadingSnapshot = false

    init(
        appState: AppState,
        conversationId: String?,
        initialName: String = "",
        initialLabel: String = "",
        lockName: Bool = false,
        onComplete: ((SecretsSnapshot) -> Void)? = nil
    ) {
        self.appState = appState
        self.conversationId = conversationId
        self.lockName = lockName
        self.onComplete = onComplete
        _name = State(initialValue: initialName)
        _label = State(initialValue: initialLabel)
        _scope = State(initialValue: conversationId == nil ? .permanent : .session)
    }

    private var normalizedName: String {
        name.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isValidName: Bool {
        normalizedName.range(of: #"^[A-Za-z_][A-Za-z0-9_]{1,63}$"#, options: .regularExpression) != nil
    }

    private var canSubmit: Bool {
        isValidName && !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !busy && authorizingName == nil
            && appState.connectionStatus == .connected
    }

    private var navigationTitle: String {
        if conversationId != nil { return L10n.t("secrets.inject.title") }
        return lockName ? L10n.t("secrets.inject.updateTitle") : L10n.t("secrets.inject.addTitle")
    }

    var body: some View {
        NavigationStack {
            Form {
                if let conversationId, let permanent = snapshot?.permanent, !permanent.isEmpty {
                    Section {
                        ForEach(permanent) { item in
                            let alreadyAuthorized = snapshot?.authorizedForConversation?.contains(item.name) == true
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.name)
                                        .font(GookoFont.secondaryMonoMedium)
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    if let itemLabel = item.label, !itemLabel.isEmpty {
                                        Text(itemLabel)
                                            .font(GookoFont.meta)
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                    }
                                }
                                Spacer(minLength: 8)
                                if alreadyAuthorized {
                                    Label(L10n.t("secrets.inject.authorized"), systemImage: "checkmark.circle.fill")
                                        .font(GookoFont.metaMedium)
                                        .foregroundStyle(.green)
                                } else {
                                    Button {
                                        Task { await authorizeExisting(item.name, conversationId: conversationId) }
                                    } label: {
                                        if authorizingName == item.name {
                                            ProgressView().controlSize(.mini)
                                        } else {
                                            Text(L10n.t("secrets.inject.authorizeSession"))
                                                .font(GookoFont.metaMedium)
                                        }
                                    }
                                    .buttonStyle(.bordered)
                                    .buttonBorderShape(.capsule)
                                    .controlSize(.small)
                                    .disabled(busy || authorizingName != nil)
                                }
                            }
                        }
                    } header: {
                        gookoSectionHeader(L10n.t("secrets.inject.savedSection"))
                    }
                } else if conversationId != nil && loadingSnapshot {
                    Section {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text(L10n.t("common.loading"))
                                .font(GookoFont.secondary)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                Section {
                    TextField(L10n.t("secrets.inject.namePlaceholder"), text: $name)
                        .font(GookoFont.secondaryMono)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .disabled(lockName || busy)

                    HStack(spacing: 8) {
                        Group {
                            if revealed {
                                TextField(L10n.t("secrets.inject.valuePlaceholder"), text: $value)
                            } else {
                                SecureField(L10n.t("secrets.inject.valuePlaceholder"), text: $value)
                            }
                        }
                        .font(GookoFont.secondaryMono)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .disabled(busy)

                        Button {
                            revealed.toggle()
                        } label: {
                            Image(systemName: revealed ? "eye.slash" : "eye")
                                .font(GookoFont.body)
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(
                            revealed ? L10n.t("secrets.card.hideA11y") : L10n.t("secrets.card.showA11y"))
                    }

                    TextField(L10n.t("secrets.inject.labelPlaceholder"), text: $label)
                        .font(GookoFont.body)
                        .disabled(busy)
                } header: {
                    gookoSectionHeader(
                        conversationId != nil
                            ? L10n.t("secrets.inject.newSection") : L10n.t("secrets.inject.infoSection")
                    )
                } footer: {
                    if !name.isEmpty && !isValidName {
                        Text(L10n.t("secrets.inject.nameRule"))
                            .font(GookoFont.meta)
                            .foregroundStyle(AlertTone.failed.ink)
                    } else {
                        Text(L10n.t("secrets.inject.securityNote"))
                            .font(GookoFont.meta)
                    }
                }

                if conversationId != nil {
                    Section {
                        Picker(L10n.t("secrets.card.scope"), selection: $scope) {
                            ForEach(SecretScope.allCases) { option in
                                Text(option.displayLabel).tag(option)
                            }
                        }
                        .pickerStyle(.segmented)
                        .disabled(busy)
                    } header: {
                        gookoSectionHeader(L10n.t("secrets.inject.lifetimeSection"))
                    }
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(GookoFont.meta)
                            .foregroundStyle(AlertTone.failed.ink)
                    }
                }
            }
            .navigationTitle(navigationTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel")) {
                        value = ""
                        dismiss()
                    }
                    .disabled(busy || authorizingName != nil)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(conversationId != nil ? L10n.t("secrets.inject.action") : L10n.t("common.save")) {
                        Task { await submitNewSecret() }
                    }
                    .fontWeight(.semibold)
                    .disabled(!canSubmit)
                }
            }
            .task {
                guard let conversationId else { return }
                loadingSnapshot = true
                defer { loadingSnapshot = false }
                snapshot = try? await appState.listSecrets(conversation: conversationId)
            }
            .onDisappear {
                value = ""
            }
        }
    }

    private func authorizeExisting(_ secretName: String, conversationId: String) async {
        authorizingName = secretName
        errorMessage = nil
        defer { authorizingName = nil }
        do {
            let updated = try await appState.submitSecret(
                conversation: conversationId,
                name: secretName,
                useExisting: true,
                scope: .permanent
            )
            onComplete?(updated)
            value = ""
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submitNewSecret() async {
        guard canSubmit else { return }
        let secretName = normalizedName
        let secretValue = value
        let trimmedLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            let updated = try await appState.submitSecret(
                conversation: conversationId,
                name: secretName,
                value: secretValue,
                scope: conversationId == nil ? .permanent : scope,
                label: lockName ? trimmedLabel : (trimmedLabel.isEmpty ? nil : trimmedLabel)
            )
            onComplete?(updated)
            value = ""
            dismiss()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
