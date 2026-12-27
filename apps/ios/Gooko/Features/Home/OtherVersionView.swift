import SwiftUI

/// The whole screen while the host and this app are of two versions: which one to update. The app comes back by itself
/// once the host says hello in this version.
struct OtherVersionView: View {
    let appState: AppState
    @State private var showDisconnect = false

    private var isAppOlder: Bool { appState.serverCompat == .appOlder }

    private var detail: String {
        if isAppOlder { return L10n.t("compat.appOlderDesc") }
        return L10n.t(appState.isOwner ? "compat.serverOlderOwnerDesc" : "compat.serverOlderMemberDesc")
    }

    var body: some View {
        ContentUnavailableView {
            Label(
                L10n.t(isAppOlder ? "compat.appOlder" : "compat.serverOlder"),
                systemImage: "arrow.triangle.2.circlepath")
        } description: {
            Text(detail)
        } actions: {
            Button(L10n.t("settings.repair.confirmAction")) { showDisconnect = true }
                .font(GookoFont.secondaryMedium)
                .foregroundStyle(.secondary)
                .frame(minHeight: 44)
        }
        .confirmationDialog(
            L10n.t("settings.repair.confirmTitle"), isPresented: $showDisconnect, titleVisibility: .visible
        ) {
            Button(L10n.t("settings.repair.confirmAction"), role: .destructive) {
                Task { await appState.forceRepair() }
            }
            Button(L10n.t("common.cancel"), role: .cancel) {}
        } message: {
            Text(L10n.t("settings.repair.footer"))
        }
    }
}
