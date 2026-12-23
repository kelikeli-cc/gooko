import Foundation

/// Sends one message over a connection of its own, for a reply written on a notification: the app's connection may not
/// be there, or be asleep. It says `focused` with no conversation, as someone is at the phone; the server takes a read
/// only from a device someone is at (src/push/reads.ts).
struct ReplySender: Sendable {
    enum Outcome: Sendable, Equatable {
        /// `badge`: the app icon's count, with this conversation read.
        case sent(badge: Int)
        case notSent
    }

    var connection = GookoConnection()
    /// A server that is busy (starting the assistant) or restarting is asked again under the same key: it answers from
    /// what it recorded, and never takes the message twice.
    var askAgainAfter: Duration = .seconds(4)
    /// The system gives a reply about 30 seconds.
    var giveUpAfter: Duration = .seconds(20)

    func send(
        _ text: String, to conversationId: String, over pairing: StoredPairing, key: String = UUID().uuidString
    ) async -> Outcome {
        let message = ClientMessage.command(key: key, conversation: conversationId, command: .prompt(message: text))
        let outcome = await withTaskGroup(of: Outcome.self) { group in
            group.addTask { await answer(to: message, key: key, about: conversationId) }
            group.addTask {
                let deadline = ContinuousClock.now + giveUpAfter
                while ContinuousClock.now < deadline, (try? await Task.sleep(for: askAgainAfter)) != nil {
                    _ = await connection.send(message)
                }
                return .notSent
            }
            await connection.start(with: pairing)
            let first = await group.next() ?? .notSent
            group.cancelAll()
            return first
        }
        await connection.stop()
        return outcome
    }

    private func answer(to message: ClientMessage, key: String, about conversationId: String) async -> Outcome {
        var badge = 0
        for await event in connection.events {
            switch event {
            case .message(.welcome(let welcome)):
                // The server's count, less this conversation: it counts chats with something unread, never a session.
                let counted = welcome.conversations.contains {
                    $0.id == conversationId && $0.kind != "session" && $0.unread
                }
                badge = max(0, (welcome.badge ?? 0) - (counted ? 1 : 0))
                // The read first: it is about what was there before the reply.
                _ = await connection.send(
                    .request(
                        key: UUID().uuidString, method: "mark_read", params: ["conversation": .string(conversationId)]))
                _ = await connection.send(message)
            case .message(.ack(let answered, let status, _, _)) where answered == key && status != "restarting":
                return ["accepted", "duplicate"].contains(status) ? .sent(badge: badge) : .notSent
            case .statusChanged(let status) where status.isTerminalError:
                return .notSent
            default:
                continue
            }
        }
        return .notSent
    }
}
