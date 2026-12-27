import Foundation

/// A scheduled task (`schedules.list`).
struct Routine: Decodable, Equatable, Identifiable {
    let id: String
    let name: String
    var enabled: Bool
    /// `cron`, `once`, `manual` or `watch` (a follow-up).
    let kind: String
    let nextRunAt: Double?
    /// Its next few runs; for a paused one, when it would run once turned on.
    let upcoming: [Double]?
    let lastStatus: String?
    /// It will not run again by itself: a one-time task whose time has passed, a follow-up that told its person.
    let ended: Bool?

    var isRunning: Bool { lastStatus == "running" }
    var lastFailed: Bool { lastStatus == "error" }
    var hasEnded: Bool { ended == true }
}

struct RoutineList: Decodable {
    let schedules: [Routine]
}

/// One past run of a scheduled task (`schedules.runs.list`).
struct RoutineRun: Decodable, Equatable, Identifiable {
    let id: Int
    let startedAt: Double
    /// `running`, `ok`, `notified`, `skipped`, `blocked` or `error`.
    let status: String
    let summary: String?
    /// The whole result, when one run is asked for (`schedules.runs.get`).
    let result: String?

    /// Runs newest first, each streak of skipped ones (a check that found nothing new) as one.
    static func grouped(_ runs: [RoutineRun]) -> [(run: RoutineRun, count: Int)] {
        var out: [(run: RoutineRun, count: Int)] = []
        for run in runs {
            if run.status == "skipped", out.last?.run.status == "skipped" {
                out[out.count - 1].count += 1
            } else {
                out.append((run, 1))
            }
        }
        return out
    }
}

struct RoutineRunList: Decodable {
    let runs: [RoutineRun]
}

struct RoutineRunAnswer: Decodable {
    let run: RoutineRun
}
