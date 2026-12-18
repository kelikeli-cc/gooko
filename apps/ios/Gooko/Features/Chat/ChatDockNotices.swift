import SwiftUI

/// The non-blocking notices docked above the composer (`Dock.notices`): a routine's secrets to allow, an
/// integration to sign in to.
struct ChatDockNotices: View {
    @Bindable var appState: AppState
    let conversationId: String
    let viewModel: ConversationViewModel

    var body: some View {
        ForEach(viewModel.routineSecretNotices) { notice in
            ChatRoutineSecretNotice(appState: appState, notice: notice)
        }
        ForEach(viewModel.mcpSignInNotices) { notice in
            ChatMcpSignInNotice(appState: appState, conversationId: conversationId, notice: notice)
        }
    }
}
