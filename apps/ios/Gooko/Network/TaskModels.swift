import Foundation
import Observation

/// Where a task stands for its person (src/protocol.ts `TaskAttention`): the one place it is listed in. Worked out by
/// the server; the app only draws it. A value from a newer server reads as `quiet` (on its project, with no mark).
public enum TaskAttention: String, Codable, Sendable, CaseIterable {
    case blocked, yours, news, running, parked, quiet, done

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskAttention(rawValue: raw) ?? .quiet
    }
}

/// Why a task is where it is (src/protocol.ts `TaskReason`). A value from a newer server reads as `idle`.
public enum TaskReason: String, Codable, Sendable, CaseIterable {
    case question, failed, todo, ready, woke, reply, running, parked, idle, done

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskReason(rawValue: raw) ?? .idle
    }
}

/// The few words for where a task stands, as a key to put into words (src/protocol.ts `TaskWord`): its reason, or what it
/// is busy with or waits for. One from a newer server is `unknown`, and says nothing.
public enum TaskWord: String, Codable, Sendable, CaseIterable {
    case question, failed, todo, ready, woke, reply, running, parked, idle, done
    case queued, preparing, jobs, checks
    case handingBack = "handing_back"
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskWord(rawValue: raw) ?? .unknown
    }
}

/// What a task's row says under its title, for the app to put together (src/protocol.ts `TaskRowText`): `word: line`, or
/// the one there is, then until when (ms).
public struct TaskRowText: Codable, Sendable, Equatable {
    public var word: TaskWord? = nil
    public var line: String? = nil
    public var until: Double? = nil
}

/// The numbers beside "For you" (src/protocol.ts `TaskCounts`): what waits on the person, and the replies they have not
/// read.
public struct TaskCounts: Codable, Sendable, Equatable {
    public var waiting = 0
    public var news = 0
}

/// A task as the server sends it (src/protocol.ts `TaskInfo`): a piece of work and its conversation, which are one.
/// Where it stands and what its row says (`attention`, `reason`, `word`, `row`) are worked out by the server and never
/// set here.
public struct TaskInfo: Codable, Sendable, Equatable, Identifiable {
    public struct Resource: Codable, Sendable, Equatable, Hashable {
        public let kind: String
        public let name: String
        public var link: String? = nil
    }

    /// Its conversation's id.
    public let id: String
    public let userId: String
    /// The conversation whose list it is on: the person's Gooko or one of their assistants.
    public let list: String
    public var title: String
    public var summary: String? = nil
    public var attention: TaskAttention
    public var reason: TaskReason
    /// Where it stands, in a few words. None from a server from before protocol 17.
    public var word: TaskWord? = nil
    /// What its row says under its title. None from a server from before protocol 17.
    public var row: TaskRowText? = nil
    /// The one line its row shows for its reason: the question, what went wrong, the to-do, the result.
    public var line: String? = nil
    /// `running`: `running`, `queued`, `preparing`, `jobs` or `handing_back`. `idle`: `checks` while its pull request's
    /// checks run.
    public var activity: String? = nil
    /// The project it belongs to; none for work that is not in a project.
    public var project: String? = nil
    /// `parked`: when the person set it aside (ms), until when (ms), and their one line on why.
    public var parkedAt: Double? = nil
    public var parkUntil: Double? = nil
    public var parkNote: String? = nil
    public var resources: [Resource]? = nil
    public var doneAt: Double? = nil
    public var doneNote: String? = nil
    /// `done`: the server finished it after a week nobody touched it.
    public var auto: Bool? = nil
    public let createdAt: Double
    public let updatedAt: Double

    public var isDone: Bool { attention == .done }
}

/// Work that waits for the person to start it (src/protocol.ts `SuggestionInfo`): what a routine or an assistant noticed,
/// or (`asked`) what they asked to have noted. It becomes a task when they start it.
public struct SuggestionInfo: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let userId: String
    /// The conversation whose list it would go on.
    public let list: String
    public let title: String
    public var why: String? = nil
    public var noticed: String? = nil
    public var plan: String? = nil
    /// The person asked to have it noted: it waits, and is never taken back by itself.
    public var asked: Bool? = nil
    /// The project it is about.
    public var project: String? = nil
    public var sourceApp: String? = nil
    public var sourceLink: String? = nil
    public var fromRoutine: Bool? = nil
    public let createdAt: Double
    public var expiresAt: Double? = nil
}

