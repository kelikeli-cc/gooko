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

/// Why a task is where it is, and what its row says (src/protocol.ts `TaskReason`). A value from a newer server reads
/// as `idle` (its row then says what the server's line says, if anything).
public enum TaskReason: String, Codable, Sendable, CaseIterable {
    case question, failed, todo, ready, woke, due, reply, running, parked, idle
    case noSession = "no_session"
    case mine, done

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TaskReason(rawValue: raw) ?? .idle
    }
}

/// A task as the server sends it (src/protocol.ts `TaskInfo`): what was handed to an assistant, or kept by the person
/// as their own. `attention` and `reason` are worked out by the server and never set here.
public struct TaskInfo: Codable, Sendable, Equatable, Identifiable {
    public struct Resource: Codable, Sendable, Equatable, Hashable {
        public let kind: String
        public let name: String
        public var link: String? = nil
    }

    public let id: String
    public let userId: String
    /// The conversation whose list it is on: the person's Gooko or one of their assistants.
    public let list: String
    public let title: String
    public var summary: String? = nil
    /// `assistant` or `person`.
    public let owner: String
    public var attention: TaskAttention
    public var reason: TaskReason
    /// The one line its row shows for its reason: the question, what went wrong, the to-do, the result.
    public var line: String? = nil
    /// `running`: `running`, `queued`, `preparing`, `jobs`, `checks` or `handing_back`.
    public var activity: String? = nil
    public var sessionId: String? = nil
    public var parentId: String? = nil
    /// The project it belongs to; none for work that is not in a project.
    public var project: String? = nil
    /// `parked`: who set it aside (`person`, `assistant` or `session`), when (ms), until when (ms; none: no time set),
    /// and their one line on why.
    public var parkedBy: String? = nil
    public var parkedAt: Double? = nil
    public var parkUntil: Double? = nil
    public var parkNote: String? = nil
    /// YYYY-MM-DD.
    public var dueOn: String? = nil
    public let priority: String
    public var resources: [Resource]? = nil
    public var doneAt: Double? = nil
    public var doneNote: String? = nil
    /// `done`: the server finished it after a week nobody touched it (`task_reopen` brings it back).
    public var auto: Bool? = nil
    public let createdAt: Double
    public let updatedAt: Double

    public var isDone: Bool { attention == .done }
}

/// Work a routine or an assistant noticed and hung out for the person (src/protocol.ts `SuggestionInfo`): it becomes a
/// task only when they add it.
public struct SuggestionInfo: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let userId: String
    /// The conversation whose list it would go on.
    public let list: String
    public let title: String
    public var why: String? = nil
    public var noticed: String? = nil
    public var plan: String? = nil
    public let priority: String
    public var sourceApp: String? = nil
    public var sourceLink: String? = nil
    public var fromRoutine: Bool? = nil
    public let createdAt: Double
    public let expiresAt: Double
}

/// The person's tasks and waiting suggestions as the server last sent them, whole (`welcome`, then `tasks`).
@MainActor
@Observable
public final class TaskBoard {
    public private(set) var tasks: [TaskInfo] = []
    public private(set) var suggestions: [SuggestionInfo] = []
    /// Whether the lists are what a host said (now, or kept from last time): until then "no tasks" would be a guess.
    public private(set) var known = false
    /// What archiving a session with its task left behind (a worktree with changes in it), as the server said it.
    public var keptNote: String?

    @ObservationIgnored private var io: Task<Void, Never>?

    public init() {}

    private struct Cache: Codable {
        let tasks: [TaskInfo]
        let suggestions: [SuggestionInfo]
    }

    /// What the server sent. Kept in `cache` too, so that home has its tasks at the next launch before the host answers.
    public func set(_ tasks: [TaskInfo], _ suggestions: [SuggestionInfo], cache: URL? = nil) {
        self.tasks = tasks
        self.suggestions = suggestions
        known = true
        guard let cache else { return }
        let kept = Cache(tasks: tasks, suggestions: suggestions)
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
        known = true
    }

    /// The write under way, for whoever has to wait for it (going to the background).
    public var pendingWrite: Task<Void, Never>? { io }

