import Foundation

/// When a live turn began, as the apps count it (`liveTurnStartedAt` in src/shared/turn-start.ts, the same rule): the
/// run's opening (`ConversationInfo.runStartedAt`), or the stored message that began the turn once it is there, whichever
/// is later. Until that message is stored, the newest one that is belongs to an earlier turn (hours ago, after a long
/// pause). Without the run's time (a server from before it): no start, so no count rather than a wrong one.
enum LiveTurnStart {
    /// `entries` oldest first.
    static func startedAt(runStartedAt: Double?, entries: [ProjectedEntry]) -> Double? {
        guard let runStartedAt else { return nil }
        for entry in entries.reversed() {
            let at = entry.timestamp
            // Stored before the run opened: neither this nor anything older began it.
            if let at, at < runStartedAt { return runStartedAt }
            if opensTurn(entry) { return at ?? runStartedAt }
        }
        return runStartedAt
    }

    /// `opensTurn` in src/shared/turn-start.ts: the owner's message (not a reply to questions) or a trigger.
    private static func opensTurn(_ entry: ProjectedEntry) -> Bool {
        switch entry {
        case .user(let user): user.answers == nil
        case .trigger: true
        default: false
        }
    }
}
