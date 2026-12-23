import Foundation

/// A message the host took that its agent does not have yet (`HandoffMessage` in src/protocol.ts): shown waiting on
/// every device. `mode` "prompt" starts a turn (drawn at the tail), "steer" / "follow_up" will queue (the dock).
public struct HandoffMessage: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let key: String
    public let mode: String
    public let afterSeq: Int
    public let text: String
    public let files: [FileObject]?
    public let sender: QueuedSender?
    public let intent: String?
    public let details: InputDetails?
    public let answers: [AnsweredItem]?
    public let trigger: SystemTrigger?
    public let quote: MessageQuote?
    public let createdAt: Double

    /// As the dock shows a queued message (nothing to edit: the agent does not have it yet).
    public var asQueued: QueuedMessage {
        QueuedMessage(
            id: id, mode: mode == "steer" ? "steer" : "follow_up", text: text, files: files, sender: sender,
            intent: intent, details: details, answers: answers, trigger: trigger, quote: quote, createdAt: createdAt)
    }
}

extension LiveDraft {
    /// Without what the run streams and its running tools, keeping the queue and the cards docked above the composer.
    public var withoutRun: LiveDraft {
        var draft = self
        draft.parts = []
        return draft
    }
}
