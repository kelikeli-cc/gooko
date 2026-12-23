import SwiftUI

/// The words of a task, the same as the desktop's (apps/desktop/src/views/tasks/taskText.ts): what its row says for
/// the reason the server gave. The one place a reason becomes text.
enum TaskText {
    /// A few words for every reason: what a screen reader says of a row, and what a row says when it has no line of its
    /// own.
    static func word(_ reason: TaskReason) -> String {
        switch reason {
        case .question: L10n.t("tasks.reason.question")
        case .failed: L10n.t("tasks.reason.failed")
        case .todo: L10n.t("tasks.reason.todo")
        case .ready: L10n.t("tasks.reason.ready")
        case .woke: L10n.t("tasks.reason.woke")
        case .reply: L10n.t("tasks.reason.reply")
        case .running: L10n.t("tasks.reason.running")
        case .parked: L10n.t("tasks.reason.parked")
        case .idle: L10n.t("tasks.reason.idle")
        case .done: L10n.t("tasks.reason.done")
        }
    }

    /// What keeps a running task busy, or what an idle one waits for (`checks`). `listName`: the assistant its result goes back to.
    static func activity(_ task: TaskInfo, listName: String) -> String {
        switch task.activity {
        case "queued": L10n.t("tasks.state.queued")
        case "preparing": L10n.t("tasks.state.preparing")
        case "jobs": L10n.t("tasks.state.jobs")
        case "checks": L10n.t("tasks.state.checks")
        case "handing_back": L10n.t("tasks.state.handingBack", listName)
        default: L10n.t("tasks.reason.running")
        }
    }

    /// The line under a task's title, for its reason: the question, what went wrong, the to-do, the reply, why it was
    /// set aside. `listName`: the assistant whose list it is on.
    static func line(_ task: TaskInfo, listName: String, now: Date = Date()) -> String {
        let said: String? = task.line?.isEmpty == false ? task.line : nil
        let about: String? = task.summary?.isEmpty == false ? task.summary : nil
        switch task.reason {
        case .question, .failed, .todo, .reply:
            return said ?? word(task.reason)
        case .woke:
            return said.map { L10n.t("tasks.reason.wokeLine", serverWords($0)) } ?? word(.woke)
        case .ready:
            return said.map { L10n.t("tasks.reason.readyLine", serverWords($0)) } ?? word(.ready)
        case .running:
            // At work on its own: what it says it is doing; anything else (queued, checks, handing back) is said.
            guard task.activity == nil || task.activity == "running" else { return activity(task, listName: listName) }
            return said ?? about ?? word(.running)
        case .parked:
            return parked(task, now: now)
        case .idle:
            return task.activity == nil ? said ?? about ?? "" : activity(task, listName: listName)
        case .done:
            return task.doneNote.map(serverWords) ?? about ?? ""
        }
    }

