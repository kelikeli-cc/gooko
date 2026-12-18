import Foundation
import Testing

@testable import Gooko

@Suite("Tasks")
struct TaskTests {
    private func task(
        _ id: String, _ attention: TaskAttention, _ reason: TaskReason? = nil, list: String = "main_u1",
        activity: String? = nil, priority: String = "medium", dueOn: String? = nil, updatedAt: Double = 0,
        doneAt: Double? = nil, project: String? = nil, sessionId: String? = nil, line: String? = nil
    ) -> TaskInfo {
        TaskInfo(
            id: id, userId: "u1", list: list, title: id, owner: reason == .mine ? "person" : "assistant",
            attention: attention, reason: reason ?? Self.reason(of: attention), line: line, activity: activity,
            sessionId: sessionId, project: project, dueOn: dueOn, priority: priority, doneAt: doneAt, createdAt: 0,
            updatedAt: updatedAt)
    }

    /// A reason the server could give for each place (the tests below set another where it matters).
    private static func reason(of attention: TaskAttention) -> TaskReason {
        switch attention {
        case .blocked: .question
        case .yours: .todo
        case .news: .reply
        case .running: .running
        case .parked: .parked
        case .quiet: .idle
        case .done: .done
        }
    }

    private func session(
        _ id: String, project: String? = nil, updatedAt: Double = 0, unread: Bool = false, kind: String = "session",
        setup: String = "ready"
    ) -> ConversationInfo {
        ConversationInfo(
            id: id, kind: kind, title: id, cwd: "/tmp", project: project, branch: nil, origin: "gooko", setup: setup,
            setupStage: nil, error: nil, running: false, createdAt: 0, extraDirs: [], workspaces: nil, model: nil,
            unread: unread, unsentMessage: nil, updatedAt: updatedAt, preview: nil, lastClientDeviceId: nil, pr: nil)
    }

    @Test("For you lists three places in order, stopped on the person first; a place with nothing is not there")
    func sections() {
        let tasks = TaskAttention.allCases.map { task($0.rawValue, $0) }
        let groups = TaskInbox.waiting(tasks)
        #expect(groups.map(\.attention) == [.blocked, .yours, .news])
        #expect(groups.map { $0.tasks.map(\.id) } == [["blocked"], ["yours"], ["news"]])
        #expect(TaskInbox.waiting([task("a", .news)]).map(\.attention) == [.news])
        #expect(TaskInbox.waiting([task("r", .running), task("p", .parked), task("d", .done)]).isEmpty)
        #expect(TaskInbox.waiting([]).isEmpty)
    }

    @Test("Inside a place: high priority first, then what moved last; done ones by when they were finished")
    func order() {
        let yours = [
            task("old", .yours, updatedAt: 1),
            task("urgent", .yours, priority: "high", updatedAt: 0),
            task("fresh", .yours, updatedAt: 5),
            task("low", .yours, priority: "low", updatedAt: 9),
        ]
        // Low priority is not pushed down: only high is lifted.
        #expect(TaskInbox.waiting(yours).first?.tasks.map(\.id) == ["urgent", "low", "fresh", "old"])
        // Same time, same priority: by id, so the order never flickers.
        #expect(TaskInbox.parked([task("b", .parked), task("a", .parked)]).map(\.id) == ["a", "b"])

        let done = [
            task("old", .done, priority: "high", updatedAt: 99, doneAt: 10),
            task("fresh", .done, doneAt: 20),
            task("undated", .done, updatedAt: 15),
        ]
        #expect(TaskInbox.done(done).map(\.id) == ["fresh", "undated", "old"])
    }

    @Test("The list keeps what runs, what is set aside and what is done out of For you; done is off the map")
    func homeGroups() {
        let tasks = [
            task("run", .running, project: "app", sessionId: "s-run"),
            task("checks", .running, activity: "checks", updatedAt: 4, project: "app"),
            task("ask", .blocked, project: "site", sessionId: "s-ask"),
            task("err", .blocked, .failed, project: "app", sessionId: "s-err"),
            task("held", .parked, list: "assistant_ops"),
            task("mine", .quiet, .mine),
            task("done", .done, project: "app", sessionId: "s-done"),
        ]
        #expect(TaskInbox.waiting(tasks).map(\.attention) == [.blocked])
        #expect(TaskInbox.waiting(tasks).first?.tasks.map(\.id) == ["ask", "err"])
        #expect(TaskInbox.running(tasks).map(\.id) == ["checks", "run"])
        #expect(TaskInbox.parked(tasks).map(\.id) == ["held"])
        #expect(TaskInbox.done(tasks).map(\.id) == ["done"])
        // The map shows every open task but the set-aside ones in its zone order, and no done one.
        #expect(TaskMap.ordered(tasks).map(\.id) == ["ask", "err", "checks", "run", "mine"])
        // The tab's badge: the question and the error.
        #expect(TaskInbox.badgeCount(tasks) == 2)
    }

