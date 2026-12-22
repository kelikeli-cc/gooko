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
    /// The assistant with a button of its own beside this title (`ChatSwitchButton`), if any.
    let other: ConversationInfo?
    let onSearch: () -> Void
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
            // The one with a button shows its own news there.
            let hasNews = assistants.contains { $0.unread && $0.id != conversationId && $0.id != other?.id }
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
                    onSearch: other == nil ? nil : onSearch,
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
                    info: info, assistant: assistant, archivedTitle: archivedTitle, isArchived: isArchived,
                    isMenu: true,
                    hasNews: hasNews
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel(info?.title ?? L10n.t("chat.fallbackTitle"))
            .accessibilityValue(hasNews ? L10n.t("home.unreadA11y") : "")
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

/// Back, with how many other conversations have something unread.
struct ChatBackButton: View {
    let unread: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: "chevron.left")
                    .font(GookoFont.bodySemibold)
                Text(unread > 99 ? "99+" : "\(unread)")
                    .font(GookoFont.badgeSemibold)
                    .monospacedDigit()
                    .foregroundStyle(.white)
                    .padding(.horizontal, unread > 9 ? 5.5 : 0)
                    .frame(minWidth: 20, minHeight: 20)
                    .background(Color.blue, in: Capsule())
            }
        }
        .accessibilityLabel(L10n.t("chat.backWithUnread", unread))
    }
}

/// Beside the title of an assistant's chat: the assistant last talked with before this one, a tap away, with a dot when it
/// has something unread. The rest are in the title's menu.
struct ChatSwitchButton: View {
    let other: ConversationInfo
    let spec: AvatarSpec?
    @Environment(\.switchConversation) private var switchConversation

    var body: some View {
        Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            switchConversation?(other.id)
        } label: {
            // Set in the glass as the title's own picture is.
            AssistantAvatar(conversation: other, spec: spec, font: GookoFont.secondarySemibold)
                .frame(width: 32, height: 32)
                // The dot stands clear of the picture, whatever its color.
                .mask {
                    Rectangle()
                        .overlay(alignment: .topTrailing) {
                            if other.unread {
                                Circle().frame(width: 13, height: 13).offset(x: 2, y: -2).blendMode(.destinationOut)
                            }
                        }
                        .compositingGroup()
                }
                .overlay(alignment: .topTrailing) {
                    if other.unread { Circle().fill(.blue).frame(width: 9, height: 9) }
                }
                .frame(width: 44, height: 44)
                .glassEffect(.regular.interactive(), in: .circle)
                .overlay { Circle().strokeBorder(Color.primary.opacity(0.06), lineWidth: 0.5) }
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t("chat.switcher.to", other.title))
        .accessibilityValue(other.unread ? L10n.t("home.unreadA11y") : "")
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
    /// Search in this chat, when the bar has no button for it.
    let onSearch: (() -> Void)?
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
            if let onSearch { Button(L10n.t("chat.searchInChatA11y"), action: onSearch) }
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

/// A chat switched to from another one's bar fades in where it stands (the switch itself is not animated: no push, nothing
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
