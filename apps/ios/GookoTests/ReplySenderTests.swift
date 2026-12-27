import Foundation
import Testing

@testable import Gooko

struct ReplySenderTests {
    private static let url = "wss://192.168.1.10:4801"
    private static let welcome = #"{"t":"welcome","conversations":[],"projects":[],"badge":2}"#
    private let pairing = StoredPairing(urls: [url], fp: "fp", token: "token", deviceId: "phone", lastGoodURL: url)

    private func send(answers: [String], welcome: String = welcome) async -> (ReplySender.Outcome, [[String: Any]]) {
        let dialer = MockDialer(behaviors: [Self.url: .succeedAfter(.zero, incoming: [welcome] + answers)])
        let sender = ReplySender(
            connection: GookoConnection(dialer: dialer), askAgainAfter: .milliseconds(50),
            giveUpAfter: .milliseconds(400))
        let outcome = await sender.send("On it", to: "main_a", over: pairing, key: "k1")
        let sent = dialer.createdSockets.flatMap(\.sentTexts).compactMap {
            try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any]
        }
        return (outcome, sent)
    }

    @Test func aReplyReadsTheConversationThenSendsTheMessage() async {
        let (outcome, sent) = await send(answers: [#"{"t":"ack","key":"k1","status":"accepted"}"#])
        // The server's own count, which leaves out the conversation said to be on screen.
        #expect(outcome == .sent(badge: 2))
        #expect(sent.first?["conversationId"] as? String == "main_a")
        #expect(sent.prefix(3).map { $0["t"] as? String } == ["hello", "request", "command"])
        // The server takes a read only from a device someone is at.
        #expect(sent.first?["state"] as? String == "focused")
        #expect(sent.dropFirst().first?["method"] as? String == "conversations.markRead")
        #expect(sent.dropFirst(2).first?["conversation"] as? String == "main_a")
    }

    @Test func aServerThatSaysNoCountLeavesTheIconAsItIs() async {
        let (outcome, _) = await send(
            answers: [#"{"t":"ack","key":"k1","status":"accepted"}"#],
            welcome: #"{"t":"welcome","conversations":[],"projects":[]}"#)
        #expect(outcome == .sent(badge: nil))
    }

    @Test func withoutAnAnswerItAsksAgainUnderTheSameKeyThenSaysNotSent() async {
        let (outcome, sent) = await send(answers: [])
        #expect(outcome == .notSent)
        let commands = sent.filter { $0["t"] as? String == "command" }
        #expect(commands.count > 1)
        #expect(commands.allSatisfy { $0["key"] as? String == "k1" })
    }

    @Test func aRefusedReplyIsNotSent() async {
        let (outcome, _) = await send(answers: [#"{"t":"ack","key":"k1","status":"failed","error":"archived"}"#])
        #expect(outcome == .notSent)
    }
}
