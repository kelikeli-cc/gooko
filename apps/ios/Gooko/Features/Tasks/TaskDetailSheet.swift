import SwiftUI

/// A task's card, for one nobody is on (a task with a session opens its conversation): where it stands, what was
/// said about it, what it made, and what the person can do with it.
struct TaskDetailSheet: View {
    @Bindable var appState: AppState
    /// The task as it was when the sheet opened; shown as it is now while it is on the list.
    let opened: TaskInfo
    let listName: (String) -> String
    /// Finishing goes through the list the card was opened from (a refusal is said there).
    let onDone: (TaskInfo) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var editTitle: String
    @State private var editSummary: String
    @State private var hasDueDate: Bool
    @State private var editDueDate: Date
    @State private var initialTitle: String
    @State private var initialSummary: String
    @State private var initialDueOn: String?
    @State private var busy = false
    @State private var errorText: String?

    init(
        appState: AppState, opened: TaskInfo, listName: @escaping (String) -> String,
        onDone: @escaping (TaskInfo) -> Void
    ) {
        self.appState = appState
        self.opened = opened
        self.listName = listName
        self.onDone = onDone
        let normalizedSummary = (opened.summary ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        _editTitle = State(initialValue: opened.title)
        _editSummary = State(initialValue: opened.summary ?? "")
        _initialTitle = State(initialValue: opened.title.trimmingCharacters(in: .whitespacesAndNewlines))
        _initialSummary = State(initialValue: normalizedSummary)
        if let raw = opened.dueOn, let parsed = TaskDate.parseDay(raw) {
            _initialDueOn = State(initialValue: TaskDate.isoDay(parsed))
            _hasDueDate = State(initialValue: true)
            _editDueDate = State(initialValue: parsed)
        } else {
            _initialDueOn = State(initialValue: nil)
            _hasDueDate = State(initialValue: false)
            _editDueDate = State(initialValue: Date())
        }
    }

    private var editedDueOn: String? { hasDueDate ? TaskDate.isoDay(editDueDate) : nil }
    private var trimmedTitle: String { editTitle.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var trimmedSummary: String { editSummary.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var isDirty: Bool {
        trimmedTitle != initialTitle || trimmedSummary != initialSummary || editedDueOn != initialDueOn
    }

    var body: some View {
        let task = appState.tasks.first { $0.id == opened.id } ?? opened
        let name = listName(task.list)
        let said = [name, TaskText.cardLine(task, listName: name)].filter { !$0.isEmpty }.joined(separator: " · ")
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(alignment: .top, spacing: 8) {
                        ZStack {
                            Text(" ").font(GookoFont.secondary).hidden()
                            TaskMark(attention: task.attention)
                        }
                        Text(said).font(GookoFont.secondary).foregroundStyle(.secondary)
                    }
                    TextField(L10n.t("tasks.titleLabel"), text: $editTitle, axis: .vertical)
                        .font(GookoFont.bodySemibold)
                        .lineLimit(1...4)
                        .padding(12)
                        .background(
                            Color(.secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    TextField(L10n.t("tasks.summaryPlaceholder"), text: $editSummary, axis: .vertical)
                        .font(GookoFont.body)
                        .lineLimit(2...6)
                        .padding(12)
                        .background(
                            Color(.secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    VStack(alignment: .leading, spacing: 8) {
                        Toggle(L10n.t("tasks.dueDate"), isOn: $hasDueDate)
                            .font(GookoFont.body)
                        if hasDueDate {
                            DatePicker(
                                L10n.t("tasks.dueDate"), selection: $editDueDate, displayedComponents: .date
                            )
                            .datePickerStyle(.compact)
                            .labelsHidden()
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(
                        Color(.secondarySystemBackground),
                        in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                    if let resources = task.resources, !resources.isEmpty {
                        VStack(alignment: .leading, spacing: 0) {
                            gookoSectionHeader(L10n.t("tasks.resources"))
                            ForEach(resources, id: \.self) { resource in
                                if let link = TaskText.webLink(resource.link) {
                                    Button {
                                        openURL(link)
                                    } label: {
                                        // The arrow says it opens outside the app (the accent color here is the text's own).
                                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                                            Text(resource.name).font(GookoFont.secondary).multilineTextAlignment(
                                                .leading)
                                            Image(systemName: "arrow.up.right").font(GookoFont.badgeSemibold)
                                                .foregroundStyle(.secondary)
                                                .accessibilityHidden(true)
                                        }
                                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                        .contentShape(Rectangle())
                                    }
                                } else {
                                    Text(resource.name).font(GookoFont.secondary)
                                        .frame(minHeight: 44, alignment: .leading)
                                }
                            }
                        }
                    }
                    // A refusal is said here, where the person is looking.
                    if let errorText {
                        Text(errorText).font(GookoFont.meta).foregroundStyle(.red)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(L10n.t("tasks.cardTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.close")) { dismiss() }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if isDirty {
                        Button(L10n.t("common.save")) {
                            Task { await saveEdits(task: task) }
                        }
                        .disabled(appState.connectionStatus != .connected || busy || trimmedTitle.isEmpty)
                    } else {
                        Button(task.isDone ? TaskText.reopenWord(task) : L10n.t("tasks.markDone")) {
                            guard task.isDone else {
                                dismiss()
                                onDone(task)
                                return
                            }
                            busy = true
                            errorText = nil
                            Task {
                                defer { busy = false }
                                do {
                                    _ = try await appState.request(
                                        method: "task_reopen", params: ["id": .string(task.id)])
                                    dismiss()
                                } catch {
                                    errorText = error.localizedDescription
                                }
                            }
                        }
                        .disabled(appState.connectionStatus != .connected || busy)
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(isDirty || busy)
        // Taken off the list (here from another device, or by its assistant): nothing left to show.
        .onChange(of: appState.tasks.contains { $0.id == opened.id }) { _, listed in
            if !listed { dismiss() }
        }
    }

    private func saveEdits(task: TaskInfo) async {
        guard !trimmedTitle.isEmpty, !busy else { return }
        busy = true
        errorText = nil
        defer { busy = false }
        var params: [String: JSONValue] = ["id": .string(task.id)]
        if trimmedTitle != initialTitle { params["title"] = .string(trimmedTitle) }
        if trimmedSummary != initialSummary { params["summary"] = .string(trimmedSummary) }
        if editedDueOn != initialDueOn { params["dueOn"] = .string(editedDueOn ?? "none") }
        do {
            _ = try await appState.request(method: "task_save", params: params)
            dismiss()
        } catch {
            errorText = error.localizedDescription
        }
    }
}
