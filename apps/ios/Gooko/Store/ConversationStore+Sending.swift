import Foundation

/// A message on its way to the host (`ConversationViewModel.sending`).
public struct SendingMessage: Sendable, Equatable {
    public let key: String
    public let text: String
    public let files: [FileObject]
    /// The newest stored entry when this was sent: an owner message stored after it is this one.
    let afterSeq: Int
    /// The queue when this was sent: a new item with this text means the agent got busy first and queued it.
    let queuedIds: Set<String>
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

extension ConversationViewModel {
    public func addSending(key: String, text: String, files: [FileObject], quote: MessageQuote? = nil) {
        sending.append(
            SendingMessage(
                key: key, text: text, files: files, afterSeq: rawState.entries.last?.seq ?? 0,
                queuedIds: Set(queuedMessages.map(\.id)), quote: quote))
    }

    public func removeSending(key: String) {
        sending.removeAll { $0.key == key }
    }

    /// A person's Gooko or an assistant: it compacts after a run, shown only while something waits on it.
    var isLongTerm: Bool {
        id == "main" || ConversationIds.isLongTerm(id)
    }

    /// One the host listed and then let go (queued, stopped, refused, stored) is not drawn from here any longer.
    func setHandoff(_ next: [HandoffMessage]) {
        let gone = Set(handoff.map(\.key)).subtracting(next.map(\.key))
        if !gone.isEmpty { sending.removeAll { gone.contains($0.key) } }
        handoff = next
    }

    /// The ones the conversation does not show yet: as many as owner messages were stored after the first was sent are
    /// there now (in order), and any the queue took instead. Older history or another window never counts.
    public var unshownSending: [SendingMessage] { unshown(sending) }

    /// What waits at the tail, oldest first: what the host holds to start a turn (from any device; this device's own as
    /// it drew them), then this device's the host has not listed yet, each until it is stored. One the host will queue
    /// is left to the dock.
    public var outgoing: [SendingMessage] {
        let mine = Dictionary(sending.map { ($0.key, $0) }, uniquingKeysWith: { first, _ in first })
        let listed = Set(handoff.map(\.key))
        let queued = Set(queuedMessages.map(\.id))
        let host = handoff.filter { $0.mode == "prompt" }.map { item in
            mine[item.key]
                ?? SendingMessage(
                    key: item.key, text: item.text, files: item.files ?? [], afterSeq: item.afterSeq,
                    queuedIds: queued, sender: item.sender, details: item.details,
                    trigger: item.trigger, answers: item.answers ?? [], quote: item.quote)
        }
        return unshown(host + sending.filter { !listed.contains($0.key) })
    }

    private func unshown(_ messages: [SendingMessage]) -> [SendingMessage] {
        guard let first = messages.first else { return [] }
        var storedUsers = 0
        var storedTriggers = 0
        for projected in rawState.entries where projected.seq > first.afterSeq {
            if projected.isUser {
                storedUsers += 1
            } else if projected.isTrigger {
                storedTriggers += 1
            }
        }
        var rest: [SendingMessage] = []
        for message in messages {
            if message.trigger != nil {
                if storedTriggers > 0 {
                    storedTriggers -= 1
                    continue
                }
            } else if storedUsers > 0 {
                storedUsers -= 1
                continue
            }
            rest.append(message)
        }
        return rest.filter { message in
            message.text.isEmpty
                || !queuedMessages.contains { !message.queuedIds.contains($0.id) && $0.text == message.text }
        }
    }
}
