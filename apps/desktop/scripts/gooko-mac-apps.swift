// Reminders, Calendar and Shortcuts on this Mac, for the Gooko server (src/mac-apps/helper.ts): one operation per run,
// its input as JSON on stdin and its answer as JSON on stdout. Embedded at
// Gooko.app/Contents/Helpers/Gooko Server.app/Contents/MacOS/gooko-mac-apps, beside the launcher: macOS holds the
// server's bundle responsible for it, so the permission prompts and System Settings say Gooko, with the words of that
// bundle's Info.plist, and its signature carries the entitlements for them (apps/desktop/scripts/package.mjs).
//
// What may be deleted or run, and who is asked first, is the server's to decide (src/mac-apps/dialog.ts).
import AppKit
import CoreServices
import EventKit
import Foundation

struct Failure: Error {
    let code: String
    let message: String
}

enum AppName: String, Codable {
    case reminders
    case calendar
    case shortcuts

    /// What macOS lets Gooko do with this app; asks for nothing.
    func access() async throws -> String {
        switch self {
        case .reminders: storeAccess(.reminder)
        case .calendar: storeAccess(.event)
        case .shortcuts: try await shortcutsAccess(asking: false)
        }
    }

    /// Has macOS ask and waits for the person's answer; a second time macOS answers by itself.
    func ask() async throws {
        switch self {
        case .reminders: _ = try await store.requestFullAccessToReminders()
        case .calendar: _ = try await store.requestFullAccessToEvents()
        case .shortcuts: _ = try await shortcutsAccess(asking: true)
        }
    }
}

func storeAccess(_ entity: EKEntityType) -> String {
    switch EKEventStore.authorizationStatus(for: entity) {
    case .fullAccess: "granted"
    case .notDetermined: "undecided"
    case .restricted: "restricted"
    default: "denied"
    }
}

/// A day (`day`, `YYYY-MM-DD`), or a moment (`at`, seconds since 1970) as the clock of `zone` shows it.
struct When: Codable {
    var day: String?
    var at: Double?
    var zone: String?

    var timeZone: TimeZone { zone.flatMap(TimeZone.init(identifier:)) ?? .current }

    /// Midnight on this Mac for a day: EventKit keeps a whole-day event in the Mac's own time zone.
    func date() throws -> Date {
        if let at { return Date(timeIntervalSince1970: at) }
        guard let date = Calendar.current.date(from: try components()) else {
            throw Failure(code: "bad_input", message: "not a date")
        }
        return date
    }

    func components() throws -> DateComponents {
        if let at {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            var parts = calendar.dateComponents(
                [.year, .month, .day, .hour, .minute], from: Date(timeIntervalSince1970: at))
            parts.calendar = calendar
            parts.timeZone = timeZone
            return parts
        }
        let numbers = (day ?? "").split(separator: "-").compactMap { Int($0) }
        guard numbers.count == 3 else { throw Failure(code: "bad_input", message: "not a date") }
        return DateComponents(
            calendar: Calendar(identifier: .gregorian), year: numbers[0], month: numbers[1], day: numbers[2])
    }

    static func dayText(_ date: Date) -> String {
        let parts = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: date)
        return dayText(parts)
    }

    static func dayText(_ parts: DateComponents) -> String {
        String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}

struct Input: Codable {
    var app: AppName?
    var id: String?
    var ids: [String]?
    /// A list of reminders or a calendar, by the name `places` gives it.
    var place: String?
    var query: String?
    var from: Double?
    var to: Double?
    var limit: Int?
    var completed: Bool?
    var title: String?
    var notes: String?
    var location: String?
    /// A reminder's due date; `noDue` takes it away.
    var due: When?
    var noDue: Bool?
    var start: When?
    var end: When?
    /// 0 none, 1 high, 5 medium, 9 low.
    var priority: Int?
    /// daily, weekly, monthly, yearly or none.
    var `repeat`: String?
    /// Minutes before the start; negative: no alert.
    var alertMinutes: Int?
    /// A repeating event: this one and all that follow, not only this one.
    var following: Bool?
    /// What a shortcut is given.
    var text: String?
}

