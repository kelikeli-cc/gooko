import SwiftUI

/// One line above the composer for an integration (MCP server) the conversation needs a sign-in for. The sign-in
/// itself runs in a browser on the Mac (its callback comes back to the host), so this line says where to do it and
/// can be put away, as "Sign in later" does on the desktop app.
struct ChatMcpSignInNotice: View {
    @Bindable var appState: AppState
    let conversationId: String
    let notice: McpSignInNotice

    @State private var busy = false
    @State private var errorMessage: String?

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "key.fill")
                .font(GookoFont.badgeMedium)
                .foregroundStyle(AlertTone.waiting.color)
                .accessibilityHidden(true)
            Text(errorMessage ?? L10n.t(notice.resumes ? "mcp.signInOnMacResumes" : "mcp.signInOnMac", notice.server))
                .font(GookoFont.meta)
                .foregroundStyle(errorMessage == nil ? Color.primary : Color.secondary)
                .lineLimit(2)
            Spacer(minLength: 4)
            Button {
                Task { await dismiss() }
            } label: {
                Group {
                    if busy {
                        ProgressView()
                            .controlSize(.mini)
                    } else {
                        Image(systemName: "xmark")
                            .font(GookoFont.badgeSemibold)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.vertical, -10)
            .disabled(busy || appState.connectionStatus != .connected)
            .accessibilityLabel(L10n.t("mcp.signInLater"))
        }
        .padding(.leading, 12)
        .padding(.trailing, 2)
        .padding(.vertical, 8)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 14)
    }

    private func dismiss() async {
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            try await appState.dismissMcpSignIn(conversation: conversationId, server: notice.server)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
