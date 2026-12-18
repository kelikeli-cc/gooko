import SwiftUI

enum HomeRoute: Hashable {
    /// A project's page (Home's second level), or `TaskMap.noProjectId` for what is in none.
    case project(String)
    case conversation(String, jumpSeq: Int? = nil, archived: Bool = false, archivedTitle: String? = nil)
}

/// Home, the first tab: the assistants, then every project, the most recently active first (and "No project" last) — the
/// first of two levels;
/// a project opens to its tasks (`ProjectSessionsView`).
struct HomeShellView: View {
    @Bindable var appState: AppState
    @Binding var path: [HomeRoute]
    let onOpenSettings: () -> Void
    let onNewTask: () -> Void
    @State private var showAllAssistants = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let assistants = appState.conversations.homeAssistants
        let projects = HomeProjectItem.build(
            projects: appState.projects.map { ($0.id, $0.title) }, tasks: appState.tasks,
            conversations: appState.conversations, noProjectTitle: L10n.t("home.noProject"))
        let isConnected = appState.connectionStatus == .connected
        let hasUnread = appState.conversations.contains { $0.setup != "archived" && $0.unread }

        NavigationStack(path: $path) {
            List {
                // Only states that need the owner (re-pair). Connecting and offline sit quietly under the title.
                if appState.connectionStatus.isTerminalError {
                    Section {
                        connectionBanner
                            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 8, trailing: 16))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                    }
                    .listSectionSeparator(.hidden)
                }
                if appState.serverCompat != .ok {
                    Section {
                        ServerCompatNotice(compat: appState.serverCompat, owner: appState.isOwner)
                            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 8, trailing: 16))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                    }
                    .listSectionSeparator(.hidden)
                }

                if !assistants.isEmpty {
                    assistantSection(assistants, isConnected: isConnected)
                    if !projects.isEmpty {
                        projectSection(projects, isConnected: isConnected)
                    }
                }
            }
            // The system list as it is: its own background and press highlight (a clear row background turns that off).
            .listStyle(.plain)
            .listSectionSpacing(.compact)
            .contentMargins(.bottom, 16, for: .scrollContent)
            .overlay {
                if assistants.isEmpty {
                    if appState.connectionStatus.isTerminalError {
                        EmptyView()  // the banner above says what to do
                    } else if appState.presentedStatus == .connected {
                        ContentUnavailableView(L10n.t("home.empty.noProjects"), systemImage: "tray")
                    } else {
                        ContentUnavailableView(
                            L10n.t("home.empty.connecting"), systemImage: "antenna.radiowaves.left.and.right")
                    }
                }
            }
            // Awaited, so the spinner stays until the connection is checked; it never tears down a working socket.
            .refreshable {
                await appState.refresh()
            }
            .navigationTitle("Gooko")
            .navigationSubtitle(inlineSubtitle)
            .toolbarTitleDisplayMode(.inlineLarge)
            .navigationDestination(for: HomeRoute.self) { route in
                HomeDestination(appState: appState, route: route, path: $path)
            }
            .toolbar {
                // Like Telegram's title: nothing while things work; a quiet status only once a drop outlasts the grace period.
                // Tapping it reconnects at once (pull to refresh does too).
                if appState.presentedStatus == .connecting || appState.presentedStatus == .offline {
                    ToolbarItem(placement: .largeSubtitle) {
                        Button {
                            appState.reconnectNow()
                        } label: {
                            HStack(spacing: 6) {
                                ProgressView()
                                    .controlSize(.mini)
                                Text(
                                    appState.presentedStatus == .offline
                                        ? L10n.t("status.waitingNetwork") : L10n.t("status.connecting")
                                )
                                .font(GookoFont.secondary)
                                .foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.pressable)
                        .disabled(appState.connectionStatus.isTerminalError)
                        .accessibilityElement(children: .combine)
                        .accessibilityHint(L10n.t("home.reconnectHint"))
                    }
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if hasUnread {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            let ids = appState.conversations
                                .filter { $0.setup != "archived" && $0.unread }
                                .map(\.id)
                            appState.markAllRead(conversations: ids)
                        } label: {
                            Image(systemName: "text.badge.checkmark")
                        }
                        .disabled(!isConnected)
                        .accessibilityLabel(L10n.t("home.markAllRead"))
                    }
                    Button(action: onOpenSettings) {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel(L10n.t("settings.title"))
                }
                ToolbarSpacer(.fixed, placement: .topBarTrailing)
                ToolbarItem(placement: .topBarTrailing) {
                    // The one way a task starts (always openable so thoughts can be drafted offline).
                    Button(action: onNewTask) {
                        Image(systemName: "square.and.pencil")
                    }
                    .accessibilityLabel(L10n.t("tasks.new"))
                }
            }
        }
    }

    private func assistantSection(_ assistants: [ConversationInfo], isConnected: Bool) -> some View {
        let split = splitAssistants(assistants)
        let visibleAssistants = showAllAssistants ? split.primary + split.overflow : split.primary
        return Section {
            ForEach(visibleAssistants) { conv in
                let assistant = appState.assistants.first(where: { $0.conversationId == conv.id })
                NavigationLink(value: HomeRoute.conversation(conv.id)) {
                    ConversationRow(
                        conversation: conv,
                        assistantAvatar: assistant?.avatar,
                        draftPreview: appState.draftStore.draftPreview(for: conv.id)
                    )
                }
                .navigationLinkIndicatorVisibility(.hidden)
                .gookoListRow(separatorFrom: ConversationRow.separatorInset)
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                    if conv.unread && isConnected {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            appState.markRead(conversation: conv.id)
                        } label: {
                            Label(L10n.t("home.markRead"), systemImage: "checkmark.bubble")
                        }
                        .tint(.blue)
                    }
                }
                .conversationContextMenu(
                    conversation: conv,
                    assistantAvatar: assistant?.avatar,
                    appState: appState,
                    onOpen: { path.append(HomeRoute.conversation(conv.id)) }
                )
            }
            if !showAllAssistants && !split.overflow.isEmpty {
                Button {
                    if reduceMotion {
                        showAllAssistants = true
                    } else {
                        withAnimation(.snappy(duration: 0.22)) { showAllAssistants = true }
                    }
                } label: {
                    Text(L10n.plural("home.moreAssistants", count: split.overflow.count))
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.pressable)
                .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            }
        }
        .listSectionSeparator(.hidden)
    }

    private func projectSection(_ projects: [HomeProjectItem], isConnected: Bool) -> some View {
        Section {
            ForEach(projects) { item in
                NavigationLink(value: HomeRoute.project(item.id)) {
                    HomeProjectRow(item: item)
                }
                .navigationLinkIndicatorVisibility(.hidden)
                .gookoListRow(separatorFrom: ConversationRow.separatorInset)
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                    let unread = item.unreadSessionIds
                    if !unread.isEmpty && isConnected {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            appState.markAllRead(conversations: unread)
                        } label: {
                            Label(L10n.t("home.markRead"), systemImage: "checkmark.bubble")
                        }
                        .tint(.blue)
                    }
                }
            }
        } header: {
            gookoListHeader(L10n.t("home.section.projects"))
        }
        .listSectionSeparator(.hidden)
    }

    /// Shown only for states automatic reconnects cannot fix (revoked, bad credential, certificate changed).
    private var connectionBanner: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(appState.connectionStatus.displayLabel, systemImage: "exclamationmark.triangle.fill")
                .font(GookoFont.secondarySemibold)
                .foregroundStyle(.orange)
            Text(L10n.t("home.terminalBanner"))
                .font(GookoFont.meta)
                .foregroundStyle(.secondary)
            Button(action: onOpenSettings) {
                Text(L10n.t("home.repairAction"))
                    .font(GookoFont.metaSemibold)
                    .foregroundStyle(Color(uiColor: ChatPalette.composerActionIcon))
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .tint(Color(uiColor: ChatPalette.composerActionFill))
            .controlSize(.small)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var inlineSubtitle: String {
        if appState.presentedStatus == .offline { return L10n.t("status.waitingNetwork") }
        if appState.presentedStatus == .connecting { return L10n.t("status.connecting") }
        return ""
    }

    private func splitAssistants(_ list: [ConversationInfo]) -> (
        primary: [ConversationInfo], overflow: [ConversationInfo]
    ) {
        guard list.count > 3 else { return (list, []) }
        var primary: [ConversationInfo] = []
        var quiet: [ConversationInfo] = []
        for conv in list {
            let hasDraft = !(appState.draftStore.draftPreview(for: conv.id)?.isEmpty ?? true)
            if conv.kind == "main" || conv.unread || conv.isBusy || hasDraft {
                primary.append(conv)
            } else {
                quiet.append(conv)
            }
        }
        while primary.count < 3, !quiet.isEmpty {
            primary.append(quiet.removeFirst())
        }
        return (primary, quiet)
    }
}