struct Place: Codable {
    let name: String
    let writable: Bool
    let isDefault: Bool
}

struct ReminderInfo: Codable {
    let id: String
    let title: String
    let list: String
    let completed: Bool
    var completedAt: Double?
    var due: When?
    var priority: Int?
    var notes: String?
    let repeats: Bool
}

struct EventInfo: Codable {
    let id: String
    let title: String
    let calendar: String
    let start: When
    let end: When
    var location: String?
    var notes: String?
    let attendees: [String]
    let repeats: Bool
    let writable: Bool
}

struct ShortcutInfo: Codable {
    let id: String
    let name: String
    let takesInput: Bool
}

struct Output: Codable {
    var access: String?
    var places: [Place]?
    var reminders: [ReminderInfo]?
    var events: [EventInfo]?
    var shortcuts: [ShortcutInfo]?
    /// What a shortcut gave back; `unreadable` when that is not text (a picture, say).
    var result: String?
    var unreadable: Bool?
    /// Found, before `limit`.
    var total: Int?
}

struct Answer: Codable {
    let ok: Bool
    var data: Output?
    var code: String?
    var message: String?
}

let store = EKEventStore()

func text(_ value: String?) -> String? {
    guard let value, !value.isEmpty else { return nil }
    return value
}

// MARK: Lists and calendars

func places(_ entity: EKEntityType) -> [EKCalendar] { store.calendars(for: entity) }

/// Its title; with its account when another has the same title.
func name(of place: EKCalendar, among all: [EKCalendar]) -> String {
    let twins = all.filter { $0.title.caseInsensitiveCompare(place.title) == .orderedSame }
    return twins.count > 1 ? "\(place.title) (\(place.source?.title ?? "?"))" : place.title
}

func defaultPlace(_ entity: EKEntityType) -> EKCalendar? {
    entity == .reminder ? store.defaultCalendarForNewReminders() : store.defaultCalendarForNewEvents
}

func describePlaces(_ entity: EKEntityType) -> [Place] {
    let all = places(entity)
    let first = defaultPlace(entity)?.calendarIdentifier
    return all.map {
        Place(
            name: name(of: $0, among: all), writable: $0.allowsContentModifications,
            isDefault: $0.calendarIdentifier == first)
    }
}

func findPlace(_ wanted: String, _ entity: EKEntityType) throws -> EKCalendar {
    let all = places(entity)
    let same = { (text: String) in text.caseInsensitiveCompare(wanted) == .orderedSame }
    if let exact = all.first(where: { same(name(of: $0, among: all)) }) { return exact }
    let known = all.map { name(of: $0, among: all) }.joined(separator: ", ")
    throw Failure(code: "no_such_place", message: "no “\(wanted)”; there are: \(known)")
}

func placeToWrite(_ wanted: String?, _ entity: EKEntityType) throws -> EKCalendar {
    guard let place = try wanted.map({ try findPlace($0, entity) }) ?? defaultPlace(entity) else {
        throw Failure(code: "no_such_place", message: "this Mac has none to add to")
    }
    guard place.allowsContentModifications else {
        throw Failure(code: "read_only", message: "“\(place.title)” is read-only")
    }
    return place
}

func rule(_ name: String) throws -> [EKRecurrenceRule]? {
    let frequency: EKRecurrenceFrequency
    switch name {
    case "none": return nil
    case "daily": frequency = .daily
    case "weekly": frequency = .weekly
    case "monthly": frequency = .monthly
    case "yearly": frequency = .yearly
    default: throw Failure(code: "bad_input", message: "unknown repeat")
    }
    return [EKRecurrenceRule(recurrenceWith: frequency, interval: 1, end: nil)]
}

// MARK: Reminders

