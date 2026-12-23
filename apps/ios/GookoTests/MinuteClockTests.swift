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
                let label = L10n.withLanguage(.en) { RelativeTime(millis: happened, now: clock.now).text }
                labels.append(label)
                waits.append(seconds)
                if waits.count == 4 { throw CancellationError() }
                time += seconds
            })

        #expect(labels == ["Just now", "Just now", "1m", "2m"])
        #expect(waits == [20, 60, 60, 60])
    }

    @Test("Yesterday is the day before, not anything 24 to 48 hours old, and an old date says which year")
    func daysGoByTheCalendar() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
        // Wednesday 6 January 2027, 10:00.
        let now = try #require(calendar.date(from: DateComponents(year: 2027, month: 1, day: 6, hour: 10)))
        func ago(_ hours: Double) -> RelativeTime {
            RelativeTime(millis: (now.timeIntervalSince1970 - hours * 3600) * 1000, now: now, calendar: calendar)
        }
        #expect(ago(11) == .hours(11))
        #expect(ago(25) == .yesterday)
        #expect(ago(35) == .days(2))
        #expect(ago(24 * 5) == .days(5))
        guard case .date(_, withYear: true) = ago(24 * 8) else {
            Issue.record("29 December 2026 is shown without its year")
            return
        }
    }
}