    @Test(
        "Home's projects: the most recently active first, empty ones by name, what is in none last, and a session opened from outside under its own"
    )
    func homeProjects() {
        let projects = [
            (id: "web", title: "website"), (id: "app", title: "App"), (id: "docs", title: "Docs"),
            (id: "blog", title: "Blog"),
        ]
        let tasks = [
            task("run", .running, project: "app", sessionId: "s-run"),
            task("ask", .blocked, updatedAt: 5, project: "app", sessionId: "s-ask"),
            task("news", .news, updatedAt: 2, project: "app", sessionId: "s-news"),
            task("later", .parked, updatedAt: 9, project: "app"),
            task("loose", .quiet, .mine),
            task("gone", .quiet, project: "deleted"),
            task("fin", .done, updatedAt: 50, project: "web", sessionId: "s-fin"),
        ]
        let conversations = [
            session("s-run", project: "app"), session("s-ask", project: "app", unread: true),
            session("s-news", project: "app", unread: true), session("s-fin", project: "web", unread: true),
            session("stray", project: nil),
        ]
        let items = HomeProjectItem.build(
            projects: projects, tasks: tasks, conversations: conversations, noProjectTitle: "No project")
        // The most recently active first, whatever the order they came in (a done task does not count); empty
        // projects are listed too, after them by name; "No project" last.
        #expect(items.map(\.id) == ["app", "blog", "docs", "web", TaskMap.noProjectId])
        #expect(items[0].tasks.map(\.id) == ["ask", "news", "run"])
        #expect(items[0].parked.map(\.id) == ["later"])
        #expect(items[0].lead?.id == "ask")
        #expect(items[0].updatedAt == 9)
        #expect(items[0].unreadSessionIds == ["s-ask", "s-news"])
        #expect(items[1].count == 0 && items[2].count == 0 && items[3].count == 0)
        // A finished task's session is not the map's: nothing unread is counted for it.
        #expect(items[3].unreadSessionIds.isEmpty)
        #expect(items[4].tasks.map(\.id) == ["gone", "loose"])
        #expect(!items[4].isProject)
        // Nothing in no project: no such row.
        let tidy = HomeProjectItem.build(
            projects: projects, tasks: Array(tasks.prefix(4)), conversations: conversations,
            noProjectTitle: "No project")
        #expect(tidy.map(\.id) == ["app", "blog", "docs", "web"])
        // All of it set aside: no task to speak for, but the project still holds it.
        let resting = HomeProjectItem.build(
            projects: projects, tasks: [task("p", .parked, updatedAt: 3, project: "docs")], conversations: [],
            noProjectTitle: "No project")
        #expect(resting.map(\.id) == ["docs", "app", "blog", "web"])
        #expect(resting[0].lead == nil && resting[0].count == 1)

        #expect(
            HomeRoute.home(for: "s-run", project: "app", isSession: true, projects: ["app"]) == [
                .project("app"), .conversation("s-run"),
            ])
        #expect(
            HomeRoute.home(for: "stray", project: "deleted", isSession: true, projects: ["app"]) == [
                .project(TaskMap.noProjectId), .conversation("stray"),
            ])
        #expect(
            HomeRoute.home(for: "main_u1", project: nil, isSession: false, projects: ["app"]) == [
                .conversation("main_u1")
            ])
    }

    @Test("A project's page: stopped on the person, their turn, news, running, the rest; set aside ones apart")
    func projectPage() {
        let tasks = [
            task("q", .quiet, updatedAt: 9),
            task("n", .news, updatedAt: 8),
            task("r", .running, updatedAt: 1),
            task("y", .yours, updatedAt: 3),
            task("y2", .yours, priority: "high", updatedAt: 0),
            task("b", .blocked, updatedAt: 2),
            task("p", .parked, updatedAt: 10),
            task("d", .done, updatedAt: 11),
        ]
        #expect(TaskMap.ordered(tasks).map(\.id) == ["b", "y2", "y", "n", "r", "q"])
        #expect(TaskMap.zoneOrder == [.blocked, .yours, .news, .running, .quiet])
        var filed = tasks
        for index in filed.indices { filed[index].project = "app" }
        let item = HomeProjectItem.build(
            projects: [(id: "app", title: "App")], tasks: filed, conversations: [], noProjectTitle: "No project")
        #expect(item.first?.tasks.map(\.id) == ["b", "y2", "y", "n", "r", "q"])
        #expect(item.first?.parked.map(\.id) == ["p"])
        #expect(item.first?.lead?.attention == .blocked)
        // News speaks for its project before running work does, however recent the running one is.
        #expect(TaskMap.ordered([task("r", .running, updatedAt: 9), task("n", .news)]).first?.id == "n")
    }

    @Test("A place or a reason from a newer server reads as quiet, not as a failure to read the list")
    func newerServerValues() throws {
        func decode(attention: String, reason: String) throws -> TaskInfo {
            let json = """
                {"id":"t","userId":"u1","list":"main_u1","title":"T","owner":"assistant","attention":"\(attention)",\
                "reason":"\(reason)","priority":"medium","createdAt":1,"updatedAt":1}
                """
            return try JSONDecoder().decode(TaskInfo.self, from: Data(json.utf8))
        }
        let unknown = try decode(attention: "someday", reason: "weird")
        #expect(unknown.attention == .quiet)
        #expect(unknown.reason == .idle)
        let known = try decode(attention: "quiet", reason: "no_session")
        #expect(known.reason == .noSession)
        // What the app keeps for the next launch reads back the same.
        let again = try JSONDecoder().decode(TaskInfo.self, from: JSONEncoder().encode(known))
        #expect(again == known)
        // A list from before this protocol (with `state`, no `attention`) is not read as tasks.
        let old =
            #"{"id":"t","userId":"u1","list":"l","title":"T","owner":"person","state":"up_next","priority":"low","createdAt":1,"updatedAt":1}"#
        #expect((try? JSONDecoder().decode(TaskInfo.self, from: Data(old.utf8))) == nil)
    }

    @Test("What is typed for a new task: its first line is the title, the rest says more")
    func titleAndSummary() {
        #expect(TaskText.titleAndSummary("  续签域名 \n").title == "续签域名")
        #expect(TaskText.titleAndSummary("续签域名").summary == nil)
        let two = TaskText.titleAndSummary("修登录\n\nSafari 上会循环重定向\n先看 cookie")
        #expect(two.title == "修登录")
        #expect(two.summary == "Safari 上会循环重定向\n先看 cookie")
        // A long single line stays whole in the summary; the title is its beginning.
        let long = String(repeating: "长", count: 150)
        let clipped = TaskText.titleAndSummary(long)
        #expect(clipped.title.count == 120)
        #expect(clipped.title.hasSuffix("…"))
        #expect(clipped.summary == long)
    }

    @Test("Later's times: 18:00 today, 9:00 tomorrow, 9:00 next Monday; no later today once it is evening")
    func parkTimes() throws {
        let utc = try #require(TimeZone(secondsFromGMT: 0))
        let cal = TaskDate.gregorianCalendar(timeZone: utc)
        func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
            cal.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute)) ?? .distantPast
        }
        // Thursday morning.
        let thursday = TaskParkTimes.at(at(17, 10), timeZone: utc)
        #expect(thursday.laterToday == at(17, 18))
        #expect(thursday.tomorrowMorning == at(18, 9))
        #expect(thursday.nextMonday == at(21, 9))
        // From an hour before 18:00 there is no "later today" left.
        #expect(TaskParkTimes.at(at(17, 16, 59), timeZone: utc).laterToday == at(17, 18))
        #expect(TaskParkTimes.at(at(17, 17), timeZone: utc).laterToday == nil)
        #expect(TaskParkTimes.at(at(17, 22), timeZone: utc).tomorrowMorning == at(18, 9))
        // Monday: next Monday is a week on; Sunday night: tomorrow morning and next Monday are the same.
        #expect(TaskParkTimes.at(at(21, 10), timeZone: utc).nextMonday == at(28, 9))
        let sunday = TaskParkTimes.at(at(20, 23), timeZone: utc)
        #expect(sunday.tomorrowMorning == at(21, 9))
        #expect(sunday.nextMonday == at(21, 9))
        // Sent as `task_park` takes it: milliseconds.
        #expect(TaskParkTimes.millis(Date(timeIntervalSince1970: 1_765_000_000.5)) == 1_765_000_000_500)
    }

    @Test("The board keeps what the host last sent, for the next launch, and forgets it when unpaired")
    @MainActor
    func boardCache() async throws {
        let cache = FileManager.default.temporaryDirectory.appendingPathComponent(
            "gooko-board-\(UUID().uuidString).tasks")
        defer { try? FileManager.default.removeItem(at: cache) }
        let board = TaskBoard()
        board.set([task("a", .parked, project: "app")], [], cache: cache)
        // The file is written off the main thread: wait for it.
        for _ in 0..<100 where !FileManager.default.fileExists(atPath: cache.path) {
            try await Task.sleep(for: .milliseconds(20))
        }
        let next = TaskBoard()
        next.restore(cache)
        #expect(next.tasks.map(\.id) == ["a"])
        #expect(next.tasks.first?.project == "app")
        #expect(next.tasks.first?.attention == .parked)
        // Until a host has said (or last time's list was read), "no tasks" would be a guess.
        #expect(TaskBoard().known == false)
        #expect(next.known)
        // What the host has said is not replaced by what was kept.
        let live = TaskBoard()
        live.set([task("b", .running)], [])
        live.restore(cache)
        #expect(live.tasks.map(\.id) == ["b"])
        board.clear(cache)
        for _ in 0..<100 where FileManager.default.fileExists(atPath: cache.path) {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(board.tasks.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: cache.path))
    }

    @Test("The tab's red badge counts only what has stopped on the person, never their turn or news")
    func badgeCount() {
        let tasks = [
            task("q", .blocked), task("f", .blocked, .failed, list: "assistant_u1_a1"), task("t", .yours),
            task("ready", .yours, .ready), task("woke", .yours, .woke), task("due", .yours, .due), task("n", .news),
            task("w", .running), task("p", .parked), task("i", .quiet), task("d", .done),
        ]
        #expect(TaskInbox.badgeCount(tasks) == 2)
        #expect(TaskInbox.badgeCount(tasks.filter { $0.attention != .blocked }) == 0)
        #expect(TaskInbox.badgeCount([]) == 0)
        // For you holds the rest that needs the person: their turn and news, every reason of them.
        #expect(TaskInbox.waiting(tasks).map { $0.tasks.count } == [2, 4, 1])
    }

    @Test("The app icon's badge: unread Gooko and assistants, plus tasks stopped on the person; never sessions")
    func iconBadgeCount() {
        let conversations = [
            session("main_u1", unread: true, kind: "main"),
            session("assistant_u1_a1", unread: true, kind: "assistant"),
            session("assistant_u1_a2", kind: "assistant"),
            session("assistant_u1_old", unread: true, kind: "assistant", setup: "archived"),
            session("s-news", unread: true), session("s-quiet"),
        ]
        let tasks = [
            task("q", .blocked), task("f", .blocked, .failed), task("t", .yours), task("n", .news),
            task("w", .running), task("p", .parked), task("i", .quiet), task("d", .done),
        ]
        #expect(TaskInbox.iconBadgeCount(conversations: conversations, tasks: tasks) == 4)
        #expect(TaskInbox.iconBadgeCount(conversations: conversations, tasks: []) == 2)
        #expect(TaskInbox.iconBadgeCount(conversations: [], tasks: tasks) == 2)
        // An unread session alone, or an archived assistant, adds nothing.
        #expect(TaskInbox.iconBadgeCount(conversations: Array(conversations.suffix(3)), tasks: []) == 0)
        #expect(TaskInbox.iconBadgeCount(conversations: [], tasks: []) == 0)
    }

    @Test("Keeps what the server's task samples say, with every field and with none")
    func samples() throws {
        struct Sample: Decodable {
            let name: String
            let message: JSONValue
        }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/protocol-samples.json")
        let all = try JSONDecoder().decode([Sample].self, from: Data(contentsOf: file))
        let sample = try #require(all.first { $0.name == "tasks" })
        guard
            case .tasks(let tasks, let suggestions) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(sample.message))
        else {
            Issue.record("not a tasks message")
            return
        }
        let full = try #require(tasks.first)
        #expect(full.attention == .parked)
        #expect(full.reason == .parked)
        #expect(full.line == "Look at the draft")
        #expect(full.activity == "checks")
        #expect(full.parkedBy == "session")
        #expect(full.parkedAt == 1_765_200_000_000)
        #expect(full.parkUntil == 1_765_800_000_000)
        #expect(full.parkNote == "Dana: the numbers in section 3")
        #expect(full.auto == true)
        #expect(full.sessionId == "s-1")
        #expect(full.dueOn == "2026-12-24")
        #expect(full.resources?.map(\.name) == ["#12 Report generator", "report.md"])
        #expect(full.resources?.first?.link != nil)
        let minimal = try #require(tasks.last)
        #expect(minimal.owner == "person")
        #expect(minimal.attention == .quiet)
        #expect(minimal.reason == .mine)
        #expect(minimal.line == nil)
        #expect(minimal.parkNote == nil)
        #expect(minimal.auto == nil)
        #expect(minimal.resources == nil)

        let welcome = try #require(all.first { $0.name == "welcome, everything set" })
        guard
            case .welcome(let payload) = try JSONDecoder().decode(
                ServerMessage.self, from: JSONEncoder().encode(welcome.message))
        else {
            Issue.record("not a welcome")
            return
        }
        #expect(payload.tasks?.map(\.id) == ["task_1", "task_2"])
        #expect(payload.tasks?.map(\.attention) == [.parked, .quiet])
        #expect(payload.suggestions?.map(\.id) == ["sug_1", "sug_2"])

        // Suggestions travel with the tasks: every field, and none but the ones a suggestion always has.
        let hung = try #require(suggestions.first)
        #expect(hung.title == "Review the retry change")
        #expect(hung.why == "Waiting since Monday")
        #expect(hung.plan?.contains("2. Run the tests") == true)
        #expect(hung.sourceApp == "github")
        #expect(hung.sourceLink != nil)
        #expect(hung.fromRoutine == true)
        let bare = try #require(suggestions.last)
        #expect(bare.list == "main_u1")
        #expect(bare.why == nil)
        #expect(bare.sourceLink == nil)
        // A `tasks` message from a server that has no suggestions yet reads as none.
        let old = try JSONDecoder().decode(ServerMessage.self, from: Data(#"{"t":"tasks","tasks":[]}"#.utf8))
        #expect(old == .tasks([], suggestions: []))
    }

    @Test("Every reason has its words in both languages, and a row says the server's line the way its reason does")
    func rowLines() {
        for language in [ResolvedLanguage.en, .zhHans] {
            L10n.withLanguage(language) {
                let words = TaskReason.allCases.map { TaskText.word($0) }
                #expect(words.allSatisfy { !$0.isEmpty && !$0.hasPrefix("tasks.") })
                // Each says something of its own.
                #expect(Set(words).count == TaskReason.allCases.count)
            }
        }
        L10n.withLanguage(.en) {
            func line(_ reason: TaskReason, _ attention: TaskAttention, _ edit: (inout TaskInfo) -> Void = { _ in })
                -> String
            {
                var t = task("t", attention, reason)
                edit(&t)
                return TaskText.line(t, listName: "Pip")
            }
            // The question, the error, the to-do and the reply are the server's own line.
            #expect(line(.question, .blocked) { $0.line = "A or B?" } == "A or B?")
            #expect(line(.question, .blocked) == TaskText.word(.question))
            #expect(line(.failed, .blocked) { $0.line = "429 rate limit" } == "429 rate limit")
            #expect(line(.todo, .yours) { $0.line = "Look at the draft" } == "Look at the draft")
            #expect(line(.reply, .news) { $0.line = "Pricing compared" } == "Pricing compared")
            // Woken and ready say so before it.
            #expect(line(.woke, .yours) { $0.line = "the numbers" } == "Time’s up: the numbers")
            #expect(line(.woke, .yours) == "Time’s up")
            #expect(line(.ready, .yours) { $0.line = "PR #12 merged" } == "Can be finished: PR #12 merged")
            #expect(line(.ready, .yours) == "Can be finished")
            // Due: its date against today.
            #expect(line(.due, .yours) { $0.dueOn = TaskDate.isoDay(Date()) } == "Due today")
            // Running: what it says it is doing, or what keeps it busy.
            #expect(line(.running, .running) { $0.summary = "Half way" } == "Half way")
            #expect(line(.running, .running) { $0.activity = "checks" } == "Waiting for checks")
            #expect(line(.running, .running) { $0.activity = "handing_back" }.contains("Pip"))
            // Set aside: the note.
            #expect(line(.parked, .parked) { $0.parkNote = "Dana" } == "Dana")
            // Quiet: nothing to say but its summary; not started says so.
            #expect(line(.idle, .quiet) { $0.summary = "Half way" } == "Half way")
            #expect(line(.idle, .quiet) == "")
            #expect(line(.mine, .quiet) == "")
            #expect(line(.noSession, .quiet) == "Not started")
            // Done: by hand, its note; on its own, that it was.
            #expect(line(.done, .done) { $0.doneNote = "PR #12 merged" } == "PR #12 merged")
            #expect(line(.done, .done) { $0.auto = true } == "Finished automatically")
            // A heading for each section of For you.
            #expect(
                TaskInbox.waitingZones.map { TaskText.zoneTitle($0) } == ["Stuck on you", "Your turn", "New replies"])
            // Back from done: restored when it finished on its own, reopened otherwise.
            var auto = task("a", .done)
            auto.auto = true
            #expect(TaskText.reopenWord(auto) == "Restore")
            #expect(TaskText.reopenWord(task("h", .done)) == "Reopen")
        }
    }

    @Test("A task's card says where it stands once: the reason, then the row's line unless it already leads with it")
    func cardLines() {
        L10n.withLanguage(.en) {
            func card(_ reason: TaskReason, _ attention: TaskAttention, _ edit: (inout TaskInfo) -> Void = { _ in })
                -> String
            {
                var t = task("t", attention, reason)
                edit(&t)
                return TaskText.cardLine(t, listName: "Pip")
            }
            #expect(card(.woke, .yours) { $0.line = "the numbers" } == "Time’s up: the numbers")
            #expect(card(.woke, .yours) == "Time’s up")
            #expect(card(.ready, .yours) { $0.line = "PR #12 merged" } == "Can be finished: PR #12 merged")
            #expect(card(.question, .blocked) { $0.line = "A or B?" } == "Needs your answer · A or B?")
            #expect(card(.parked, .parked) { $0.parkNote = "Dana" } == "Set aside · Dana")
            // The summary is shown whole under the line: not a second time in it.
            #expect(card(.idle, .quiet) { $0.summary = "Half way" } == "Idle")
            #expect(card(.noSession, .quiet) == "Not started")
        }
    }

    @Test("A link is shown as what it points at, and only a web address is one to open")
    func links() {
        #expect(TaskText.linkLabel("https://github.com/acme/app/pull/12/files?diff=split") == "GitHub · acme/app#12")
        #expect(TaskText.linkLabel("https://acme.atlassian.net/browse/ops-481") == "Jira · OPS-481")
        #expect(TaskText.linkLabel("https://linear.app/acme/issue/ENG-77/fix-it") == "Linear · ENG-77")
        #expect(TaskText.linkLabel("https://acme.slack.com/archives/C0AB12CD/p1765432100123456") == "Slack · acme")
        #expect(TaskText.linkLabel("https://www.example.com/docs/runbook") == "example.com · runbook")
        #expect(TaskText.linkLabel("https://example.com") == "example.com")
        #expect(TaskText.webLink("https://example.com/a") != nil)
        #expect(TaskText.webLink("file:///etc/passwd") == nil)
        #expect(TaskText.webLink("javascript:alert(1)") == nil)
        #expect(TaskText.webLink(nil) == nil)
    }

    @Test("A set-aside row: the note, how long ago, until when; and a date against today")
    func words() {
        let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 13, hour: 15))!
        let nowMs = now.timeIntervalSince1970 * 1000
        L10n.withLanguage(.en) {
            var held = task("w", .parked)
            held.parkNote = "Dana: the numbers"
            held.parkedAt = nowMs - 3 * 86_400_000
            #expect(TaskText.parked(held, now: now) == "Dana: the numbers · Set aside 3 days")
            held.parkUntil = nowMs + 2 * 3_600_000
            #expect(TaskText.parked(held, now: now).hasPrefix("Dana: the numbers · Set aside 3 days · Until "))
            // Today's time alone; another day's with its date.
            #expect(!TaskText.time(nowMs + 2 * 3_600_000, now: now).contains("Dec"))
            #expect(TaskText.time(nowMs + 3 * 86_400_000, now: now).contains("Dec"))
            // Set aside today, by the assistant with its to-do and no note of its own.
            var fresh = task("f", .parked, line: "Look at the draft")
            fresh.parkedAt = nowMs - 60_000
            #expect(TaskText.parked(fresh, now: now) == "Look at the draft · Set aside today")
            #expect(TaskText.parked(task("bare", .parked), now: now) == "")
        }

        #expect(TaskText.due(task("a", .yours, .due, dueOn: "2026-12-12"), now: now)?.late == true)
        #expect(TaskText.due(task("b", .yours, .due, dueOn: "2026-12-13"), now: now)?.late == false)
        #expect(TaskText.due(task("c", .quiet, .mine, dueOn: "2026-12-14"), now: now)?.late == false)
        #expect(TaskText.due(task("d", .quiet, .mine), now: now) == nil)
        // Done: its date no longer says anything.
        #expect(TaskText.due(task("e", .done, dueOn: "2026-12-01"), now: now) == nil)
        // A row shows the day alone, red once it has passed; a day that does not exist is no date.
        #expect(TaskText.due(task("a", .yours, .due, dueOn: "2026-12-12"), short: true, now: now)?.late == true)
        #expect(TaskText.due(task("b", .yours, .due, dueOn: "2026-12-13"), short: true, now: now)?.late == false)
        #expect(
            TaskText.due(task("b", .yours, .due, dueOn: "2026-12-13"), short: true, now: now)?.text
                != TaskText.due(task("b", .yours, .due, dueOn: "2026-12-13"), now: now)?.text)
        #expect(TaskText.due(task("x", .quiet, .mine, dueOn: "soon"), now: now) == nil)
    }

    @Test("Gregorian TaskDate helpers format, validate, and advance to next Monday consistently")
    func taskDateHelpers() throws {
        let utc = TimeZone(secondsFromGMT: 0)!
        let mon = try #require(TaskDate.parseDay("2026-12-14", timeZone: utc))
        #expect(TaskDate.isoDay(mon, timeZone: utc) == "2026-12-14")
        #expect(TaskDate.offsetDay(0, from: mon, timeZone: utc) == "2026-12-14")
        #expect(TaskDate.offsetDay(1, from: mon, timeZone: utc) == "2026-12-15")
        // Monday advances a full week to next Monday.
        #expect(TaskDate.nextMonday(from: mon, timeZone: utc) == "2026-12-21")
        // Sunday advances by 1 day to Monday.
        let sun = try #require(TaskDate.parseDay("2026-12-13", timeZone: utc))
        #expect(TaskDate.nextMonday(from: sun, timeZone: utc) == "2026-12-14")
        // Rejects invalid / overflow dates.
        #expect(TaskDate.parseDay("2026-02-31", timeZone: utc) == nil)
        #expect(TaskDate.parseDay("not-a-date", timeZone: utc) == nil)
    }

    @Test("ConversationInfo.isBusy reflects running and preparing states")
    func conversationIsBusy() throws {
        func conv(running: Bool, setup: String) throws -> ConversationInfo {
            let json = """
                {"id":"s1","kind":"session","title":"T","cwd":"/tmp","origin":"desktop","setup":"\(setup)","running":\(running),"createdAt":1,"extraDirs":[],"unread":false,"updatedAt":1}
                """
            return try JSONDecoder().decode(ConversationInfo.self, from: Data(json.utf8))
        }
        #expect(try conv(running: true, setup: "ready").isBusy == true)
        #expect(try conv(running: false, setup: "preparing").isBusy == true)
        #expect(try conv(running: false, setup: "ready").isBusy == false)
        #expect(try conv(running: false, setup: "failed").isBusy == false)
    }
}