func describe(_ reminder: EKReminder, _ all: [EKCalendar]) -> ReminderInfo {
    var due: When?
    if let parts = reminder.dueDateComponents {
        if parts.hour == nil {
            due = When(day: When.dayText(parts))
        } else {
            // Without a zone of its own it follows the Mac's.
            let date = (parts.calendar ?? Calendar(identifier: .gregorian)).date(from: parts)
            due = date.map { When(at: $0.timeIntervalSince1970) }
        }
    }
    return ReminderInfo(
        id: reminder.calendarItemIdentifier, title: reminder.title ?? "",
        list: reminder.calendar.map { name(of: $0, among: all) } ?? "",
        completed: reminder.isCompleted, completedAt: reminder.completionDate?.timeIntervalSince1970, due: due,
        priority: reminder.priority == 0 ? nil : reminder.priority, notes: text(reminder.notes),
        repeats: reminder.hasRecurrenceRules)
}

func matches(_ query: String?, _ texts: [String?]) -> Bool {
    guard let query else { return true }
    return texts.contains { $0?.localizedCaseInsensitiveContains(query) == true }
}

func listReminders(_ input: Input) async throws -> Output {
    let from = input.from.map { Date(timeIntervalSince1970: $0) }
    let to = input.to.map { Date(timeIntervalSince1970: $0) }
    let lists = try input.place.map { [try findPlace($0, .reminder)] }
    let done = input.completed == true
    let predicate =
        done
        ? store.predicateForCompletedReminders(withCompletionDateStarting: from, ending: to, calendars: lists)
        : store.predicateForIncompleteReminders(withDueDateStarting: from, ending: to, calendars: lists)
    let all = places(.reminder)
    // The latest done first; what is due soonest first, a day before its hours, and what has no date last.
    let key = { (item: EKReminder) -> Double in
        if done { return -(item.completionDate?.timeIntervalSince1970 ?? 0) }
        guard let due = item.dueDateComponents else { return .infinity }
        return (due.calendar ?? Calendar(identifier: .gregorian)).date(from: due)?.timeIntervalSince1970 ?? .infinity
    }
    return await withCheckedContinuation { continuation in
        _ = store.fetchReminders(matching: predicate) { reminders in
            let kept = (reminders ?? []).filter { matches(input.query, [$0.title, $0.notes]) }
            let first = kept.map { (key($0), $0) }.sorted { $0.0 < $1.0 }.prefix(input.limit ?? 50)
            continuation.resume(
                returning: Output(
                    places: describePlaces(.reminder), reminders: first.map { describe($0.1, all) }, total: kept.count)
            )
        }
    }
}

func findReminder(_ id: String) throws -> EKReminder {
    guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else {
        throw Failure(code: "not_found", message: "no reminder with id \(id)")
    }
    return reminder
}

func saveReminder(_ input: Input) throws -> Output {
    let reminder = try input.id.map(findReminder) ?? EKReminder(eventStore: store)
    if input.id == nil || input.place != nil { reminder.calendar = try placeToWrite(input.place, .reminder) }
    if let title = input.title { reminder.title = title }
    if let notes = input.notes { reminder.notes = text(notes) }
    if let priority = input.priority { reminder.priority = priority }
    if input.due != nil || input.noDue == true {
        // Reminders notifies at an alarm, not at the due time by itself; the alarm of the time it had goes with that time.
        let before = try describe(reminder, []).due?.date()
        for alarm in reminder.alarms ?? [] where alarm.absoluteDate != nil && alarm.absoluteDate == before {
            reminder.removeAlarm(alarm)
        }
        reminder.dueDateComponents = try input.due?.components()
        if let due = input.due, due.at != nil { reminder.addAlarm(EKAlarm(absoluteDate: try due.date())) }
    }
    if let name = input.repeat { reminder.recurrenceRules = try rule(name) }
    if let completed = input.completed { reminder.isCompleted = completed }
    try store.save(reminder, commit: true)
    return Output(reminders: [describe(reminder, places(.reminder))])
}

/// All of them or none.
func deleteReminders(_ input: Input) throws -> Output {
    let targets = try (input.ids ?? []).map(findReminder)
    for reminder in targets { try store.remove(reminder, commit: false) }
    try store.commit()
    return Output()
}

// MARK: Events

/// Between an event's own identifier, which every repeat of it shares, and when this repeat starts.
let repeatMark = "#at="

