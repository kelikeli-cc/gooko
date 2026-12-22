import SwiftUI

/// What a list of tasks does with one, wherever the list is (the "For you" tab, a project's page, search): the
/// requests, and what they need to ask or say on the way. Finishing a task deletes nothing and asks nothing;
/// clearing its session away is a separate act.
@MainActor
@Observable
final class TaskDesk {
    var detail: TaskInfo?
    var toRemove: TaskInfo?
    /// A task to set aside: the sheet that asks until when.
    var toPark: TaskInfo?
    /// A finished task's session to archive now (its archive sheet, as from the session itself).
    var toClean: ConversationInfo?
    /// The task to finish once its card has gone (what finishing says is shown from the list under it).
    var afterCard: TaskInfo?
    var errorText: String?

    /// Requests under way, by what they ask: a second tap while one is out does nothing.
    @ObservationIgnored private var inFlight: Set<String> = []

    /// The list itself comes back from the server (`tasks`); only a refusal, or what was kept, is said here.
    func request(_ appState: AppState, _ method: String, _ params: [String: JSONValue]) {
        var what = method
        if case .string(let id)? = params["id"] { what += ":" + id }
        guard inFlight.insert(what).inserted else { return }
        Task {
            defer { inFlight.remove(what) }
            do {
                // Removing a task archives its session, which can run its project's script and ask GitHub about it.
                let answer = try await appState.request(method: method, params: params, timeout: .seconds(150))
                if let note = answer?["note"]?.stringValue, !note.isEmpty { appState.board.keptNote = note }
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    func act(_ appState: AppState, _ method: String, _ task: TaskInfo, _ extra: [String: JSONValue] = [:]) {
        request(appState, method, extra.merging(["id": .string(task.id)]) { _, id in id })
    }

    /// A session in the middle of a turn or of its setup is stopped by the person first: said, rather than sent and
    /// refused.
    private func blocked(_ appState: AppState, _ task: TaskInfo) -> Bool {
        let session = task.sessionId.flatMap { id in appState.conversations.first { $0.id == id } }
        guard session?.isBusy == true else { return false }
        errorText = L10n.t("tasks.stopFirst")
        return true
    }

    /// Done: off the open list. Its session stays as it is; saying something in it opens the task again.
    func done(_ appState: AppState, _ task: TaskInfo) {
        if !blocked(appState, task) { act(appState, "task_done", task) }
    }

    /// Set aside until `until` (none: no time), with the person's one line on why.
    func park(_ appState: AppState, _ task: TaskInfo, until: Date?, note: String) {
        var extra: [String: JSONValue] = [:]
        if let until { extra["until"] = .number(TaskParkTimes.millis(until)) }
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { extra["note"] = .string(trimmed) }
        act(appState, "task_park", task, extra)
    }

    /// Off the list, its session with it: asked first.
    func remove(_ appState: AppState, _ task: TaskInfo) {
        if !blocked(appState, task) { toRemove = task }
    }
}

extension View {
    /// The alerts, the confirmations and the sheets a list of tasks needs; put once on the screen that shows the list.
    func taskDesk(_ desk: TaskDesk, appState: AppState, listName: @escaping (String) -> String) -> some View {
        modifier(TaskDeskModifier(desk: desk, appState: appState, listName: listName))
    }
}

private struct TaskDeskModifier: ViewModifier {
    @Bindable var desk: TaskDesk
    let appState: AppState
    let listName: (String) -> String

    func body(content: Content) -> some View {
        content
            .alert(
                L10n.t("tasks.requestFailed"),
                isPresented: Binding(get: { desk.errorText != nil }, set: { if !$0 { desk.errorText = nil } })
            ) {
                Button(L10n.t("common.close"), role: .cancel) { desk.errorText = nil }
            } message: {
                Text(desk.errorText ?? "")
            }
            // Off the list is not undone from here, and its session goes with it: asked first.
            .confirmationDialog(
                L10n.t("tasks.removeConfirm"),
                isPresented: Binding(get: { desk.toRemove != nil }, set: { if !$0 { desk.toRemove = nil } }),
                titleVisibility: .visible,
                presenting: desk.toRemove
            ) { task in
                Button(L10n.t("tasks.remove"), role: .destructive) { desk.act(appState, "task_archive", task) }
                Button(L10n.t("common.cancel"), role: .cancel) {}
            } message: { task in
                Text(task.sessionId == nil ? task.title : L10n.t("tasks.removeWithSession", task.title))
            }
            .sheet(item: $desk.toPark) { task in
                TaskParkSheet(task: task) { until, note in desk.park(appState, task, until: until, note: note) }
            }
            .sheet(item: $desk.toClean) { session in
                SessionDetailSheet(appState: appState, conversation: session) { desk.toClean = nil }
            }
            .sheet(
                item: $desk.detail,
                onDismiss: {
                    // After the card has gone: what finishing says is shown from the list under it.
                    if let task = desk.afterCard {
                        desk.afterCard = nil
                        desk.done(appState, task)
                    }
                }
            ) { task in
                TaskDetailSheet(appState: appState, opened: task, listName: listName) { desk.afterCard = $0 }
            }
    }
}

/// The rows of some tasks, inside a `Section`: each opens its session (its card when nobody is on it), is finished by a
/// swipe right and set aside by a swipe left, and has the rest in its menu.
struct TaskRows: View {
    let tasks: [TaskInfo]
    let appState: AppState
    let desk: TaskDesk
    let listName: (String) -> String
    /// What a row says about where it is filed (a project, an assistant), if anything.
    var filed: (TaskInfo) -> String? = { _ in nil }
    var marked = true
    let onOpenConversation: (String) -> Void

    var body: some View {
        let isConnected = appState.connectionStatus == .connected
        let sessions = Set(appState.conversations.filter { $0.kind == "session" && $0.setup != "archived" }.map(\.id))
        ForEach(tasks) { task in
            // A session that is gone (archived on another device a moment ago) cannot be opened: its card then.
            let session = task.sessionId.flatMap { sessions.contains($0) ? $0 : nil }
            Button {
                if let session { onOpenConversation(session) } else { desk.detail = task }
            } label: {
                TaskRow(
                    task: task, line: TaskText.line(task, listName: listName(task.list)), who: filed(task),
                    marked: marked)
            }
            .buttonStyle(.pressable)
            // Where it stands is said: a mark is only drawn.
            .accessibilityValue(TaskText.word(task.reason))
            .gookoListRow(leading: TaskRow.leadingInset, separatorFrom: marked ? TaskRow.textLeadingOffset : 0)
            // Right: done (finishing deletes nothing, so a swipe all the way is enough), or back from done.
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                if isConnected {
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        if task.isDone {
                            desk.act(appState, "task_reopen", task)
                        } else {
                            desk.done(appState, task)
                        }
                    } label: {
                        task.isDone
                            ? Label(TaskText.reopenWord(task), systemImage: "arrow.uturn.backward")
                            : Label(L10n.t("tasks.markDone"), systemImage: "checkmark")
                    }
                    .tint(task.isDone ? .gray : .green)
                }
            }
            // Left: later (until a time), or, when it is set aside already, now. Not on what is stopped on the person:
            // the server refuses to set that aside (it would come straight back).
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                if isConnected && !task.isDone {
                    if task.attention == .parked {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            desk.act(appState, "task_unpark", task)
                        } label: {
                            Label(L10n.t("tasks.unpark"), systemImage: "eye")
                        }
                        .tint(.blue)
                    } else if task.attention != .blocked {
                        Button {
                            desk.toPark = task
                        } label: {
                            Label(L10n.t("tasks.park"), systemImage: "clock")
                        }
                        .tint(.orange)
                    }
                }
            }
            .contextMenu { menu(for: task, session: session, isConnected: isConnected) }
        }
    }

    @ViewBuilder
    private func menu(for task: TaskInfo, session: String?, isConnected: Bool) -> some View {
        if let session {
            Button {
                onOpenConversation(session)
            } label: {
                Label(L10n.t("tasks.openSession"), systemImage: "bubble.left.and.bubble.right")
            }
        }
        Button {
            desk.detail = task
        } label: {
            Label(L10n.t("tasks.details"), systemImage: "info.circle")
        }
        if isConnected {
            if task.isDone {
                Button {
                    desk.act(appState, "task_reopen", task)
                } label: {
                    Label(TaskText.reopenWord(task), systemImage: "arrow.uturn.backward")
                }
                // Its session is still there (finishing keeps it): put away now rather than when the server would.
                if let session, let conversation = appState.conversations.first(where: { $0.id == session }) {
                    Button {
                        desk.toClean = conversation
                    } label: {
                        Label(L10n.t("tasks.cleanSession"), systemImage: "archivebox")
                    }
                }
            } else {
                Button {
                    desk.done(appState, task)
                } label: {
                    Label(L10n.t("tasks.markDone"), systemImage: "checkmark")
                }
                if task.attention == .parked {
                    Button {
                        desk.act(appState, "task_unpark", task)
                    } label: {
                        Label(L10n.t("tasks.unpark"), systemImage: "eye")
                    }
                } else if task.attention != .blocked {
                    Button {
                        desk.toPark = task
                    } label: {
                        Label(L10n.t("tasks.park"), systemImage: "clock")
                    }
                }
                if task.owner == "person" {
                    Button {
                        desk.act(appState, "task_hand", task, ["to": .string("assistant")])
                    } label: {
                        // On a list whose assistant is gone it goes to their Gooko (the server moves it).
                        Label(L10n.t("tasks.handTo", handName(task)), systemImage: "arrowshape.turn.up.right")
                    }
                } else {
                    Button {
                        desk.act(appState, "task_hand", task, ["to": .string("person")])
                    } label: {
                        Label(L10n.t("tasks.takeBack"), systemImage: "person")
                    }
                }
            }
            Button(role: .destructive) {
                desk.remove(appState, task)
            } label: {
                Label(L10n.t("tasks.remove"), systemImage: "minus.circle")
            }
        }
    }

    /// Who a task of the person's own would be handed to: the assistant whose list it is on, their Gooko when that one is gone.
    private func handName(_ task: TaskInfo) -> String {
        let homeId = appState.homeConversationId
        let live = task.list == homeId || appState.assistants.contains { $0.conversationId == task.list }
        return live ? listName(task.list) : homeId.map(listName) ?? "Gooko"
    }
}

