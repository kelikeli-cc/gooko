import SwiftUI

/// The words of a task, the same as the desktop's (apps/desktop/src/views/tasks/taskText.ts): what its row says for
/// the reason the server gave. The one place a reason becomes text (the list, a project's page, a task's card).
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
        case .due: L10n.t("tasks.reason.due")
        case .reply: L10n.t("tasks.reason.reply")
        case .running: L10n.t("tasks.reason.running")
        case .parked: L10n.t("tasks.reason.parked")
        case .idle: L10n.t("tasks.reason.idle")
        case .noSession: L10n.t("tasks.reason.noSession")
        case .mine: L10n.t("tasks.reason.mine")
        case .done: L10n.t("tasks.reason.done")
        }
    }

    /// What keeps a running task busy. `listName`: the assistant its result goes back to.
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
            return said.map { L10n.t("tasks.reason.wokeLine", $0) } ?? word(.woke)
        case .ready:
            return said.map { L10n.t("tasks.reason.readyLine", $0) } ?? word(.ready)
        case .due:
            return due(task, now: now)?.text ?? word(.due)
        case .running:
            // At work on its own: what it says it is doing; anything else (queued, checks, handing back) is said.
            guard task.activity == nil || task.activity == "running" else { return activity(task, listName: listName) }
            return said ?? about ?? word(.running)
        case .parked:
            return parked(task, now: now)
        case .idle, .mine:
            return said ?? about ?? ""
        case .noSession:
            return word(.noSession)
        case .done:
            return task.auto == true ? L10n.t("tasks.autoDone") : task.doneNote ?? ""
        }
    }

    /// A task's card: where it stands, then its row's line, unless that already leads with the same words ("Time’s up:
    /// …", "Set aside 3 days") or is the summary the card shows whole under it.
    static func cardLine(_ task: TaskInfo, listName: String, now: Date = Date()) -> String {
        let reason = Self.word(task.reason)
        let row = Self.line(task, listName: listName, now: now)
        if row.hasPrefix(reason) { return row }
        return [reason, row == task.summary ? "" : row].filter { !$0.isEmpty }.joined(separator: " · ")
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

    /// Back from done: an automatic finish is undone ("Restore"), one by hand reopened.
    static func reopenWord(_ task: TaskInfo) -> String {
        L10n.t(task.auto == true ? "tasks.restore" : "tasks.reopen")
    }

    /// The heading of a section of "For you".
    static func zoneTitle(_ attention: TaskAttention) -> String {
        switch attention {
        case .blocked: L10n.t("tasks.section.blocked")
        case .yours: L10n.t("tasks.section.yours")
        case .news: L10n.t("tasks.section.news")
        default: ""
        }
    }

    /// The day a `YYYY-MM-DD` names, where the person is. Read by hand: this runs for every row drawn.
    static func day(_ dueOn: String) -> Date? {
        TaskDate.parseDay(dueOn)
    }

    /// Its date against today; nothing once it is done. `late`: the day has passed. `short`: the day alone (a row).
    static func due(_ task: TaskInfo, short: Bool = false, now: Date = Date()) -> (text: String, late: Bool)? {
        guard let dueOn = task.dueOn, !task.isDone, let day = day(dueOn) else { return nil }
        let cal = TaskDate.gregorianCalendar()
        let today = cal.startOfDay(for: now)
        let isToday = cal.isDate(day, inSameDayAs: today)
        let date = day.formatted(.dateTime.month(.abbreviated).day().locale(L10n.currentLocale))
        if short { return (isToday ? L10n.t("tasks.today") : date, day < today && !isToday) }
        if isToday { return (L10n.t("tasks.dueToday"), false) }
        return day < today ? (L10n.t("tasks.overdue", date), true) : (L10n.t("tasks.due", date), false)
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

    /// What was typed, as a task: its first line is the title, the rest says more (the desktop's `titleAndSummary`).
    static func titleAndSummary(_ text: String) -> (title: String, summary: String?) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let lines = trimmed.components(separatedBy: "\n")
        let title = (lines.first ?? "").trimmingCharacters(in: .whitespaces)
        let more = lines.dropFirst().joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        // A long single line stays whole in the summary; the title is its beginning.
        if title.count > 120 { return (String(title.prefix(119)) + "…", trimmed) }
        return (title, more.isEmpty ? nil : more)
    }
}