extension [ConversationInfo] {
    /// The assistants as Home lists them: the person's Gooko first, then the rest by latest activity.
    var homeAssistants: [ConversationInfo] {
        filter { conv in
            conv.setup != "archived" && (conv.kind == "main" || conv.kind == "assistant")
        }
        .sorted { lhs, rhs in
            if lhs.kind == "main" { return true }
            if rhs.kind == "main" { return false }
            return lhs.updatedAt > rhs.updatedAt
        }
    }
}

struct ConversationRow: View {
    let conversation: ConversationInfo
    var assistantAvatar: AvatarSpec? = nil
    var projectBadgeTitle: String? = nil
    var draftPreview: String? = nil
    /// One line of preview: session rows in a list of tasks and sessions. Assistant rows always keep two lines (space for
    /// both reserved, so every assistant row is the same height, as in a messenger's chat list).
    var compactPreview = false

    nonisolated static let avatarSize: CGFloat = 44
    nonisolated static let avatarGap: CGFloat = 12
    /// Leading inset of the row separator for avatar rows so hairlines align with the text column.
    nonisolated static let separatorInset: CGFloat = avatarSize + avatarGap

    /// Leading margin and status-gutter geometry for avatar-free session rows:
    /// 5 + 6 + 5 = 16pt so title text and hairlines align dead-flush with the 16pt navigation large title.
    nonisolated static let sessionLeadingInset: CGFloat = 5
    nonisolated static let sessionIndicatorSize: CGFloat = 6
    nonisolated static let sessionIndicatorGap: CGFloat = 5
    nonisolated static let sessionSeparatorInset: CGFloat = sessionIndicatorSize + sessionIndicatorGap