extension AppState {
    /// Archives a session from its own sheet (or "Clean up session" on a finished task): a task it was on lets go of
    /// it. What stayed on disk, or a script that failed, is said on home once the sheet has gone. Archiving can run the
    /// project's script and ask GitHub about the branch, so it gets the time the desktop gives it.
    func archive(session: String, deleteBranch: Bool) async throws {
        let answer = try await request(
            method: "archive_session", params: ["conversation": .string(session), "deleteBranch": .bool(deleteBranch)],
            timeout: .seconds(150))
        if answer?["kept"]?.boolValue == true || answer?["scriptFailed"]?.boolValue == true,
            let note = answer?["note"]?.stringValue, !note.isEmpty
        {
            board.keptNote = note
        }
    }

    /// The person's own Gooko: the list a task is on unless an assistant's.
    var homeConversationId: String? { conversations.first { $0.kind == "main" }?.id }

    /// An assistant's name, the person's own Gooko's, or that the assistant is gone (its tasks are still theirs to see).
    func taskListName(_ id: String) -> String {
        if let name = assistants.first(where: { $0.conversationId == id })?.name { return name }
        let own = conversations.first { $0.kind == "main" }
        return own == nil || id == own?.id ? own?.title ?? "Gooko" : L10n.t("tasks.goneAssistant")
    }
}
