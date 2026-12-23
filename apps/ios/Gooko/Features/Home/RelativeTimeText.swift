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

/// How long ago something happened, in a list row. It keeps itself current (`MinuteClock`).
struct RelativeTimeText: View {
    let millis: Double

    var body: some View {
        Text(ConversationRow.compactRelativeTime(fromMillis: millis, now: MinuteClock.shared.now))
    }
}
