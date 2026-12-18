import SwiftUI

/// The chat's title in the bar: for an assistant's chat in a stack, the title menu (`ChatSwitcherMenu`); for an active
/// session, a pill that opens its details; else the pill alone.
struct ChatTitleItem: View {
    @Bindable var appState: AppState
    let conversationId: String
    let info: ConversationInfo?
    let assistant: AssistantInfo?
    let archivedTitle: String?
    let isArchived: Bool
    /// Before a sheet covers the chat: the composer lets go of the keyboard.
    let onLeave: () -> Void
    let onOpenDetail: () -> Void
    @Environment(\.openNewTask) private var openNewTask
    @Environment(\.switchConversation) private var switchConversation
    @Environment(\.openTab) private var openTab

    var body: some View {
        let isAssistantChat = info?.kind == "main" || info?.kind == "assistant"
        if isAssistantChat && !isArchived, let switchConversation {
            let assistants = appState.conversations.homeAssistants
            Menu {
                ChatSwitcherMenu(
                    assistants: assistants,
                    currentId: conversationId,
                    draftIds: Set(
                        assistants.compactMap { conv in
                            appState.draftStore.draftPreview(for: conv.id)?.isEmpty == false ? conv.id : nil
                        }),
                    blocking: TaskInbox.badgeCount(appState.tasks),
                    onSwitch: { switchConversation($0) },
                    onOpenInbox: { openTab(.inbox) },
                    onNewTask: {
                        // The root's sheet: a link closes it, and the task opens under its project on Home.
                        onLeave()
                        openNewTask(
                            NewTaskSeed(project: info?.project, who: info?.kind == "assistant" ? conversationId : nil))
                    }
                )
            } label: {
                ChatHeaderTitlePill(
                    info: info, assistant: assistant, archivedTitle: archivedTitle, isArchived: isArchived, isMenu: true
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel(info?.title ?? L10n.t("chat.fallbackTitle"))
            .accessibilityHint(L10n.t("chat.switcher.a11yHint"))
        } else {
            let canOpenDetail = info?.kind == "session" && !isArchived
            ChatHeaderTitlePill(
                info: info,
                assistant: assistant,
                archivedTitle: archivedTitle,
                isArchived: isArchived,
                isTask: appState.tasks.contains { $0.sessionId == conversationId && !$0.isDone },
                onTap: canOpenDetail
                    ? {
                        onLeave()
                        onOpenDetail()
                    } : nil
            )
        }
    }
}

/// The title menu of an assistant's chat: every assistant (the one on screen ticked, with what is going on in each), then
/// the inbox and a new task, so moving on never needs Home first.
struct ChatSwitcherMenu: View {
    /// In Home's order (`homeAssistants`).
    let assistants: [ConversationInfo]
    let currentId: String
    let draftIds: Set<String>
    /// What has stopped on the person (the inbox tab's red badge).
    let blocking: Int
    let onSwitch: (String) -> Void
    let onOpenInbox: () -> Void
    let onNewTask: () -> Void

    var body: some View {
        Section {
            ForEach(assistants) { conv in
                // A toggle is how a menu item carries the system checkmark; the second text is its subtitle.
                Toggle(
                    isOn: Binding(
                        get: { conv.id == currentId },
                        set: { if $0 && conv.id != currentId { onSwitch(conv.id) } })
                ) {
                    Text(conv.title)
                    if let status = Self.status(of: conv, hasDraft: draftIds.contains(conv.id)) {
                        Text(status)
                    }
                }
            }
        }
        // Text only, no icons: an icon here would push these titles past the assistants' (the menu keeps a checkmark
        // column in front of every item).
        Section {
            Button(action: onOpenInbox) {
                Text(L10n.t("home.inbox"))
                if blocking > 0 {
                    Text(L10n.plural("chat.switcher.forYou", count: blocking))
                }
            }
            Button(L10n.t("tasks.new"), action: onNewTask)
        }
    }

    /// One word on what is going on in an assistant's conversation: working beats unread beats a draft.
    static func status(of conv: ConversationInfo, hasDraft: Bool) -> String? {
        if conv.isBusy { return L10n.t("home.running") }
        if conv.unread { return L10n.t("home.unreadA11y") }
        if hasDraft { return L10n.t("chat.switcher.draft") }
        return nil
    }
}

/// A chat the title menu switched to fades in where it stands (the switch itself is not animated: no push, nothing
/// moves). Over the chat's own canvas, so the fade never shows another background through it.
struct ChatSwitchFade: ViewModifier {
    let onShown: () -> Void
    @State private var opacity: Double

    init(fades: Bool, onShown: @escaping () -> Void) {
        self.onShown = onShown
        _opacity = State(initialValue: fades ? 0 : 1)
    }

    func body(content: Content) -> some View {
        content
            .opacity(opacity)
            .background(Color(uiColor: ChatPalette.canvasBackground).ignoresSafeArea())
            .onAppear {
                onShown()
                guard opacity < 1 else { return }
                // After the navigation update it appeared in, which runs with animations off.
                Task { @MainActor in withAnimation(.easeOut(duration: 0.18)) { opacity = 1 } }
            }
    }
}