    private var isAssistant: Bool {
        conversation.kind == "main" || conversation.kind == "assistant"
    }

    private var isActive: Bool {
        conversation.isBusy
    }

    var body: some View {
        if isAssistant {
            assistantRow
        } else {
            sessionRow
        }
    }

    private var assistantRow: some View {
        HStack(alignment: .top, spacing: Self.avatarGap) {
            assistantAvatarView
                .frame(width: Self.avatarSize, height: Self.avatarSize)
                .padding(.top, 2)

            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .center, spacing: 8) {
                    Text(conversation.title)
                        .font(GookoFont.bodySemibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .layoutPriority(1)
                    Spacer(minLength: 4)
                    assistantTrailingMeta
                }
                previewView
            }
        }
    }

    /// Calm, avatar-free row for coding sessions: leading status dot gutter + full-width title/preview + quiet PR tag.
    /// Set like a task's row (medium title, 3pt to the line under it), as the two share a project's list.
    private var sessionRow: some View {
        HStack(alignment: .top, spacing: Self.sessionIndicatorGap) {
            Text(" ")
                .font(GookoFont.bodyMedium)
                .hidden()
                .frame(width: Self.sessionIndicatorSize)
                .overlay {
                    sessionLeadingIndicator
                        .frame(width: Self.sessionIndicatorSize, height: Self.sessionIndicatorSize)
                }

            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(conversation.title)
                        .font(GookoFont.bodyMedium)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .layoutPriority(1)
                    Spacer(minLength: 4)
                    sessionTrailingTime
                }

                previewView

                if (projectBadgeTitle?.isEmpty == false) || conversation.pr != nil {
                    HStack(spacing: 8) {
                        if let projectBadgeTitle, !projectBadgeTitle.isEmpty {
                            Text(projectBadgeTitle)
                                .font(GookoFont.metaMedium)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        if let pr = conversation.pr {
                            PrStatusTag(pr: pr)
                        }
                    }
                    .padding(.top, 1)
                }
            }
        }
    }

    @ViewBuilder
    private var sessionLeadingIndicator: some View {
        if conversation.setup == "failed" {
            Circle()
                .fill(.red)
                .accessibilityLabel(L10n.t("common.failed"))
        } else if isActive {
            QuietActivityDot(size: Self.sessionIndicatorSize)
        } else if conversation.unread {
            Circle()
                .fill(.blue)
                .accessibilityLabel(L10n.t("home.unreadA11y"))
        } else {
            Color.clear
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder
    private var previewView: some View {
        if let draftPreview, !draftPreview.isEmpty {
            (Text(L10n.t("home.draftTag")).foregroundStyle(.orange)
                + Text(draftPreview).foregroundStyle(.secondary))
                .font(GookoFont.secondary)
                .lineLimit(2, reservesSpace: isAssistant)
        } else if let previewText = displayPreview {
            Text(previewText)
                .font(GookoFont.secondary)
                .foregroundStyle(.secondary)
                .lineLimit(compactPreview && !isAssistant ? 1 : 2, reservesSpace: isAssistant)
        } else if isAssistant {
            // Nothing said yet: the same height as the rows around it.
            Text(verbatim: "")
                .font(GookoFont.secondary)
                .lineLimit(2, reservesSpace: true)
                .accessibilityHidden(true)
        }
    }

    private var displayPreview: String? {
        if let preview = conversation.preview, !preview.isEmpty {
            let cleaned = Self.plainPreview(preview)
            if !cleaned.isEmpty { return cleaned }
        }
        if conversation.setup == "preparing" {
            return L10n.t("home.setupPreparing")
        }
        if conversation.running {
            return L10n.t("home.running")
        }
        return nil
    }

    private var assistantAvatarView: some View {
        let isMain = conversation.kind == "main"
        return AvatarPicture(spec: isMain ? conversation.avatar : assistantAvatar, isMain: isMain) {
            Text(Self.monogram(for: conversation.title))
                .font(GookoFont.bodySemibold)
                .foregroundStyle(.primary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(uiColor: ChatPalette.assistantBubbleFill))
        }
        .clipShape(Circle())
        .overlay {
            Circle().strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5)
        }
    }

    /// Quiet top-right metadata for assistant rows: activity pulse or unread dot + relative timestamp.
    private var assistantTrailingMeta: some View {
        HStack(spacing: 6) {
            if isActive {
                QuietActivityDot()
            } else if conversation.unread {
                Circle()
                    .fill(.blue)
                    .frame(width: 7, height: 7)
                    .accessibilityLabel(L10n.t("home.unreadA11y"))
            }
            sessionTrailingTime
        }
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
    }

    @ViewBuilder
    private var sessionTrailingTime: some View {
        if conversation.setup == "failed" {
            Text(L10n.t("common.failed"))
                .font(GookoFont.metaMedium)
                .foregroundStyle(.red)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        } else {
            Text(Self.compactRelativeTime(fromMillis: conversation.updatedAt))
                .font(GookoFont.metaDigits)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        }
    }

    private static func monogram(for title: String) -> String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "A" }
        return String(trimmed.prefix(1)).uppercased()
    }

    static func plainPreview(_ raw: String) -> String {
        MarkdownPlainText.strip(raw, maxChars: 4096)
    }

    static func compactRelativeTime(fromMillis ms: Double) -> String {
        let date = Date(timeIntervalSince1970: ms / 1000)
        let seconds = Int(Date().timeIntervalSince(date))
        if seconds < 60 { return L10n.t("home.time.justNow") }
        let minutes = seconds / 60
        if minutes < 60 { return L10n.plural("home.time.minutesAgo", count: minutes) }
        let hours = minutes / 60
        if hours < 24 { return L10n.plural("home.time.hoursAgo", count: hours) }
        let days = hours / 24
        if days == 1 { return L10n.t("home.time.yesterday") }
        if days < 7 { return L10n.plural("home.time.daysAgo", count: days) }
        return date.formatted(.dateTime.locale(L10n.currentLocale).month(.defaultDigits).day(.defaultDigits))
    }
}

/// Whisper-quiet monochrome breathing dot for active conversations.
struct QuietActivityDot: View {
    var size: CGFloat = 6
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulsing = false

    var body: some View {
        Circle()
            .fill(Color.primary.opacity(0.55))
            .frame(width: size, height: size)
            .opacity(pulsing ? 0.22 : 1.0)
            .onAppear { updatePulse(active: scenePhase == .active) }
            .onDisappear { pulsing = false }
            .onChange(of: scenePhase) { _, phase in updatePulse(active: phase == .active) }
            .accessibilityLabel(L10n.t("home.runningA11y"))
    }

    private func updatePulse(active: Bool) {
        // Reduce Motion: a still dot.
        if active && !reduceMotion {
            withAnimation(.easeInOut(duration: 1.4).repeatForever(autoreverses: true)) {
                pulsing = true
            }
        } else {
            withAnimation(.linear(duration: 0.1)) {
                pulsing = false
            }
        }
    }
}