/// The list (the desktop's "For you" page): what needs the person now, in
/// three places (stopped on them, their turn, new replies) under one row of what is running, then the suggestions; what
/// is set aside; what is done. A swipe right finishes a task, a swipe left sets it aside until a time.
struct TasksView: View {
    @Bindable var appState: AppState
    let onOpenConversation: (String) -> Void

    @State private var filter: TaskInbox.Filter = .waiting
    @State private var desk = TaskDesk()
    @State private var suggestionDetail: SuggestionInfo?
    @State private var showRunning = false
    @State private var showAllSuggestions = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let homeId = appState.homeConversationId
        let projectTitle = Dictionary(
            appState.projects.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
        let tasks = appState.tasks
        let waiting = TaskInbox.waiting(tasks)
        let running = TaskInbox.running(tasks)
        let parked = TaskInbox.parked(tasks)
        let done = TaskInbox.done(tasks)
        let suggested = appState.suggestions
        let shownSuggestions = showAllSuggestions ? suggested : Array(suggested.prefix(TaskInbox.suggestionsShown))
        let isConnected = appState.connectionStatus == .connected
        let waitingCount = waiting.reduce(0) { $0 + $1.tasks.count }

        // Where a row is filed: its project, else the assistant whose list it is on (unless the person's Gooko).
        let filed: (TaskInfo) -> String? = { task in
            task.project.flatMap { projectTitle[$0] }
                ?? (task.list != homeId ? appState.taskListName(task.list) : nil)
        }
        let who: (String) -> String? = { list in list != homeId ? appState.taskListName(list) : nil }

        List {
            Section {
                Picker(L10n.t("tasks.title"), selection: $filter) {
                    Text(Self.filterLabel(L10n.t("tasks.filter.waiting"), count: waitingCount))
                        .tag(TaskInbox.Filter.waiting)
                    Text(Self.filterLabel(L10n.t("tasks.filter.parked"), count: parked.count))
                        .tag(TaskInbox.Filter.parked)
                    Text(L10n.t("tasks.filter.done")).tag(TaskInbox.Filter.done)
                }
                .pickerStyle(.segmented)
                .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 0, trailing: 16))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
            }
            .listSectionSeparator(.hidden)
            // The filters sit over what they pick, not a section apart from it.
            .listSectionSpacing(6)

