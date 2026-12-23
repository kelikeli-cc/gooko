import SwiftUI

/// The time that relative labels ("5m") count from. It moves on once a minute while the app is on screen: a label is
/// drawn again only when something it reads has changed, and time passing is not that by itself.
@MainActor
@Observable
final class MinuteClock {
    static let shared = MinuteClock()

    private(set) var now: Date

    init(now: Date = Date()) {
        self.now = now
    }

    /// Sets the time at once, then at the start of each minute, until the task is cancelled.
    func run(
        date: @MainActor () -> Date = { Date() },
        sleep: @MainActor (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
    ) async {
        while !Task.isCancelled {
            now = date()
            let intoMinute = now.timeIntervalSince1970.truncatingRemainder(dividingBy: 60)
            do { try await sleep(60 - intoMinute) } catch { return }
        }
    }
}

/// How long ago something happened, as a list row says it.
enum RelativeTime: Equatable {
    case justNow
    case minutes(Int)
    case hours(Int)
    case yesterday
    case days(Int)
    /// A week ago or more; the year only when it is another one.
    case date(Date, withYear: Bool)

    init(millis: Double, now: Date = Date(), calendar: Calendar = TaskDate.gregorianCalendar()) {
        let date = Date(timeIntervalSince1970: millis / 1000)
        let minutes = Int(now.timeIntervalSince(date)) / 60
        if minutes < 1 {
            self = .justNow
        } else if minutes < 60 {
            self = .minutes(minutes)
        } else if minutes < 24 * 60 {
            self = .hours(minutes / 60)
        } else {
            // By the calendar: 35 hours ago can be the day before yesterday.
            let (from, to) = (calendar.startOfDay(for: date), calendar.startOfDay(for: now))
            let days = calendar.dateComponents([.day], from: from, to: to).day ?? 0
            if days < 2 {
                self = .yesterday
            } else if days < 7 {
                self = .days(days)
            } else {
                self = .date(date, withYear: !calendar.isDate(date, equalTo: now, toGranularity: .year))
            }
        }
    }

    var text: String {
        switch self {
        case .justNow: return L10n.t("home.time.justNow")
        case .minutes(let count): return L10n.plural("home.time.minutesAgo", count: count)
        case .hours(let count): return L10n.plural("home.time.hoursAgo", count: count)
        case .yesterday: return L10n.t("home.time.yesterday")
        case .days(let count): return L10n.plural("home.time.daysAgo", count: count)
        case .date(let date, let withYear):
            let day = Date.FormatStyle.dateTime.locale(L10n.currentLocale).month(.defaultDigits).day(.defaultDigits)
            return date.formatted(withYear ? day.year() : day)
        }
    }

    /// For VoiceOver, which can read the short "5m" as a length.
    var spoken: String {
        switch self {
        case .minutes(let count): L10n.plural("home.time.minutesAgoA11y", count: count)
        case .hours(let count): L10n.plural("home.time.hoursAgoA11y", count: count)
        case .days(let count): L10n.plural("home.time.daysAgoA11y", count: count)
        case .justNow, .yesterday, .date: text
        }
    }
}

/// How long ago something happened, in a list row. It keeps itself current (`MinuteClock`).
struct RelativeTimeText: View {
    let millis: Double

    var body: some View {
        // The clock says when to draw again. A row drawn between two of its minutes counts from the time it is.
        let time = RelativeTime(millis: millis, now: max(MinuteClock.shared.now, Date()))
        Text(time.text)
            .accessibilityLabel(time.spoken)
    }
}
