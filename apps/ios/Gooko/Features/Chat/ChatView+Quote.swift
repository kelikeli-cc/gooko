import SwiftUI

extension ChatView {
    /// What the draft replies to.
    var draftQuote: MessageQuote? { appState.draftStore.quote(for: conversationId) }

    /// Puts a passage over the composer to reply to; nil where nothing can be sent, or a queued message is edited.
    var replyToQuote: ((MessageQuote) -> Void)? {
        guard appState.hostTakesQuotes, !isReadOnly, !queueEditor.isEditing else { return nil }
        return { quote in
            appState.draftStore.setQuote(quote, for: conversationId)
            isInputFocused = true
        }
    }
}
