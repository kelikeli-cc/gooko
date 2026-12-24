import SwiftUI

/// One line above the composer of the conversation that made a routine: the routine names Keychain secrets it is
/// not allowed to use, and the owner can allow them here (what the routine's secrets switch in Settings does).
struct ChatRoutineSecretNotice: View {
    @Bindable var appState: AppState
    let notice: RoutineSecretNotice

    @State private var busy = false
    @State private var errorMessage: String?

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "key.fill")
                .font(GookoFont.badgeMedium)
                .foregroundStyle(AlertTone.waiting.color)
            Text(errorMessage ?? L10n.t("secrets.routineNotice", notice.name, notice.secrets.joined(separator: ", ")))
                .font(GookoFont.meta)
                .foregroundStyle(errorMessage == nil ? Color.primary : Color.secondary)
                .lineLimit(2)
            Spacer(minLength: 4)
            Button {
                Task { await allow() }
            } label: {
                HStack(spacing: 5) {
                    if busy {
                        ProgressView()
                            .controlSize(.mini)
                    }
                    Text(L10n.t("secrets.routineAllow"))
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
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 14)
    }

    private func allow() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await appState.allowScheduleSecrets(routine: notice.routine, names: notice.secrets)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
