import Foundation
import Testing
@testable import Gooko

@Suite("Relative times")
@MainActor
struct MinuteClockTests {
    @Test("A row's time moves on while the list stays open, once a minute")
    func labelsFollowTheClock() async {
        // 40 s into a minute, just after something happened.
        var time = Date(timeIntervalSince1970: 1_800_000_040)
        let happened = (time.timeIntervalSince1970 - 5) * 1000
        let clock = MinuteClock(now: time)
        var labels: [String] = []
        var waits: [TimeInterval] = []

        await clock.run(
            date: { time },
            sleep: { seconds in
                labels.append(
                    L10n.withLanguage(.en) {
                        ConversationRow.compactRelativeTime(fromMillis: happened, now: clock.now)
                    })
                waits.append(seconds)
                if waits.count == 4 { throw CancellationError() }
                time += seconds
            })

        #expect(labels == ["Just now", "Just now", "1m", "2m"])
        #expect(waits == [20, 60, 60, 60])
    }
}