            switch filter {
            case .waiting:
                if !running.isEmpty {
                    runningSection(running, filed: filed)
                }
                // Headings only tell places apart: with one place, there is none.
                ForEach(waiting) { group in
                    taskSection(
                        waiting.count > 1 ? TaskText.zoneTitle(group.attention) : nil, tasks: group.tasks,
                        filed: filed)
                }
                if !suggested.isEmpty {
                    SuggestionsSection(
                        suggestions: shownSuggestions,
                        hidden: suggested.count - shownSuggestions.count,
                        who: { who($0.list) },
                        isConnected: isConnected,
                        onOpen: { suggestionDetail = $0 },
                        onShowAll: { showAllSuggestions = true },
                        answer: { method, params in desk.request(appState, method, params) }
                    )
                }
            case .parked:
                if !parked.isEmpty {
                    taskSection(nil, tasks: parked, filed: filed)
                }
            case .done:
                if !done.isEmpty {
                    taskSection(nil, tasks: done, filed: filed)
                }
            }
        }
        .listStyle(.plain)
        .listSectionSpacing(.compact)
        .overlay {
            switch filter {
            case .waiting:
                // Not over the row of what is running: that row is on the list, so it is not empty.
                if waiting.isEmpty && suggested.isEmpty && running.isEmpty {
                    ContentUnavailableView {
                        Label(L10n.t("tasks.inboxEmpty"), systemImage: "checkmark.circle")
                    } description: {
                        Text(L10n.t("tasks.inboxEmptyHint"))
                    }
                }
            case .parked:
                if parked.isEmpty {
                    ContentUnavailableView {
                        Label(L10n.t("tasks.parkedEmpty"), systemImage: "moon.zzz")
                    }
                }
            case .done:
                if done.isEmpty {
                    ContentUnavailableView {
                        Label(L10n.t("tasks.doneEmpty"), systemImage: "checkmark.circle")
                    }
                }
            }
        }
        .refreshable { await appState.refresh() }
        .navigationTitle(L10n.t("tasks.title"))
        .toolbarTitleDisplayMode(.inlineLarge)
        .taskDesk(desk, appState: appState, listName: appState.taskListName)
        .sheet(item: $suggestionDetail) { suggestion in
            SuggestionDetailSheet(
                appState: appState, opened: suggestion, listName: appState.taskListName, onStarted: onOpenConversation)
        }
    }

    /// A filter's name with how many it holds, when it holds any.
    private static func filterLabel(_ name: String, count: Int) -> String {
        count > 0 ? "\(name) \(count)" : name
    }

    @ViewBuilder
    private func taskSection(
        _ title: String?,
        tasks: [TaskInfo],
        filed: @escaping (TaskInfo) -> String?
    ) -> some View {
        if let title {
            Section {
                TaskRows(
                    tasks: tasks, appState: appState, desk: desk, listName: appState.taskListName, filed: filed,
                    onOpenConversation: onOpenConversation)
            } header: {
                gookoListHeader(title)
            }
            .listSectionSeparator(.hidden)
        } else {
            Section {
                TaskRows(
                    tasks: tasks, appState: appState, desk: desk, listName: appState.taskListName, filed: filed,
                    onOpenConversation: onOpenConversation)
            }
            .listSectionSeparator(.hidden)
        }
    }

    /// What is running, as one row ("2 running" and their names) that opens to their rows: it needs nothing from the
    /// person, so it takes no more room than that until asked.
    private func runningSection(_ running: [TaskInfo], filed: @escaping (TaskInfo) -> String?) -> some View {
        Section {
            Button {
                if reduceMotion {
                    showRunning.toggle()
                } else {
                    withAnimation(.snappy(duration: 0.22)) { showRunning.toggle() }
                }
            } label: {
                HStack(alignment: .center, spacing: TaskRow.markGap) {
                    QuietActivityDot(size: 5)
                        .accessibilityHidden(true)
                        .frame(width: TaskRow.markSlotWidth)
                    Text(L10n.plural("tasks.runningCount", count: running.count))
                        .font(GookoFont.bodyMedium)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .layoutPriority(1)
                    if !showRunning {
                        Text(running.map(\.title).joined(separator: " · "))
                            .font(GookoFont.secondary)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    Image(systemName: showRunning ? "chevron.down" : "chevron.right")
                        .font(GookoFont.badgeSemibold)
                        .foregroundStyle(Color(uiColor: .tertiaryLabel))
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.pressable)
            .gookoListRow(leading: TaskRow.leadingInset, separatorFrom: TaskRow.textLeadingOffset)
            if showRunning {
                TaskRows(
                    tasks: running, appState: appState, desk: desk, listName: appState.taskListName, filed: filed,
                    onOpenConversation: onOpenConversation)
            }
        }
        .listSectionSeparator(.hidden)
    }
}

/// A task's mark, the same on the list and on a project's page: a red dot for what has stopped on the person, a ring for their
/// turn, a small blue dot for a reply they have not read, a breathing dot for work under way, nothing for the rest.
struct TaskMark: View {
    let attention: TaskAttention

    var body: some View {
        switch attention {
        case .blocked:
            Circle().fill(.red)
                .frame(width: 7, height: 7)
                .accessibilityHidden(true)
        case .yours:
            Circle().strokeBorder(Color(uiColor: .label), lineWidth: 1.5)
                .frame(width: 8, height: 8)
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

/// A task in the list: strictly 2-line rhythm aligned to the unified 16pt/36pt Home rail.
struct TaskRow: View {
    /// Unified leading rail: 16pt outer inset + 12pt mark slot + 8pt gap = 36pt text rail (flush with project names).
    nonisolated static let leadingInset: CGFloat = 16
    nonisolated static let markSlotWidth: CGFloat = 12
    nonisolated static let markGap: CGFloat = 8
    nonisolated static let textLeadingOffset: CGFloat = markSlotWidth + markGap

    let task: TaskInfo
    /// Concise single-line subtitle under the title.
    var line = ""
    /// Optional project or assistant name, placed at the trailing edge of line 2 when scopes vary.
    var who: String?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let second = line
        let due = TaskText.due(task, short: true)
        let timeText = task.updatedAt > 0 ? ConversationRow.compactRelativeTime(fromMillis: task.updatedAt) : nil
        HStack(alignment: .top, spacing: Self.markGap) {
            // Centered on the title's single line at every Dynamic Type size.
            ZStack {
                Text(" ").font(GookoFont.bodyMedium).hidden()
                TaskMark(attention: task.attention)
            }
            .frame(width: Self.markSlotWidth)

            VStack(alignment: .leading, spacing: 3) {
                if dynamicTypeSize.isAccessibilitySize {
                    Text(task.title)
                        .font(task.isDone ? GookoFont.body : GookoFont.bodyMedium)
                        .foregroundStyle(task.isDone ? .secondary : .primary)
                        .lineLimit(2)
                    if due != nil || timeText != nil {
                        trailingMeta(due: due, timeText: timeText)
                    }
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(task.title)
                            .font(task.isDone ? GookoFont.body : GookoFont.bodyMedium)
                            .foregroundStyle(task.isDone ? .secondary : .primary)
                            .lineLimit(1)
                            .layoutPriority(1)
                        Spacer(minLength: 4)
                        if due != nil || timeText != nil {
                            trailingMeta(due: due, timeText: timeText)
                        }
                    }
                }

                if !second.isEmpty || who != nil {
                    if dynamicTypeSize.isAccessibilitySize {
                        VStack(alignment: .leading, spacing: 2) {
                            if !second.isEmpty {
                                Text(second)
                                    .font(GookoFont.secondary)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                            }
                            if let who {
                                Text(who)
                                    .font(GookoFont.meta)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                            }
                        }
                    } else {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            if !second.isEmpty {
                                Text(second)
                                    .font(GookoFont.secondary)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .layoutPriority(1)
                                if who != nil { Spacer(minLength: 4) }
                            }
                            if let who {
                                // A short name: it keeps its own width (up to the cap) before the line beside it does.
                                CappedWidth(max: 110) {
                                    Text(who)
                                        .font(GookoFont.meta)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                        .truncationMode(.tail)
                                }
                                .layoutPriority(2)
                            }
                        }
                    }
                }
            }
            // Fills the row itself: a trailing spacer would add the stack's 8pt gap on the right edge.
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private func trailingMeta(due: (text: String, late: Bool)?, timeText: String?) -> some View {
        HStack(spacing: 6) {
            if let due {
                Text(due.text)
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(due.late ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
            } else if let timeText {
                Text(timeText)
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(.secondary)
            }
        }
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
    }
}

/// Its content at its own width, never wider than `max`: unlike `.frame(maxWidth:)`, it does not grow to the cap
/// when offered more, so a short name beside a long line takes only what it needs.
struct CappedWidth: Layout {
    let max: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let subview = subviews.first else { return .zero }
        let width = Swift.min(proposal.width ?? max, max)
        return subview.sizeThatFits(ProposedViewSize(width: width, height: proposal.height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(
            at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
    }
}
