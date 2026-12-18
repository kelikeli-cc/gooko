import Foundation
import Testing

@testable import Gooko

/// When a live turn began (`LiveTurnStart`, the rule of `liveTurnStartedAt` in src/shared/turn-start.ts and the same
/// cases as test/live-turn-start.test.ts). After a long pause a message took seconds to be stored, and meanwhile the
/// list counted the live turn from the newest stored message, hours before: "Working 7h 28m", then back to 0s.
@Suite("Live turn start")
struct LiveTurnStartTests {
    private static let hoursAgo: Double = 1_000_000
    private static let run: Double = hoursAgo + 8 * 3_600_000

    private static let earlier: [ProjectedEntry] = [
        .user(ProjectedUserEntry(seq: 1, id: "u1", timestamp: hoursAgo, text: "earlier")),
        .assistant(ProjectedAssistantEntry(seq: 2, id: "a1", timestamp: hoursAgo + 9_000, parts: [])),
    ]

    private static func user(_ seq: Int, at: Double, answers: [AnsweredItem]? = nil) -> ProjectedEntry {
        .user(ProjectedUserEntry(seq: seq, id: "u\(seq)", timestamp: at, text: "now", answers: answers))
    }

    @Test("a run whose message is not stored yet counts from the run, never from the turn before it")
    func runBeforeItsMessage() {
        #expect(LiveTurnStart.startedAt(runStartedAt: Self.run, entries: Self.earlier) == Self.run)
        let hidden = ProjectedEntry.hidden(seq: 3, id: "h3", timestamp: Self.hoursAgo + 9_500)
        #expect(LiveTurnStart.startedAt(runStartedAt: Self.run, entries: Self.earlier + [hidden]) == Self.run)
        #expect(LiveTurnStart.startedAt(runStartedAt: Self.run, entries: []) == Self.run)
    }

    @Test("once the message that began the turn is stored, the turn counts from it")
    func fromItsMessage() {
        let stored =
            Self.earlier + [
                .hidden(seq: 3, id: "h3", timestamp: Self.run + 400), Self.user(4, at: Self.run + 400),
                .assistant(ProjectedAssistantEntry(seq: 5, id: "a5", timestamp: Self.run + 5_000, parts: [])),
            ]
        #expect(LiveTurnStart.startedAt(runStartedAt: Self.run, entries: stored) == Self.run + 400)
        let trigger = ProjectedEntry.trigger(
            ProjectedTriggerEntry(
                seq: 3, id: "t3", timestamp: Self.run + 50, intent: "job", name: "build", absorb: true, body: "done"))
        #expect(LiveTurnStart.startedAt(runStartedAt: Self.run, entries: Self.earlier + [trigger]) == Self.run + 50)
        // A message queued during the run begins the next turn within it.
        #expect(
            LiveTurnStart.startedAt(runStartedAt: Self.run, entries: stored + [Self.user(6, at: Self.run + 60_000)])
                == Self.run + 60_000)
        // A reply to questions does not begin a turn: the run's time holds.
        let answer = Self.user(3, at: Self.run + 300, answers: [AnsweredItem(question: "Which?", answer: "A")])
        #expect(LiveTurnStart.startedAt(runStartedAt: Self.run, entries: Self.earlier + [answer]) == Self.run)
    }

    @Test("without the run's time (a server from before it) there is no count")
    func noRunTime() {
        #expect(LiveTurnStart.startedAt(runStartedAt: nil, entries: Self.earlier) == nil)
    }

    @Test("the count ticks each second, also from a start a little ahead of this device's clock")
    func elapsedTicks() {
        #expect(ProcessTailWake.nextElapsedTick(now: Self.run + 2_400, startedAt: Self.run) == Self.run + 3_000)
        // The host's clock ahead of the phone's: the first second is still awaited, not dropped.
        #expect(ProcessTailWake.nextElapsedTick(now: Self.run - 300, startedAt: Self.run) == Self.run + 1_000)
        #expect(ProcessTailWake.nextElapsedTick(now: Self.run, startedAt: nil) == nil)
        #expect(ProcessTailWake.nextElapsedTick(now: Self.run + 86_400_000, startedAt: Self.run) == nil)
    }

    @Test("the conversation list says when the run opened")
    func decodesRunStartedAt() throws {
        let json = """
            {"id":"main","kind":"main","title":"Gooko","cwd":"/Users/me","origin":"owner","setup":"ready",
             "running":true,"runStartedAt":1765000000000,"createdAt":1,"extraDirs":[],"unread":false,"updatedAt":2,
             "userId":"u1"}
            """
        let info = try JSONDecoder().decode(ConversationInfo.self, from: Data(json.utf8))
        #expect(info.runStartedAt == 1_765_000_000_000)
    }
}
