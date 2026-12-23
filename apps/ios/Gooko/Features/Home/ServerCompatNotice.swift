import SwiftUI

/// A card on the home list while the host and this app are on different protocol versions: which one to update.
struct ServerCompatNotice: View {
    let compat: ServerCompat
    let owner: Bool

    private var title: String { L10n.t(compat == .appOlder ? "compat.appOlder" : "compat.serverOlder") }

    private var detail: String {
        if compat == .appOlder { return L10n.t("compat.appOlderDesc") }
        return L10n.t(owner ? "compat.serverOlderOwnerDesc" : "compat.serverOlderMemberDesc")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title, systemImage: "arrow.triangle.2.circlepath")
                .font(GookoFont.secondarySemibold)
                .foregroundStyle(AlertTone.waiting.ink)
            Text(detail)
                .font(GookoFont.meta)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
