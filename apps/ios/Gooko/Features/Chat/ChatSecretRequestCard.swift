import SwiftUI

/// Docked out-of-band credential card shown above the composer when the AI invokes `request_secret`.
/// Secret plaintext stays in local SwiftUI `@State` only and is cleared immediately on submit/cancel.
struct ChatSecretRequestCard: View {
    @Bindable var appState: AppState
    let request: PendingSecretRequest

    @State private var value = ""
    @State private var revealed = false
    @State private var scope: SecretScope
    @State private var overwriteMode = false
    @State private var busy = false
    @State private var errorMessage: String?
    /// The owner's own tick: also allow the routine the assistant named to use this secret (Keychain storage only).
    @State private var allowRoutine = false

    init(appState: AppState, request: PendingSecretRequest) {
        self.appState = appState
        self.request = request
        _scope = State(initialValue: request.suggestedScope)
    }

    private var showExistingAuth: Bool {
        request.existsInKeychain && !overwriteMode
    }

    private var canSubmitValue: Bool {
        !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !busy
            && appState.connectionStatus == .connected
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            headerRow

            if let reason = request.reason, !reason.isEmpty {
                Text(reason)
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if showExistingAuth {
                existingKeychainSection
            } else {
                inputSection
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(GookoFont.meta)
                    .foregroundStyle(.red)
            }
        }
        .padding(14)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5)
        )
        .padding(.horizontal, 14)
    }

    private var headerRow: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    if let label = request.label, !label.isEmpty {
                        Text(label)
                            .font(GookoFont.secondarySemibold)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        Text(request.name)
                            .font(GookoFont.badgeMono)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(
                                Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 4, style: .continuous)
                            )
                            .lineLimit(1)
                            .truncationMode(.middle)
                    } else {
                        Text(request.name)
                            .font(GookoFont.secondaryMonoMedium)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    if request.existsInKeychain {
                        Text(L10n.t("secrets.card.savedBadge"))
                            .font(GookoFont.badgeSemibold)
                            .foregroundStyle(.green)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color.green.opacity(0.14), in: Capsule())
                            .fixedSize()
                    }
                }
            }

            Spacer(minLength: 4)

            if let more = request.more, more > 0 {
                Text(L10n.t("secrets.card.moreWaiting", more))
                    .font(GookoFont.badgeDigits)
                    .foregroundStyle(.secondary)
                    .fixedSize()
                    .frame(height: 24)
            }

            Button {
                Task { await cancelRequest() }
            } label: {
                Image(systemName: "xmark")
                    .font(GookoFont.badgeSemibold)
                    .foregroundStyle(.secondary)
                    .frame(width: 24, height: 24)
                    .background(Color(.tertiarySystemFill), in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(-10)
            .disabled(busy)
            .accessibilityLabel(L10n.t("secrets.card.cancelA11y"))
        }
    }

    @ViewBuilder
    private var routineToggle: some View {
        if let routine = request.routine {
            Button {
                allowRoutine.toggle()
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: allowRoutine ? "checkmark.square.fill" : "square")
                        .font(GookoFont.bodyMedium)
                        .foregroundStyle(allowRoutine ? Color.accentColor : Color.secondary)
                    Text(L10n.t("secrets.card.allowRoutine", routine.name))
                        .font(GookoFont.meta)
                        .foregroundStyle(.primary)
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(busy)
            .accessibilityAddTraits(allowRoutine ? .isSelected : [])
        }
    }

    private var existingKeychainSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            routineToggle

            HStack(spacing: 8) {
                Button {
                    errorMessage = nil
                    overwriteMode = true
                } label: {
                    Text(L10n.t("secrets.card.enterNew"))
                        .font(GookoFont.metaMedium)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 11)
                        .frame(minHeight: GookoButton.pillMinHeight)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.vertical, -7)
                .disabled(busy)

                Spacer(minLength: 4)

                Button {
                    Task { await authorizeExisting() }
                } label: {
                    HStack(spacing: 5) {
                        if busy {
                            ProgressView()
                                .controlSize(.mini)
                        } else {
                            Image(systemName: "checkmark.shield.fill")
                                .font(GookoFont.badgeSemibold)
                        }
                        Text(L10n.t("secrets.card.authorize"))
                            .font(GookoFont.metaSemibold)
                    }
                    .foregroundStyle(Color(.systemBackground))
                    .tint(Color(.systemBackground))
                    .padding(.horizontal, 13)
                    .frame(minHeight: GookoButton.pillMinHeight)
                    .background(Color(uiColor: ChatPalette.composerActionFill), in: Capsule())
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.vertical, -7)
                .disabled(busy || appState.connectionStatus != .connected)
            }
        }
    }

    private var inputSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "lock.fill")
                    .font(GookoFont.badgeMedium)
                    .foregroundStyle(.secondary)

                Group {
                    if revealed {
                        TextField(L10n.t("secrets.card.valuePlaceholder"), text: $value)
                    } else {
                        SecureField(L10n.t("secrets.card.valuePlaceholder"), text: $value)
                    }
                }
                .font(GookoFont.secondaryMono)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit {
                    if canSubmitValue {
                        Task { await submitNewValue() }
                    }
                }

                Button {
                    revealed.toggle()
                } label: {
                    Image(systemName: revealed ? "eye.slash" : "eye")
                        .font(GookoFont.secondaryMedium)
                        .foregroundStyle(.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(-8)
                .accessibilityLabel(revealed ? L10n.t("secrets.card.hideA11y") : L10n.t("secrets.card.showA11y"))
            }
            .padding(.horizontal, 12)
            .frame(height: 38)
            .background(
                Color(.secondarySystemBackground).opacity(0.9),
                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.1), lineWidth: 0.5)
            )

            Picker(L10n.t("secrets.card.scope"), selection: $scope) {
                ForEach(SecretScope.allCases) { option in
                    Text(option.displayLabel).tag(option)
                }
            }
            .pickerStyle(.segmented)
            .disabled(busy)

            if scope == .permanent {
                routineToggle
            }

            HStack(spacing: 8) {
                if request.existsInKeychain {
                    Button(L10n.t("common.back")) {
                        value = ""
                        errorMessage = nil
                        overwriteMode = false
                    }
                    .font(GookoFont.metaMedium)
                    .foregroundStyle(.secondary)
                    .buttonStyle(.plain)
                    .disabled(busy)
                }

                Spacer(minLength: 4)

                Button {
                    Task { await submitNewValue() }
                } label: {
                    HStack(spacing: 5) {
                        if busy {
                            ProgressView()
                                .controlSize(.mini)
                        }
                        Text(L10n.t("common.submit"))
                            .font(GookoFont.metaSemibold)
                    }
                    .foregroundStyle(Color(.systemBackground))
                    .tint(Color(.systemBackground))
                    .padding(.horizontal, 13)
                    .frame(minHeight: GookoButton.pillMinHeight)
                    .background(
                        canSubmitValue ? Color(uiColor: ChatPalette.composerActionFill) : Color(.tertiaryLabel),
                        in: Capsule()
                    )
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.vertical, -7)
                .disabled(!canSubmitValue)
            }
        }
    }

    private func authorizeExisting() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            _ = try await appState.submitSecret(
                conversation: request.conversationId,
                requestId: request.id,
                name: request.name,
                useExisting: true,
                scope: .permanent,
                label: request.label,
                notifyAgent: true,
                routine: allowRoutine ? request.routine?.id : nil
            )
            value = ""
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func submitNewValue() async {
        let secret = value
        guard !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            _ = try await appState.submitSecret(
                conversation: request.conversationId,
                requestId: request.id,
                name: request.name,
                value: secret,
                scope: scope,
                label: request.label,
                notifyAgent: true,
                routine: allowRoutine && scope == .permanent ? request.routine?.id : nil
            )
            value = ""
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func cancelRequest() async {
        busy = true
        value = ""
        errorMessage = nil
        defer { busy = false }
        do {
            try await appState.cancelSecretRequest(
                conversation: request.conversationId,
                requestId: request.id,
                notifyAgent: true
            )
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