func describe(_ event: EKEvent, _ all: [EKCalendar]) -> EventInfo {
    let repeats = event.hasRecurrenceRules || event.isDetached
    let own = event.eventIdentifier ?? event.calendarItemIdentifier
    let moment = { (date: Date) in event.isAllDay ? When(day: When.dayText(date)) : When(at: date.timeIntervalSince1970)
    }
    let people = (event.attendees ?? []).map { person in
        text(person.name) ?? person.url.absoluteString.replacingOccurrences(of: "mailto:", with: "")
    }
    return EventInfo(
        id: repeats ? "\(own)\(repeatMark)\(Int(event.startDate.timeIntervalSince1970))" : own,
        title: event.title ?? "",
        calendar: event.calendar.map { name(of: $0, among: all) } ?? "", start: moment(event.startDate),
        end: moment(event.endDate),
        location: text(event.location), notes: text(event.notes), attendees: people, repeats: repeats,
        writable: event.calendar?.allowsContentModifications ?? true)
}

func events(from: Date, to: Date, in calendars: [EKCalendar]?) -> [EKEvent] {
    store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: calendars))
}

func listEvents(_ input: Input) throws -> Output {
    guard let from = input.from, let to = input.to else {
        throw Failure(code: "bad_input", message: "from and to are required")
    }
    let calendars = try input.place.map { [try findPlace($0, .event)] }
    let found = events(from: Date(timeIntervalSince1970: from), to: Date(timeIntervalSince1970: to), in: calendars)
        .filter { matches(input.query, [$0.title, $0.location, $0.notes]) }
        .sorted { $0.startDate < $1.startDate }
    let all = places(.event)
    return Output(
        places: describePlaces(.event), events: found.prefix(input.limit ?? 50).map { describe($0, all) },
        total: found.count)
}

func findEvent(_ id: String?) throws -> EKEvent {
    let missing = Failure(code: "not_found", message: "no event with id \(id ?? "")")
    guard let id else { throw missing }
    guard let mark = id.range(of: repeatMark, options: .backwards), let seconds = Double(id[mark.upperBound...]) else {
        guard let event = store.event(withIdentifier: id) else { throw missing }
        return event
    }
    let own = String(id[..<mark.lowerBound])
    let start = Date(timeIntervalSince1970: seconds)
    // The predicate finds what overlaps the window, so an event before it that is still going on comes too.
    let near = events(from: start.addingTimeInterval(-1), to: start.addingTimeInterval(60), in: nil)
    guard
        let event = near.first(where: {
            $0.eventIdentifier == own && Int($0.startDate.timeIntervalSince1970) == Int(seconds)
        })
    else { throw missing }
    return event
}

func getEvent(_ input: Input) throws -> Output {
    Output(events: [describe(try findEvent(input.id), places(.event))])
}

func saveEvent(_ input: Input) throws -> Output {
    let event = try input.id.map { try findEvent($0) } ?? EKEvent(eventStore: store)
    if input.id == nil || input.place != nil { event.calendar = try placeToWrite(input.place, .event) }
    if let title = input.title { event.title = title }
    if let notes = input.notes { event.notes = text(notes) }
    if let location = input.location { event.location = text(location) }
    if let start = input.start {
        // Moved, it keeps its length; a new one, or one that becomes a whole day or stops being one, has none to keep.
        let wholeDay = start.day != nil
        let length =
            input.id != nil && event.isAllDay == wholeDay
            ? event.endDate.timeIntervalSince(event.startDate) : wholeDay ? 0 : 3600
        event.isAllDay = wholeDay
        if start.at != nil { event.timeZone = start.timeZone }
        event.startDate = try start.date()
        event.endDate = event.startDate.addingTimeInterval(length)
    }
    if let end = input.end { event.endDate = try end.date() }
    if let minutes = input.alertMinutes {
        event.alarms = minutes < 0 ? nil : [EKAlarm(relativeOffset: Double(-60 * minutes))]
    }
    // How an event repeats is of all that follow, not of one of them.
    if let name = input.repeat { event.recurrenceRules = try rule(name) }
    try store.save(
        event, span: input.following == true || (input.id != nil && input.repeat != nil) ? .futureEvents : .thisEvent,
        commit: true)
    return Output(events: [describe(event, places(.event))])
}