    /// The one line the server writes itself, without knowing the language it is read in (`prMerged` in
    /// src/tasks/tasks.ts).
    static func serverWords(_ line: String) -> String {
        guard let match = line.wholeMatch(of: /PR #(\d+) merged/) else { return line }
        return L10n.t("tasks.prMerged", String(match.1))
    }

    /// A set-aside task's line: the note (or the to-do it was set aside with), how long ago, until when.
    static func parked(_ task: TaskInfo, now: Date = Date()) -> String {
        let note: String? = [task.parkNote, task.line].compactMap { $0 }.first { !$0.isEmpty }
        let since: String? = task.parkedAt.map { at -> String in
            let days = max(0, Int((now.timeIntervalSince1970 * 1000 - at) / 86_400_000))
            return days == 0 ? L10n.t("tasks.parkedToday") : L10n.plural("tasks.parkedDays", count: days)
        }
        let until: String? = task.parkUntil.map { L10n.t("tasks.parkedUntil", time($0, now: now)) }
        return [note, since, until].compactMap { $0 }.joined(separator: " · ")
    }

    /// A moment (ms) as a row says it: the time alone today, else the day and the time.
    static func time(_ ms: Double, now: Date = Date()) -> String {
        let date = Date(timeIntervalSince1970: ms / 1000)
        if TaskDate.gregorianCalendar().isDate(date, inSameDayAs: now) {
            return date.formatted(.dateTime.hour().minute().locale(L10n.currentLocale))
        }
        return date.formatted(.dateTime.month(.abbreviated).day().hour().minute().locale(L10n.currentLocale))
    }

    static func shelfTitle(_ shelf: TaskInbox.Shelf) -> String {
        switch shelf {
        case .running: L10n.t("tasks.shelf.running")
        case .parked: L10n.t("tasks.shelf.parked")
        case .done: L10n.t("tasks.shelf.done")
        }
    }

    static func span(_ span: TaskDone.Span) -> String {
        switch span {
        case .today: L10n.t("tasks.done.today")
        case .yesterday: L10n.t("tasks.done.yesterday")
        case .week: L10n.t("tasks.done.week")
        case .month: L10n.t("tasks.done.month")
        case .earlier: L10n.t("tasks.done.earlier")
        }
    }

    /// A link as a card shows it: what it points at, not its whole address (apps/desktop/src/views/tasks/taskGroups.ts).
    static func linkLabel(_ link: String) -> String {
        guard let url = URL(string: link), let rawHost = url.host() else { return link }
        let host = rawHost.hasPrefix("www.") ? String(rawHost.dropFirst(4)) : rawHost
        let parts = url.path().split(separator: "/").map(String.init)
        if host == "github.com", parts.count >= 4, ["pull", "issues"].contains(parts[2]), Int(parts[3]) != nil {
            return "GitHub · \(parts[0])/\(parts[1])#\(parts[3])"
        }
        if let at = parts.firstIndex(where: { $0 == "browse" || $0 == "issue" }), parts.count > at + 1 {
            if host.hasSuffix(".atlassian.net") { return "Jira · \(parts[at + 1].uppercased())" }
            if host == "linear.app" { return "Linear · \(parts[at + 1].uppercased())" }
        }
        if host.hasSuffix(".slack.com") { return "Slack · \(host.dropLast(".slack.com".count))" }
        guard let tail = parts.last else { return host }
        return "\(host) · \(tail.count > 28 ? String(tail.prefix(27)) + "…" : tail)"
    }

    /// Whether a link is one to open: a web address, nothing else a model could have written there.
    static func webLink(_ link: String?) -> URL? {
        guard let link, let url = URL(string: link), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
            return nil
        }
        return url
    }
}

/// "For you": what waits on the person, most pressing first, then what waits to be started: what they asked to have noted,
/// and the suggestions. The rest needs nothing from them: a row each at the end leads to what is running, set aside and
/// done (`TaskShelfView`). Nothing here has a mark, as all of it asks for them; the line under a title says why, in red
/// when the task has stopped on them.
struct TasksView: View {
    @Bindable var appState: AppState
    let onOpen: (HomeRoute) -> Void

    @State private var desk = TaskDesk()
    @State private var suggestionDetail: SuggestionInfo?
    @State private var showAllSuggestions = false

