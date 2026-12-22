import Foundation

/// A conversation's background command (`list_jobs`): the running ones, and those that ended a moment ago.
struct BackgroundJob: Decodable, Equatable, Identifiable {
    let id: String
    let description: String
    let command: String
    /// `running`, `exited`, `stopped`, `timed_out` or `lost`.
    let state: String
    let startedAt: Double
    let endedAt: Double?
    let exitCode: Int?
    /// The end of its output.
    let tail: String?

    var isRunning: Bool { state == "running" }
    /// Ended badly by itself. One stopped by hand did not.
    var failed: Bool { !isRunning && state != "stopped" && !(state == "exited" && (exitCode ?? 0) == 0) }

    var lastLine: String? {
        tail?.split(whereSeparator: \.isNewline)
            .last { !$0.allSatisfy(\.isWhitespace) }
            .map { $0.trimmingCharacters(in: .whitespaces) }
    }

    /// "12 分 5 秒" while it runs; how it ended and how long it took after.
    func status(now: Date) -> String {
        let elapsed = MessageParser.formatTurnDuration(
            Int(max(0, (endedAt ?? now.timeIntervalSince1970 * 1000) - startedAt)))
        guard !isRunning else { return elapsed }
        let outcome =
            switch state {
            case "stopped": L10n.t("jobs.stopped")
            case "timed_out": L10n.t("jobs.timedOut")
            case "exited" where !failed: L10n.t("jobs.finished")
            case "exited": L10n.t("jobs.exitCode", exitCode ?? 0)
            default: L10n.t("common.failed")
            }
        return "\(outcome) · \(elapsed)"
    }
}

struct BackgroundJobList: Decodable {
    let jobs: [BackgroundJob]
}