func deleteEvent(_ input: Input) throws -> Output {
    try store.remove(try findEvent(input.id), span: input.following == true ? .futureEvents : .thisEvent, commit: true)
    return Output()
}

// MARK: Shortcuts

/// The faceless app that runs shortcuts without opening Shortcuts. It is reached with Apple events, which macOS allows
/// per app (Automation in Privacy & Security).
let shortcutsRunner = "com.apple.shortcuts.events"

func shortcutsAccess(asking: Bool) async throws -> String {
    guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: shortcutsRunner) else {
        throw Failure(code: "failed", message: "this Mac has no Shortcuts")
    }
    // macOS says what it allows only about an app that runs.
    let quietly = NSWorkspace.OpenConfiguration()
    quietly.activates = false
    quietly.addsToRecentItems = false
    _ = try await NSWorkspace.shared.openApplication(at: app, configuration: quietly)
    let target = NSAppleEventDescriptor(bundleIdentifier: shortcutsRunner)
    let status = AEDeterminePermissionToAutomateTarget(target.aeDesc, typeWildCard, typeWildCard, asking)
    switch Int(status) {
    case 0: return "granted"
    case errAEEventNotPermitted: return "denied"
    case errAEEventWouldRequireUserConsent: return "undecided"
    default: throw Failure(code: "failed", message: "macOS did not say whether Shortcuts may be used (\(status))")
    }
}

/// Seconds a shortcut may take. The server waits a little longer (`RUN_MS` in src/mac-apps/helper.ts).
let runSeconds = 290

/// What a shortcut is named and given arrives as arguments of these handlers, never inside the script.
let shortcutsScript = """
    on listed()
        tell application id "\(shortcutsRunner)"
            return {id of every shortcut, name of every shortcut, accepts input of every shortcut}
        end tell
    end listed

    on ran(given)
        with timeout of \(runSeconds) seconds
            tell application id "\(shortcutsRunner)"
                if (count of given) is 1 then return run shortcut id (item 1 of given)
                return run shortcut id (item 1 of given) with input (item 2 of given)
            end tell
        end timeout
    end ran
    """

/// A four-letter code of Apple events, as a number.
func code(_ letters: String) -> FourCharCode { letters.utf8.reduce(0) { $0 << 8 | FourCharCode($1) } }

/// Calls a handler of `shortcutsScript`; AppleScript runs on the main thread only.
@MainActor
func callScript(_ handler: String, _ arguments: [NSAppleEventDescriptor] = []) throws -> NSAppleEventDescriptor {
    let list = NSAppleEventDescriptor.list()
    for (index, argument) in arguments.enumerated() { list.insert(argument, at: index + 1) }
    let event = NSAppleEventDescriptor(
        eventClass: code("ascr"), eventID: code("psbr"), targetDescriptor: nil, returnID: -1, transactionID: 0)
    event.setDescriptor(NSAppleEventDescriptor(string: handler), forKeyword: code("snam"))
    event.setDescriptor(list, forKeyword: code("----"))
    guard let script = NSAppleScript(source: shortcutsScript) else {
        throw Failure(code: "failed", message: "no script")
    }
    var problem: NSDictionary?
    let result = script.executeAppleEvent(event, error: &problem)
    guard let problem else { return result }
    let message = problem[NSAppleScript.errorMessage] as? String ?? "Shortcuts failed"
    switch problem[NSAppleScript.errorNumber] as? Int {
    case errAEEventNotPermitted: throw Failure(code: "not_allowed", message: "denied")
    case errAETimeout:
        throw Failure(
            code: "timed_out", message: "it did not finish within \(runSeconds) seconds and may still be running")
    case userCanceledErr: throw Failure(code: "cancelled", message: "it was cancelled on the Mac")
    default: throw Failure(code: "failed", message: message)
    }
}

