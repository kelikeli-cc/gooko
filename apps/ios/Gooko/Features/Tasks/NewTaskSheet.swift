import SwiftUI

/// Optional starting values when opening `NewTaskSheet` (from a project's page, or a chat message).
struct NewTaskSeed: Identifiable, Equatable {
    let id = UUID()
    var project: String?
    /// The assistant (its conversation id) it came from: the one that follows it up.
    var who: String?
    var text: String?
}

/// The one way a task starts: a spacious composer, one flat inline property pill bar (project, worktree), and the
/// button that starts it. Who follows it up is not asked: the assistant whose conversation it came from, else the
/// person's Gooko.
struct NewTaskSheet: View {
    @Bindable var appState: AppState
    let seed: NewTaskSeed
    /// Work started in a project: its session and the project, to go to.
    let onStarted: (_ session: String, _ project: String) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var text: String
    @State private var projectId = ""
    @State private var worktree = false
    @State private var busy = false
    @State private var errorText: String?
    @FocusState private var typing: Bool

    init(
        appState: AppState, seed: NewTaskSeed = NewTaskSeed(),
        onStarted: @escaping (_ session: String, _ project: String) -> Void
    ) {
        self.appState = appState
        self.seed = seed
        self.onStarted = onStarted
        let initial =
            seed.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
            ? (seed.text ?? "")
            : appState.draftStore.text(for: ComposerDraftStore.newSessionMessageKey)
        _text = State(initialValue: initial)
    }

    private var lists: [String] {
        [appState.homeConversationId].compactMap { $0 } + appState.assistants.map(\.conversationId)
    }
    /// The assistant that follows up what starts: the one it came from, else the person's Gooko.
    private var follower: String? {
        seed.who.flatMap { lists.contains($0) ? $0 : nil } ?? appState.homeConversationId
    }
    private var project: ProjectInfo? { appState.projects.first { $0.id == projectId } }
    private var typed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canSubmit: Bool { !typed.isEmpty && !busy && appState.connectionStatus == .connected }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    TextField(L10n.t("tasks.newWhat"), text: $text, axis: .vertical)
                        .lineLimit(3...10)
                        .font(GookoFont.body)
                        .focused($typing)
                        .padding(14)
                        .frame(minHeight: 100, alignment: .topLeading)
                        .background(
                            Color(.secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: 16, style: .continuous)
                        )
                        .padding(.horizontal, 20)

                    // Flat inline property pill bar: project and worktree with zero disclosure tap.
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            Menu {
                                Button {
                                    projectId = ""
                                    worktree = false
                                } label: {
                                    if project == nil {
                                        Label(L10n.t("tasks.newNoProject"), systemImage: "checkmark")
                                    } else {
                                        Text(L10n.t("tasks.newNoProject"))
                                    }
                                }
                                ForEach(appState.projects) { item in
                                    Button {
                                        projectId = item.id
                                        worktree = item.worktree
                                    } label: {
                                        if item.id == projectId {
                                            Label(item.title, systemImage: "checkmark")
                                        } else {
                                            Text(item.title)
                                        }
                                    }
                                }
                            } label: {
                                propertyPill(
                                    project?.title ?? L10n.t("newSession.project"),
                                    systemImage: project != nil ? "folder.fill" : "folder",
                                    active: project != nil)
                            }

                            if project?.hasGit == true {
                                Button {
                                    worktree.toggle()
                                } label: {
                                    propertyPill(
                                        L10n.t("newSession.worktreeToggle"),
                                        systemImage: "arrow.triangle.branch",
                                        active: worktree)
                                }
                                .buttonStyle(.pressable)
                                .accessibilityAddTraits(worktree ? .isSelected : [])
                            }
                        }
                    }
                    .contentMargins(.horizontal, 20, for: .scrollContent)

                    if let follower, follower != appState.homeConversationId {
                        Text(L10n.t("tasks.followedBy", appState.taskListName(follower)))
                            .font(GookoFont.meta)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 20)
                    }

                    if appState.connectionStatus != .connected {
                        Label(L10n.t("tasks.offlineDraftHint"), systemImage: "wifi.slash")
                            .font(GookoFont.meta)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 20)
                    }

                    if let errorText {
                        Label(errorText, systemImage: "exclamationmark.circle")
                            .font(GookoFont.meta)
                            .foregroundStyle(.red)
                            .padding(.horizontal, 20)
                    }
                }
                .padding(.top, 8)
                .padding(.bottom, 16)
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(L10n.t("tasks.new"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel")) { dismiss() }.disabled(busy)
                }
            }
            .safeAreaInset(edge: .bottom) {
                let fill = Color(uiColor: ChatPalette.composerActionFill)
                let label = Color(uiColor: ChatPalette.composerActionIcon)
                Button {
                    Task { await submit() }
                } label: {
                    Group {
                        if busy {
                            ProgressView().tint(label)
                        } else {
                            Text(L10n.t("tasks.startAction"))
                                .font(GookoFont.secondarySemibold)
                                .foregroundStyle(canSubmit ? label : label.opacity(0.45))
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: GookoButton.sheetMinHeight)
                    .contentShape(Capsule())
                }
                .buttonStyle(.glassProminent)
                .tint(fill)
                .disabled(!canSubmit)
                .padding(.horizontal, 20)
                .padding(.bottom, 12)
            }
            .onAppear {
                if let presetProject = seed.project,
                    let found = appState.projects.first(where: { $0.id == presetProject })
                {
                    projectId = found.id
                    worktree = found.worktree
                }
                typing = true
            }
            .onChange(of: text) { _, value in
                if seed.text == nil {
                    appState.draftStore.setText(value, for: ComposerDraftStore.newSessionMessageKey)
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func propertyPill(_ title: String, systemImage: String, active: Bool) -> some View {
        Label(title, systemImage: systemImage)
            .font(GookoFont.secondaryMedium)
            .padding(.horizontal, 12)
            .frame(minHeight: GookoButton.pillMinHeight)
            .background(
                active ? Color(.tertiarySystemFill) : Color(.secondarySystemBackground),
                in: Capsule()
            )
            .foregroundStyle(active ? .primary : .secondary)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
    }

    private func submit() async {
        guard !typed.isEmpty, !busy else { return }
        busy = true
        errorText = nil
        defer { busy = false }
        do {
            if let project {
                var params: [String: JSONValue] = ["project": .string(project.id), "message": .string(typed)]
                if let follower { params["list"] = .string(follower) }
                if project.hasGit { params["worktree"] = .bool(worktree) }
                let answer = try await appState.request(method: "create_session", params: params, timeout: .seconds(45))
                guard let id = answer?["conversation"]?.stringValue, !id.isEmpty else {
                    errorText = L10n.t("error.newTaskNoId")
                    return
                }
                finished()
                onStarted(id, project.id)
                return
            }
            let (title, summary) = TaskText.titleAndSummary(typed)
            var params: [String: JSONValue] = ["title": .string(title), "owner": .string("assistant")]
            if let summary { params["summary"] = .string(summary) }
            if let follower { params["list"] = .string(follower) }
            _ = try await appState.request(method: "task_save", params: params, timeout: .seconds(45))
            finished()
        } catch {
            errorText = error.localizedDescription
        }
    }

    private func finished() {
        if seed.text == nil {
            appState.draftStore.clear(for: ComposerDraftStore.newSessionMessageKey)
        }
        dismiss()
    }
}