    var body: some View {
        let tasks = appState.tasks
        let waiting = TaskInbox.waiting(tasks)
        let asked = appState.suggestions.filter { $0.asked == true }
        let suggested = appState.suggestions.filter { $0.asked != true }
        let shownSuggestions = showAllSuggestions ? suggested : Array(suggested.prefix(TaskInbox.suggestionsShown))
        // What is done is always there to go to: its page asks for all of it, the list has only the last days'.
        let shelves = TaskInbox.Shelf.allCases.map { ($0, TaskInbox.on($0, tasks).count) }
            .filter { $0.0 == .done || $0.1 > 0 }

        List {
            if !waiting.isEmpty {
                Section {
                    TaskRows(
                        tasks: waiting, appState: appState, desk: desk, filed: appState.filedUnder, marked: false,
                        onOpen: onOpen)
                }
                .listSectionSeparator(.hidden)
            } else if appState.suggestions.isEmpty {
                // A row, not over the list: what is running or set aside is still there to go to.
                ContentUnavailableView {
                    Label(L10n.t("tasks.inboxEmpty"), systemImage: "checkmark.circle")
                } description: {
                    Text(L10n.t("tasks.inboxEmptyHint"))
                }
                .listRowSeparator(.hidden)
            }
            if !asked.isEmpty {
                SuggestionsSection(
                    title: L10n.t("tasks.section.asked"), suggestions: asked, appState: appState, desk: desk,
                    onDetail: { suggestionDetail = $0 }, onOpen: onOpen)
            }
            if !suggested.isEmpty {
                SuggestionsSection(
                    title: L10n.t("tasks.section.suggestions"), suggestions: shownSuggestions,
                    hidden: suggested.count - shownSuggestions.count, appState: appState, desk: desk,
                    onShowAll: { showAllSuggestions = true }, onDetail: { suggestionDetail = $0 }, onOpen: onOpen)
            }
            Section {
                ForEach(shelves, id: \.0) { shelf, count in
                    NavigationLink(value: HomeRoute.tasks(shelf)) {
                        HStack(spacing: 8) {
                            Text(TaskText.shelfTitle(shelf)).font(GookoFont.body)
                            Spacer(minLength: 4)
                            // How many were ever done says nothing.
                            if shelf != .done {
                                Text(verbatim: "\(count)")
                                    .font(GookoFont.secondary)
                                    .monospacedDigit()
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .gookoListRow()
                }
            } header: {
                gookoListHeader(L10n.t("tasks.section.other"))
            }
            .listSectionSeparator(.hidden)
        }
        .listStyle(.plain)
        .listSectionSpacing(.compact)
        .refreshable { await appState.refresh() }
        .navigationTitle(L10n.t("home.inbox"))
        .toolbarTitleDisplayMode(.inlineLarge)
        .taskDesk(desk, appState: appState)
        .sheet(item: $suggestionDetail) { suggestion in
            SuggestionDetailSheet(appState: appState, opened: suggestion, onOpen: onOpen)
        }
    }
}

/// What is running, set aside or done, a page each behind "For you".
struct TaskShelfView: View {
    @Bindable var appState: AppState
    let shelf: TaskInbox.Shelf
    let onOpen: (HomeRoute) -> Void
    @State private var desk = TaskDesk()

    var body: some View {
        Group {
            if shelf == .done {
                DoneTasksList(appState: appState, desk: desk, onOpen: onOpen)
            } else {
                let tasks = TaskInbox.on(shelf, appState.tasks)
                List {
                    TaskRows(
                        tasks: tasks, appState: appState, desk: desk, filed: appState.filedUnder, marked: false,
                        onOpen: onOpen
                    )
                    .listSectionSeparator(.hidden)
                }
                .listStyle(.plain)
                .overlay {
                    if tasks.isEmpty {
                        if shelf == .running {
                            ContentUnavailableView(L10n.t("tasks.runningEmpty"), systemImage: "checkmark.circle")
                        } else {
                            ContentUnavailableView(L10n.t("tasks.parkedEmpty"), systemImage: "moon.zzz")
                        }
                    }
                }
                .refreshable { await appState.refresh() }
            }
        }
        .navigationTitle(TaskText.shelfTitle(shelf))
        .toolbarTitleDisplayMode(.inline)
        .taskDesk(desk, appState: appState)
    }
}

/// Everything that is done, the most recently finished first, by when: a page at a time as it is scrolled to. Until the
/// first page is here (or offline) it shows the last days', which come with the tasks.
private struct DoneTasksList: View {
    let appState: AppState
    let desk: TaskDesk
    let onOpen: (HomeRoute) -> Void

    @State private var pages: [TaskInfo] = []
    /// Whether there is more to ask for: until the first page has said, there may be.
    @State private var more = true
    @State private var loading: Task<Void, Never>?
    @State private var failed = false
    /// How many answers came: a new last row for each, so it appears (and asks) again while it is still on screen.
    @State private var answers = 0

    var body: some View {
        let groups = TaskDone.groups(pages: pages, live: appState.tasks)
        let isConnected = appState.connectionStatus == .connected
        List {
            ForEach(groups) { group in
                Section {
                    TaskRows(
                        tasks: group.tasks, appState: appState, desk: desk, filed: appState.filedUnder, marked: false,
                        onOpen: onOpen)
                } header: {
                    gookoListHeader(TaskText.span(group.span))
                }
                .listSectionSeparator(.hidden)
            }
            // Once the first page is here: only then is there a place to go on from.
            if more && isConnected && (answers > 0 || (failed && !groups.isEmpty)) {
                Group {
                    if failed {
                        Button {
                            Task { await load() }
                        } label: {
                            HStack(spacing: 8) {
                                Text(L10n.t("tasks.done.failed")).foregroundStyle(.secondary)
                                Text(L10n.t("common.retry"))
                            }
                            .font(GookoFont.secondary)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.pressable)
                    } else {
                        ProgressView()
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .id(answers)
                            .onAppear { Task { await load() } }
                    }
                }
                .listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .listSectionSpacing(.compact)
        .overlay {
            if groups.isEmpty {
                if !more {
                    ContentUnavailableView(L10n.t("tasks.doneEmpty"), systemImage: "checkmark.circle")
                } else if appState.presentedStatus == .offline {
                    ContentUnavailableView(L10n.t("common.offline"), systemImage: "wifi.slash")
                } else if failed {
                    ContentUnavailableView {
                        Label(L10n.t("tasks.done.failed"), systemImage: "exclamationmark.circle")
                    } actions: {
                        Button(L10n.t("common.retry")) { Task { await load(fromStart: true) } }
                    }
                } else {
                    ProgressView()
                }
            }
        }
        // From the start on every connection, and on the way back from a task: what was finished meanwhile.
        .task(id: isConnected) { if isConnected { await load(fromStart: true) } }
        .refreshable {
            await appState.refresh()
            await load(fromStart: true)
        }
        // The server says nothing of an older one that is only called something else.
        .onChange(of: appState.board.lastRename) { _, renamed in
            guard let renamed, let at = pages.firstIndex(where: { $0.id == renamed.id }) else { return }
            pages[at].title = renamed.title
        }
    }

    /// The next page, or the first one again (after what is on its way: the last to answer would win).
    private func load(fromStart: Bool = false) async {
        if fromStart { await loading?.value } else if loading != nil { return }
        let task = Task { await ask(fromStart: fromStart) }
        loading = task
        await task.value
        if loading == task { loading = nil }
    }

    private func ask(fromStart: Bool) async {
        failed = false
        var params: [String: JSONValue] = ["limit": .number(50)]
        if !fromStart, let last = pages.last, let doneAt = last.doneAt {
            params["after"] = .object(["doneAt": .number(doneAt), "id": .string(last.id)])
        }
        do {
            let page = try await appState.fetch(TaskDone.Page.self, method: "task_history", params: params)
            (pages, more) =
                fromStart ? TaskDone.refreshed(pages, more: more, first: page) : (pages + page.tasks, page.more)
            answers += 1
        } catch {
            failed = true
        }
    }
}

extension AppState {
    /// Where a row on "For you" is filed: its project, else the assistant whose list it is on (unless the person's Gooko).
    func filedUnder(_ task: TaskInfo) -> String? { filedUnder(project: task.project, list: task.list) }

    func filedUnder(project: String?, list: String) -> String? {
        projects.first { $0.id == project }?.title ?? (list != homeConversationId ? taskListName(list) : nil)
    }
}

/// A task's mark on a project's page and in search: a red dot for what waits on the person (stopped on them or their
/// turn: one thing to them), a small blue dot for a reply they have not read, a breathing dot for work under way,
/// nothing for the rest.
struct TaskMark: View {
    let attention: TaskAttention

    var body: some View {
        switch attention {
        case .blocked, .yours:
            Circle().fill(.red)
                .frame(width: 7, height: 7)
                .accessibilityHidden(true)
        case .news:
            Circle().fill(.blue)
                .frame(width: 5, height: 5)
                .accessibilityHidden(true)
        case .running:
            // The words beside it say what it is doing.
            QuietActivityDot(size: 5).accessibilityHidden(true)
        case .done:
            Circle().fill(Color(uiColor: .tertiaryLabel))
                .frame(width: 5, height: 5)
                .accessibilityHidden(true)
        case .parked, .quiet:
            Color.clear.frame(width: 5, height: 5).accessibilityHidden(true)
        }
    }
}

/// A task in a list, two lines: its title and time, then where it is filed and what there is to say of it.
struct TaskRow: View {
    /// Unified leading rail: 16pt outer inset + 12pt mark slot + 8pt gap = 36pt text rail (flush with project names).
    nonisolated static let leadingInset: CGFloat = 16
    nonisolated static let markSlotWidth: CGFloat = 12
    nonisolated static let markGap: CGFloat = 8
    nonisolated static let textLeadingOffset: CGFloat = markSlotWidth + markGap

    let task: TaskInfo
    var line = ""
    /// Its project or assistant, where the list has several.
    var who: String?
    /// Whether it has its mark (`TaskMark`). Without one, words in the second line say that it has stopped on the person.
    var marked = true
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let large = dynamicTypeSize.isAccessibilitySize
        let second = secondLine
        HStack(alignment: .top, spacing: Self.markGap) {
            if marked {
                // Centered on the title's single line at every Dynamic Type size.
                ZStack {
                    Text(" ").font(GookoFont.bodyMedium).hidden()
                    TaskMark(attention: task.attention)
                }
                .frame(width: Self.markSlotWidth)
            }
            VStack(alignment: .leading, spacing: 3) {
                if large {
                    title.lineLimit(2)
                    time
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        title.lineLimit(1).layoutPriority(1)
                        Spacer(minLength: 4)
                        time
                    }
                }
                if !second.characters.isEmpty {
                    Text(second)
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .lineLimit(large ? 2 : 1)
                }
            }
            // Fills the row itself: a trailing spacer would add the stack's 8pt gap on the right edge.
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(Rectangle())
    }

    private var title: some View {
        Text(task.title)
            .font(task.isDone ? GookoFont.body : GookoFont.bodyMedium)
            .foregroundStyle(task.isDone ? .secondary : .primary)
    }

    /// When it last changed, or was finished.
    @ViewBuilder
    private var time: some View {
        let at = task.isDone ? task.doneAt ?? task.updatedAt : task.updatedAt
        if at > 0 {
            Text(ConversationRow.compactRelativeTime(fromMillis: at))
                .font(GookoFont.metaDigits)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        }
    }

    private var secondLine: AttributedString {
        var parts = [who, line].compactMap { $0 }.filter { !$0.isEmpty }.map { AttributedString($0) }
        if !marked, task.attention == .blocked {
            let word = TaskText.word(task.reason)
            if line == word { parts.removeLast() }
            var stopped = AttributedString(word)
            stopped.foregroundColor = .red
            parts.insert(stopped, at: who?.isEmpty == false ? 1 : 0)
        }
        return parts.dropFirst().reduce(parts.first ?? AttributedString()) { $0 + AttributedString(" · ") + $1 }
    }
}