@MainActor
func listShortcuts() throws -> Output {
    let columns = try callScript("listed")
    guard let ids = columns.atIndex(1), let names = columns.atIndex(2), let inputs = columns.atIndex(3) else {
        throw Failure(code: "failed", message: "Shortcuts gave no list")
    }
    let found = (0..<ids.numberOfItems).compactMap { index -> ShortcutInfo? in
        guard let id = ids.atIndex(index + 1)?.stringValue, let name = names.atIndex(index + 1)?.stringValue else {
            return nil
        }
        return ShortcutInfo(id: id, name: name, takesInput: inputs.atIndex(index + 1)?.booleanValue ?? false)
    }
    return Output(shortcuts: found)
}

/// As text: a list line by line, a file as its path; nil for anything else.
func readable(_ value: NSAppleEventDescriptor) -> String? {
    switch value.descriptorType {
    case code("list"):
        let lines = (0..<value.numberOfItems).map { value.atIndex($0 + 1).flatMap(readable) }
        return lines.contains(nil) ? nil : lines.compactMap { $0 }.joined(separator: "\n")
    case code("furl"), code("alis"), code("bmrk"): return value.fileURLValue?.path
    default: return value.stringValue
    }
}

@MainActor
func runShortcut(_ input: Input) throws -> Output {
    guard let id = input.id else { throw Failure(code: "bad_input", message: "id is required") }
    let given = NSAppleEventDescriptor.list()
    for (index, text) in ([id, input.text].compactMap { $0 }).enumerated() {
        given.insert(NSAppleEventDescriptor(string: text), at: index + 1)
    }
    let result = try callScript("ran", [given])
    // Nothing at all, or AppleScript's `missing value`.
    if [code("null"), code("type")].contains(result.descriptorType) { return Output() }
    let text = readable(result)
    return Output(result: text, unreadable: text == nil ? true : nil)
}

// MARK: One operation

func need(_ app: AppName) async throws {
    let access = try await app.access()
    guard access == "granted" else { throw Failure(code: "not_allowed", message: access) }
}

func run(_ operation: String, _ input: Input) async throws -> Output {
    switch operation {
    case "access":
        guard let app = input.app else { throw Failure(code: "bad_input", message: "app is required") }
        return Output(access: try await app.access())
    case "ask":
        guard let app = input.app else { throw Failure(code: "bad_input", message: "app is required") }
        try await app.ask()
        return Output()
    case "list-reminders":
        try await need(.reminders)
        return try await listReminders(input)
    case "get-reminders":
        try await need(.reminders)
        let all = places(.reminder)
        return Output(reminders: try (input.ids ?? []).map { describe(try findReminder($0), all) })
    case "save-reminder":
        try await need(.reminders)
        return try saveReminder(input)
    case "delete-reminders":
        try await need(.reminders)
        return try deleteReminders(input)
    case "list-events":
        try await need(.calendar)
        return try listEvents(input)
    case "get-event":
        try await need(.calendar)
        return try getEvent(input)
    case "save-event":
        try await need(.calendar)
        return try saveEvent(input)
    case "delete-event":
        try await need(.calendar)
        return try deleteEvent(input)
    case "list-shortcuts":
        try await need(.shortcuts)
        return try await listShortcuts()
    case "run-shortcut":
        try await need(.shortcuts)
        return try await runShortcut(input)
    default: throw Failure(code: "bad_input", message: "unknown operation \(operation)")
    }
}

@main
struct GookoMacApps {
    static func main() async {
        var answer: Answer
        do {
            let given = FileHandle.standardInput.readDataToEndOfFile()
            let input = given.isEmpty ? Input() : try JSONDecoder().decode(Input.self, from: given)
            answer = Answer(ok: true, data: try await run(CommandLine.arguments.dropFirst().first ?? "", input))
        } catch let failure as Failure {
            answer = Answer(ok: false, code: failure.code, message: failure.message)
        } catch {
            answer = Answer(ok: false, code: "failed", message: error.localizedDescription)
        }
        FileHandle.standardOutput.write((try? JSONEncoder().encode(answer)) ?? Data())
    }
}
