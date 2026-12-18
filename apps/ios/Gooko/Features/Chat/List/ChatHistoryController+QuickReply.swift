import UIKit

extension ChatHistoryController {
    /// Sends a quick reply of the latest turn (`Dock.next`) as the owner's message naming its call. Its buttons go at
    /// once; they come back when it was not sent (the server refuses a reply to a turn that has moved on, and then
    /// `Dock.next` is gone anyway).
    func sendQuickReply(_ label: String, callId: String) {
        guard quickReplySent != callId else { return }
        quickReplySent = callId
        scheduleUpdate()
        UISelectionFeedbackGenerator().selectionChanged()
        let conversation = viewModel.id
        Task { @MainActor in
            let result = await appState.sendCommand(
                conversation: conversation, command: .prompt(message: label, next: callId))
            switch result {
            case .accepted, .duplicate:
                // Kept: the call is never offered again, and the buttons must not flash back before the dock says so.
                break
            case .failed, .notSent, .unknown:
                if quickReplySent == callId { quickReplySent = nil }
                UINotificationFeedbackGenerator().notificationOccurred(.error)
                scheduleUpdate()
            }
        }
    }
}