/// The person's tasks and waiting suggestions as the server last sent them, whole (`welcome`, then `tasks`).
@MainActor
@Observable
public final class TaskBoard {
    public private(set) var tasks: [TaskInfo] = []
    public private(set) var suggestions: [SuggestionInfo] = []
    /// The numbers beside "For you", as the server counts them.
    public private(set) var counts = TaskCounts()
    /// Whether the lists are what a host said (now, or kept from last time): until then "no tasks" would be a guess.
    public private(set) var known = false
    /// The name a person last gave a task here.
    public var lastRename: Rename?

    public struct Rename: Equatable, Sendable {
        public let id: String
        public let title: String
    }

    @ObservationIgnored private var io: Task<Void, Never>?

    public init() {}

    private struct Cache: Codable {
        let tasks: [TaskInfo]
        let suggestions: [SuggestionInfo]
        let counts: TaskCounts?
    }

    /// What the server sent. Kept in `cache` too, so that home has its tasks at the next launch before the host answers.
    public func set(
        _ tasks: [TaskInfo], _ suggestions: [SuggestionInfo], counts: TaskCounts? = nil, cache: URL? = nil
    ) {
        self.tasks = tasks
        self.suggestions = suggestions
        self.counts = counts ?? TaskCounts()
        known = true
        guard let cache else { return }
        let kept = Cache(tasks: tasks, suggestions: suggestions, counts: counts)
        write(cache) {
            guard let data = try? JSONEncoder().encode(kept) else { return }
            try? data.write(to: cache, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    /// At launch: what was kept last time, until the host says what there is now.
    public func restore(_ cache: URL?) {
        guard tasks.isEmpty, suggestions.isEmpty, let cache, let data = try? Data(contentsOf: cache),
            let kept = try? JSONDecoder().decode(Cache.self, from: data)
        else { return }
        tasks = kept.tasks
        suggestions = kept.suggestions
        counts = kept.counts ?? TaskCounts()
        known = true
    }

    /// The write under way, for whoever has to wait for it (going to the background).
    public var pendingWrite: Task<Void, Never>? { io }

    /// Unpaired: nothing on screen, nothing kept.
    public func clear(_ cache: URL?) {
        tasks = []
        suggestions = []
        counts = TaskCounts()
        known = false
        if let cache { write(cache) { try? FileManager.default.removeItem(at: cache) } }
    }

    /// One after another, so a write queued before an unpair never lands after its delete.
    private func write(_ cache: URL, _ operation: @escaping @Sendable () -> Void) {
        let previous = io
        io = Task.detached(priority: .utility) {
            await previous?.value
            operation()
        }
    }
}

extension AppState {
    public var tasks: [TaskInfo] { board.tasks }
    public var suggestions: [SuggestionInfo] { board.suggestions }
}

/// The list (the "For you" tab, the desktop's page): what needs the person
/// now, what is set aside, what is done. The tasks come in the order they are listed (src/shared/task-view.ts), and where
/// each goes is their `attention`: a list here is a filter, never a sort.
public enum TaskInbox {
    /// What needs nothing from the person, a page each behind "For you".
    public enum Shelf: String, CaseIterable, Sendable {
        case running, parked, done
    }

    /// What "For you" holds.
    public static let waitingZones: [TaskAttention] = [.blocked, .yours, .news]
    /// How many suggestions show before a row offers the rest.
    public static let suggestionsShown = 3

    public static func waiting(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { waitingZones.contains($0.attention) }
    }

    public static func on(_ shelf: Shelf, _ tasks: [TaskInfo]) -> [TaskInfo] {
        switch shelf {
        case .running: running(tasks)
        case .parked: parked(tasks)
        case .done: done(tasks)
        }
    }

    /// The tasks at work right now.
    public static func running(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { $0.attention == .running }
    }

    public static func parked(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { $0.attention == .parked }
    }

    public static func done(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter(\.isDone)
    }
}

/// The map (Home and its project pages, the desktop's sidebar): every open task in its project, in a place that does
/// not move as it changes; only its mark does.
public enum TaskMap {
    /// The page of tasks in no project (or in one that is gone); not a project id (those are directory names).
    public static let noProjectId = ":none"

    /// A project's open tasks that are not set aside, in the server's order: the first is the one its row speaks for. Set
    /// aside ones are collected at the end; done ones are not on the map.
    public static func open(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { $0.attention != .parked && !$0.isDone }
    }
}

/// When "Later" puts a task back: later today, tomorrow morning, next Monday morning, where the person is.
public struct TaskParkTimes: Equatable, Sendable {
    /// 18:00 today; none from 17:00 on, when the next sensible time is tomorrow morning.
    public let laterToday: Date?
    /// 9:00 the next day.
    public let tomorrowMorning: Date
    /// 9:00 next Monday (a week on when today is Monday).
    public let nextMonday: Date

    public static func at(_ now: Date, timeZone: TimeZone = .current) -> TaskParkTimes {
        let cal = TaskDate.gregorianCalendar(timeZone: timeZone)
        let today = cal.startOfDay(for: now)
        func day(_ offset: Int, hour: Int) -> Date {
            let start = cal.date(byAdding: .day, value: offset, to: today) ?? today
            return cal.date(bySettingHour: hour, minute: 0, second: 0, of: start) ?? start
        }
        let evening = day(0, hour: 18)
        let weekday = cal.component(.weekday, from: now)
        let toMonday = (9 - weekday) % 7
        return TaskParkTimes(
            laterToday: now < evening.addingTimeInterval(-3600) ? evening : nil,
            tomorrowMorning: day(1, hour: 9),
            nextMonday: day(toMonday == 0 ? 7 : toMonday, hour: 9)
        )
    }

    /// A time as `task_park` takes it (ms since 1970).
    public static func millis(_ date: Date) -> Double {
        (date.timeIntervalSince1970 * 1000).rounded()
    }
}

/// Gregorian `YYYY-MM-DD` date helpers in the device's current time zone, matching the server's due-date format
/// even when the user's device uses a non-Gregorian calendar (Buddhist, Japanese, Islamic, etc.).
public enum TaskDate {
    public static func gregorianCalendar(timeZone: TimeZone = .current) -> Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        return cal
    }
}

/// The finished tasks by when they were finished, as the "Done" page lists them.
public enum TaskDone {
    public enum Span: String, CaseIterable, Sendable {
        case today, yesterday, week, month, earlier
    }

    public struct Group: Equatable, Sendable, Identifiable {
        public let span: Span
        public let tasks: [TaskInfo]
        public var id: Span { span }
    }

    /// A page of `task_history`.
    struct Page: Decodable, Sendable {
        let tasks: [TaskInfo]
        let more: Bool
    }

    /// The pages asked for so far, with the first one asked for again. Those after it stay, so the person's place in the
    /// list does; unless so much is new that they do not join it any more.
    static func refreshed(_ pages: [TaskInfo], more: Bool, first: Page) -> (pages: [TaskInfo], more: Bool) {
        guard first.more, let last = first.tasks.last,
            let at = pages.firstIndex(where: { $0.id == last.id && $0.doneAt == last.doneAt })
        else { return (first.tasks, first.more) }
        return (first.tasks + pages[(at + 1)...], more)
    }

    /// The pages asked for so far, put right by the live list (which has the last days', and what was opened again
    /// since). Both come the most recently finished first, and the live ones are the latest. `week` and `month` are the
    /// last 7 and 30 days, today among them.
    public static func groups(pages: [TaskInfo], live: [TaskInfo], now: Date = Date(), timeZone: TimeZone = .current)
        -> [Group]
    {
        let known = Set(live.map(\.id))
        let all = TaskInbox.done(live) + pages.filter { !known.contains($0.id) }
        let cal = TaskDate.gregorianCalendar(timeZone: timeZone)
        let today = cal.startOfDay(for: now)
        func from(_ daysAgo: Int) -> Double {
            (cal.date(byAdding: .day, value: -daysAgo, to: today) ?? today).timeIntervalSince1970 * 1000
        }
        let starts: [(Span, Double)] = [
            (.today, from(0)), (.yesterday, from(1)), (.week, from(6)), (.month, from(29)),
        ]
        let bySpan = Dictionary(grouping: all) { task in
            starts.first { (task.doneAt ?? task.updatedAt) >= $0.1 }?.0 ?? .earlier
        }
        return Span.allCases.compactMap { span in bySpan[span].map { Group(span: span, tasks: $0) } }
    }
}