    /// Unpaired: nothing on screen, nothing kept.
    public func clear(_ cache: URL?) {
        tasks = []
        suggestions = []
        known = false
        keptNote = nil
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

/// One section of the "For you" list: its tasks, in order.
public struct TaskZoneGroup: Identifiable, Equatable, Sendable {
    public let attention: TaskAttention
    public let tasks: [TaskInfo]
    public var id: TaskAttention { attention }
}

/// The list (the "For you" tab, the desktop's page): what needs the person
/// now, what is set aside, what is done. Where each task goes is the server's `attention`; only the order is here.
public enum TaskInbox {
    /// The tab's three filters.
    public enum Filter: String, CaseIterable, Identifiable, Sendable {
        case waiting, parked, done
        public var id: String { rawValue }
    }

    /// The sections of "For you", top to bottom.
    public static let waitingZones: [TaskAttention] = [.blocked, .yours, .news]
    /// How many suggestions show before a row offers the rest.
    public static let suggestionsShown = 3

    /// "For you": the sections that have tasks, in order.
    public static func waiting(_ tasks: [TaskInfo]) -> [TaskZoneGroup] {
        waitingZones.compactMap { zone in
            let inZone = tasks.filter { $0.attention == zone }.sorted(by: before)
            return inZone.isEmpty ? nil : TaskZoneGroup(attention: zone, tasks: inZone)
        }
    }

    /// The tasks at work right now (one row at the top of "For you", opened on a tap).
    public static func running(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { $0.attention == .running }.sorted(by: before)
    }

    public static func parked(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter { $0.attention == .parked }.sorted(by: before)
    }

    /// Done, the most recently finished first.
    public static func done(_ tasks: [TaskInfo]) -> [TaskInfo] {
        tasks.filter(\.isDone).sorted { a, b in
            let (doneA, doneB) = (a.doneAt ?? a.updatedAt, b.doneAt ?? b.updatedAt)
            return doneA != doneB ? doneA > doneB : a.id < b.id
        }
    }

    /// What the tab's red badge counts: only what has stopped on the person (a question, an error). Something that is
    /// their turn can wait for them to come by; a red badge for it would always be on.
    public static func badgeCount(_ tasks: [TaskInfo]) -> Int {
        tasks.count { $0.attention == .blocked }
    }

    /// What the app icon's badge counts (the same number the host puts in its pushes and the desktop on its Dock): the
    /// person's Gooko and assistants with something unread, plus the tasks stopped on them. A session's news is its
    /// task's, so an unread session does not count by itself.
    public static func iconBadgeCount(conversations: [ConversationInfo], tasks: [TaskInfo]) -> Int {
        let unreadChats = conversations.count { conversation in
            (conversation.kind == "main" || conversation.kind == "assistant") && conversation.unread
                && conversation.setup != "archived"
        }
        return unreadChats + badgeCount(tasks)
    }

    /// Inside one place: high priority first, then what moved last (it is what the person last heard about).
    public static func before(_ a: TaskInfo, _ b: TaskInfo) -> Bool {
        let (highA, highB) = (a.priority == "high", b.priority == "high")
        if highA != highB { return highA }
        if a.updatedAt != b.updatedAt { return a.updatedAt > b.updatedAt }
        return a.id < b.id
    }
}

/// The map (Home and its project pages, the desktop's sidebar): every open task in its project, in a place that does
/// not move as it changes; only its mark does.
public enum TaskMap {
    /// The page of tasks in no project (or in one that is gone); not a project id (those are directory names).
    public static let noProjectId = ":none"

    /// The order of a project's tasks, and which one a project row speaks for: what has stopped on the person, their
    /// turn, news, work under way, the rest. Set aside ones are collected at the end; done ones are not on the map.
    public static let zoneOrder: [TaskAttention] = [.blocked, .yours, .news, .running, .quiet]

    /// A project's open tasks that are not set aside, in the map's order.
    public static func ordered(_ tasks: [TaskInfo]) -> [TaskInfo] {
        zoneOrder.flatMap { zone in tasks.filter { $0.attention == zone }.sorted(by: TaskInbox.before) }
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

    public static func isoDay(_ date: Date, timeZone: TimeZone = .current) -> String {
        let comps = gregorianCalendar(timeZone: timeZone).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", comps.year ?? 0, comps.month ?? 0, comps.day ?? 0)
    }

    public static func parseDay(_ raw: String, timeZone: TimeZone = .current) -> Date? {
        let parts = raw.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, (1...12).contains(parts[1]), (1...31).contains(parts[2]) else { return nil }
        let cal = gregorianCalendar(timeZone: timeZone)
        guard let date = cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else {
            return nil
        }
        // Reject overflow dates like 2026-02-31 by round-tripping.
        return isoDay(date, timeZone: timeZone) == raw ? date : nil
    }

    public static func offsetDay(_ days: Int, from now: Date = Date(), timeZone: TimeZone = .current) -> String {
        let cal = gregorianCalendar(timeZone: timeZone)
        return isoDay(cal.date(byAdding: .day, value: days, to: now) ?? now, timeZone: timeZone)
    }

    public static func nextMonday(from now: Date = Date(), timeZone: TimeZone = .current) -> String {
        let cal = gregorianCalendar(timeZone: timeZone)
        let weekday = cal.component(.weekday, from: now)
        let delta = (9 - weekday) % 7
        return offsetDay(delta == 0 ? 7 : delta, from: now, timeZone: timeZone)
    }
}
