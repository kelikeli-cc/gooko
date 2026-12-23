import Foundation
import Testing

@testable import Gooko

struct ReplySenderTests {
    private static let url = "wss://192.168.1.10:4801"
    private static let welcome = #"{"t":"welcome","conversations":[],"projects":[]}"#
    private let pairing = StoredPairing(urls: [url], fp: "fp", token: "token", deviceId: "phone", lastGoodURL: url)

    private func send(answers: [String]) async -> (ReplySender.Outcome, [[String: Any]]) {
        let dialer = MockDialer(behaviors: [Self.url: .succeedAfter(.zero, incoming: [Self.welcome] + answers)])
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
        #expect(outcome == .sent(badge: 0))
        #expect(sent.prefix(3).map { $0["t"] as? String } == ["hello", "request", "command"])
        // The server takes a read only from a device someone is at.
        #expect(sent.first?["state"] as? String == "focused")
        #expect(sent.dropFirst().first?["method"] as? String == "mark_read")
        #expect(sent.dropFirst(2).first?["conversation"] as? String == "main_a")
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
