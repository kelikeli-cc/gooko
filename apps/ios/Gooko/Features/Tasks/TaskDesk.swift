import SwiftUI

/// What a person does with a task, wherever it shows (the "For you" tab, a project's page, its conversation's details):
/// the requests, and what they need to ask or say on the way. Finishing a task deletes nothing and asks nothing: its
/// conversation stays, and saying something in it opens the task again.
@MainActor
@Observable
final class TaskDesk {
    /// A task to set aside: the sheet that asks until when.
    var toPark: TaskInfo?
    /// The alert that asks for a new name is up, for `naming`.
    var renaming = false
    var naming = Naming(id: "", title: "")
    var errorText: String?

    struct Naming: Equatable {
        let id: String
        var title: String
    }

    func askName(_ id: String, now title: String) {
        naming = Naming(id: id, title: title)
        renaming = true
    }

    /// Requests under way, by what they ask: a second tap while one is out does nothing.
    @ObservationIgnored private var inFlight: Set<String> = []

    /// The list itself comes back from the server (`tasks`); only a refusal is said here. `then`: with the answer.
    func request(
        _ appState: AppState, _ method: String, _ params: [String: JSONValue], then: ((JSONValue?) -> Void)? = nil
    ) {
        var what = method
        if case .string(let id)? = params["id"] ?? params["conversation"] { what += ":" + id }
        guard inFlight.insert(what).inserted else { return }
        Task {
            defer { inFlight.remove(what) }
            do {
                // On its own line: inside `then?(…)` it would not be sent at all when there is no `then`.
                let answer = try await appState.request(method: method, params: params, timeout: .seconds(45))
                then?(answer)
            } catch {
                errorText = error.localizedDescription
            }
        }
    }

    func act(_ appState: AppState, _ method: String, _ id: String, _ extra: [String: JSONValue] = [:]) {
        request(appState, method, extra.merging(["id": .string(id)]) { _, id in id })
    }

    /// Done: off the open list. In the middle of a turn or of its setup it is stopped by the person first: said, rather
    /// than sent and refused.
    func done(_ appState: AppState, _ id: String) {
        guard appState.conversations.first(where: { $0.id == id })?.isBusy != true else {
            errorText = L10n.t("tasks.stopFirst")
            return
        }
        act(appState, "task_done", id)
    }

    /// Set aside until `until` (none: no time), with the person's one line on why.
    func park(_ appState: AppState, _ task: TaskInfo, until: Date?, note: String) {
        var extra: [String: JSONValue] = [:]
        if let until { extra["until"] = .number(TaskParkTimes.millis(until)) }
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { extra["note"] = .string(trimmed) }
        act(appState, "task_park", task.id, extra)
    }

    func rename(_ appState: AppState) {
        let naming = naming
        let title = naming.title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        request(appState, "rename_session", ["conversation": .string(naming.id), "title": .string(title)]) { _ in
            appState.renamed(conversation: naming.id, to: title)
        }
    }

    /// Starts what waits to be started: on to the conversation it became.
    func start(_ appState: AppState, _ suggestion: SuggestionInfo, onOpen: @escaping (HomeRoute) -> Void) {
        request(appState, "suggestion_accept", ["id": .string(suggestion.id)]) { answer in
            if let id = answer?["conversation"]?.stringValue { onOpen(.conversation(id, title: suggestion.title)) }
        }
    }
}

extension View {
    /// The alerts and the sheets a task needs; put once on the screen that shows it.
    func taskDesk(_ desk: TaskDesk, appState: AppState) -> some View {
        modifier(TaskDeskModifier(desk: desk, appState: appState))
    }
}

private struct TaskDeskModifier: ViewModifier {
    @Bindable var desk: TaskDesk
    let appState: AppState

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
            .alert(L10n.t("tasks.renameTitle"), isPresented: $desk.renaming) {
                TextField(L10n.t("tasks.renameTitle"), text: $desk.naming.title)
                Button(L10n.t("common.cancel"), role: .cancel) {}
                Button(L10n.t("common.save")) { desk.rename(appState) }
                    .disabled(desk.naming.title.allSatisfy(\.isWhitespace))
            }
            .sheet(item: $desk.toPark) { task in
                TaskParkSheet(task: task) { until, note in desk.park(appState, task, until: until, note: note) }
            }
    }
}

/// The rows of some tasks, inside a `Section`: each opens its conversation, is finished by a swipe right and set aside by
/// a swipe left, and has the rest in its menu.
struct TaskRows: View {
    let tasks: [TaskInfo]
    let appState: AppState
    let desk: TaskDesk
    /// What a row says about where it is filed (a project, an assistant), if anything.
    var filed: (TaskInfo) -> String? = { _ in nil }
    var marked = true
    let onOpen: (HomeRoute) -> Void

    var body: some View {
        let isConnected = appState.connectionStatus == .connected
        ForEach(tasks) { task in
            Button {
                onOpen(.conversation(task.id, title: task.title))
            } label: {
                TaskRow(
                    task: task, line: TaskText.line(task, listName: appState.taskListName(task.list)),
                    who: filed(task), marked: marked)
            }
            .buttonStyle(.pressable)
            // Where it stands is said: a mark is only drawn.
            .accessibilityValue(TaskText.word(task.reason))
            .gookoListRow(leading: TaskRow.leadingInset, separatorFrom: marked ? TaskRow.textLeadingOffset : 0)
            // Right: done (finishing deletes nothing, so a swipe all the way is enough), or back from done.
            .swipeActions(edge: .leading, allowsFullSwipe: true) {
                if isConnected { finishButton(task, felt: true).tint(task.isDone ? .gray : .green) }
            }
            // Left: later (until a time), or, when it is set aside already, now.
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                if isConnected { parkButton(task, felt: true).tint(task.attention == .parked ? .blue : .orange) }
            }
            .contextMenu {
                if isConnected {
                    finishButton(task)
                    parkButton(task)
                    Button {
                        desk.askName(task.id, now: task.title)
                    } label: {
                        Label(L10n.t("tasks.rename"), systemImage: "pencil")
                    }
                }
            }
        }
    }

    /// `felt`: a swipe answers with a tap of its own.
    private func finishButton(_ task: TaskInfo, felt: Bool = false) -> some View {
        Button {
            if felt { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
            if task.isDone { desk.act(appState, "task_reopen", task.id) } else { desk.done(appState, task.id) }
        } label: {
            task.isDone
                ? Label(L10n.t("tasks.reopen"), systemImage: "arrow.uturn.backward")
                : Label(L10n.t("tasks.markDone"), systemImage: "checkmark")
        }
    }

    /// Not on what is done, nor on what is stopped on the person: the server refuses to set that aside (it would come
    /// straight back).
    @ViewBuilder
    private func parkButton(_ task: TaskInfo, felt: Bool = false) -> some View {
        if task.attention == .parked {
            Button {
                if felt { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
                desk.act(appState, "task_unpark", task.id)
            } label: {
                Label(L10n.t("tasks.unpark"), systemImage: "eye")
            }
        } else if !task.isDone && task.attention != .blocked {
            Button {
                desk.toPark = task
            } label: {
                Label(L10n.t("tasks.park"), systemImage: "clock")
            }
        }
    }
}

extension AppState {
    /// A finished task that is not in the lists any more has its name from the snapshot or from `task_history`, which do
    /// not come again for a new one.
    func renamed(conversation id: String, to title: String) {
        board.lastRename = TaskBoard.Rename(id: id, title: title)
        guard let vm = viewModels[id], var info = vm.info else { return }
        info.title = title
        vm.setInfo(info)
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
