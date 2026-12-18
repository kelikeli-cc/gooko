import SwiftUI

/// Compact frosted in-conversation search bar pinned under the navigation bar.
struct ChatInChatSearchBar: View {
    @Binding var query: String
    var isFocused: FocusState<Bool>.Binding
    let isSearching: Bool
    let matchCount: Int
    let totalMatches: Int
    let matchIndex: Int
    let onStepOlder: () -> Void
    let onStepNewer: () -> Void
    let onClose: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(GookoFont.metaMedium)
                .foregroundStyle(.secondary)
            TextField(L10n.t("chat.inChatSearch.placeholder"), text: $query)
                .font(GookoFont.secondary)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused(isFocused)
                .onSubmit(onStepOlder)
            if isSearching {
                ProgressView()
                    .controlSize(.mini)
            } else if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let capped = totalMatches > matchCount
                Text(
                    matchCount == 0
                        ? L10n.t("chat.inChatSearch.noResults") : "\(matchIndex + 1)/\(matchCount)\(capped ? "+" : "")"
                )
                .font(GookoFont.metaDigits)
                .foregroundStyle(.secondary)
            }
            Button(action: onStepOlder) {
                Image(systemName: "chevron.up")
                    .font(GookoFont.metaSemibold)
                    .frame(width: 28, height: 28)
            }
            .disabled(isSearching || matchCount == 0)
            .accessibilityLabel(L10n.t("chat.inChatSearch.prevA11y"))

            Button(action: onStepNewer) {
                Image(systemName: "chevron.down")
                    .font(GookoFont.metaSemibold)
                    .frame(width: 28, height: 28)
            }
            .disabled(isSearching || matchCount == 0)
            .accessibilityLabel(L10n.t("chat.inChatSearch.nextA11y"))

            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(GookoFont.badgeSemibold)
                    .frame(width: 28, height: 28)
            }
            .accessibilityLabel(L10n.t("chat.inChatSearch.closeA11y"))
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .frame(height: 42)
        .glassEffect(.regular, in: .capsule)
    }
}
