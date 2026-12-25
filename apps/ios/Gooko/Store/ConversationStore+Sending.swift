import Foundation

/// A message on its way (`ConversationViewModel.outgoing`).
public struct SendingMessage: Sendable, Equatable {
    public let key: String
    public let text: String
    public let files: [FileObject]
    /// An assistant's message the host holds (`HandoffMessage.sender`).
    var sender: QueuedSender? = nil
    var details: InputDetails? = nil
    /// Set when it is Gooko waking the agent, not a message (`HandoffMessage.trigger`).
    var trigger: SystemTrigger? = nil
    var answers: [AnsweredItem] = []
    var quote: MessageQuote? = nil

    /// How it is drawn until the stored message replaces it.
    public var item: DisplayItem {
        if let trigger {
            // No turn took it in yet: a line of its own.
            return .trigger(
                id: "sending-\(key)",
                trigger: SystemTriggerItem(
                    id: "sending-\(key)", line: trigger.line, jobs: details?.jobs ?? [], body: trigger.body,
                    absorbable: false))
        }
        return .user(id: "sending-\(key)", text: text, files: files, answers: answers, sender: sender, quote: quote)
    }
}

extension ProjectedEntry {
    /// The key of the command that sent it: a message or a wake-up.
    fileprivate var commandKey: String? {
        switch self {
        case .user(let e): e.key
        case .trigger(let e): e.key
        default: nil
        }
    }
}

extension ConversationViewModel {
    public func addSending(key: String, text: String, files: [FileObject], quote: MessageQuote? = nil) {
        sending.append(SendingMessage(key: key, text: text, files: files, quote: quote))
    }

    /// The host answered: from here on it is the host's, in what it holds, its queue or the conversation, or was not taken.
    public func removeSending(key: String) {
        sending.removeAll { $0.key == key }
    }

    /// A person's Gooko or an assistant: it compacts after a run, shown only while something waits on it.
    var isLongTerm: Bool {
        id == "main" || ConversationIds.isLongTerm(id)
    }

    /// What waits at the tail, oldest first: what the host holds to start a turn (from any device; this device's own as
    /// it drew them), then this device's the host has not listed yet. Not one the host will queue (the dock shows it),
    /// nor one that is in the queue or the conversation by now: the command's key says which message is which.
    public var outgoing: [SendingMessage] {
        guard !sending.isEmpty || !handoff.isEmpty else { return [] }
        let mine = Dictionary(sending.map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
        let listed = Set(handoff.map(\.key))
        let host = handoff.filter { $0.mode == "prompt" }.map { item in
            mine[item.key]
                ?? SendingMessage(
                    key: item.key, text: item.text, files: item.files ?? [], sender: item.sender, details: item.details,
                    trigger: item.trigger, answers: item.answers ?? [], quote: item.quote)
        }
        let there = Set(queuedMessages.map(\.id)).union(rawState.entries.compactMap(\.commandKey))
        return (host + sending.filter { !listed.contains($0.key) }).filter { !there.contains($0.key) }
    }
}
