import SwiftUI

// Search on the home screen, after Cursor's: picked up where the owner left off (the recent sessions before anything
// is typed), filtered first by project, and the kind of result (messages, links, PR, files) a quieter second choice.
// Conversations found look like the rows of the lists they come from.

enum HomeSearchScope: String, CaseIterable, Identifiable {
    case all
    case sessions
    case work
    case links
    case files
    case messages

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: L10n.t("common.all")
        case .sessions: L10n.t("tasks.title")
        case .work: "PR & JIRA"
        case .links: L10n.t("common.links")
        case .files: L10n.t("common.files")
        case .messages: L10n.t("common.messages")
        }
    }

    /// "All" is sessions, PRs and issues, links and files; messages only when asked for.
    var kinds: [String] {
        switch self {
        case .all: ["conversation", "pr", "ticket", "link", "file"]
        case .sessions: ["conversation"]
        case .work: ["pr", "ticket"]
        case .links: ["link"]
        case .files: ["file"]
        case .messages: ["message"]
        }
    }
}

/// The project chips (all + each project) and, at their end, the kind-of-result menu.
struct HomeSearchFilterBar: View {
    let projects: [ProjectInfo]
    @Binding var project: String?
    @Binding var scope: HomeSearchScope
    let isLoading: Bool
    let isOffline: Bool
    let indexing: SearchIndexingProgress?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        chip(L10n.t("common.all"), active: project == nil) { project = nil }
                        ForEach(projects) { item in
                            chip(item.title, active: project == item.id) { project = item.id }
                        }
                    }
                    .padding(.leading, 16)
                    .padding(.trailing, 4)
                }
                if isLoading {
                    ProgressView()
                        .controlSize(.mini)
                } else if isOffline {
                    Text(L10n.t("common.offline"))
                        .font(GookoFont.badgeMedium)
                        .foregroundStyle(.orange)
                }
                Menu {
                    Picker(L10n.t("common.type"), selection: $scope) {
                        ForEach(HomeSearchScope.allCases) { item in
                            Text(item.label).tag(item)
                        }
                    }
                } label: {
                    HStack(spacing: 3) {
                        Text(scope == .all ? L10n.t("common.type") : scope.label)
                        Image(systemName: "chevron.down")
                            .font(GookoFont.badgeSemibold)
                    }
                    .font(GookoFont.secondary)
                    .foregroundStyle(scope == .all ? .secondary : .primary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                }
                .padding(.trailing, 8)
            }

            if let indexing {
                Text(L10n.t("search.indexing", indexing.done, indexing.total))
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 16)
            }
        }
    }

    private func chip(_ title: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(GookoFont.secondaryMedium)
                .foregroundStyle(active ? Color(.systemBackground) : Color.primary)
                .padding(.horizontal, 13)
                .frame(minHeight: 34)
                .background(active ? Color.primary : Color(.secondarySystemFill), in: Capsule())
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// What the search shows: the recent sessions while nothing is typed, else what the host found.
struct HomeSearchResults: View {
    let appState: AppState
    let query: String
    let project: String?
    let scope: HomeSearchScope
    let response: SearchResponse
    let onOpen: (HomeRoute) -> Void
    let onOpenTask: (TaskInfo) -> Void
    @Environment(\.openURL) private var openURL

    /// Sessions by last activity, of the picked project (or all, then each says its project).
    nonisolated static func recentSessions(_ conversations: [ConversationInfo], project: String?) -> [ConversationInfo]
    {
        Array(
            conversations
                .filter { $0.kind == "session" && $0.setup != "archived" && (project == nil || $0.project == project) }
                .sorted { $0.updatedAt > $1.updatedAt }
                .prefix(15)
        )
    }

    /// Open tasks without a live session, sorted by last update (shown in empty-query browse mode too).
    nonisolated static func recentSessionlessTasks(
        _ tasks: [TaskInfo], conversations: [ConversationInfo], project: String?
    ) -> [TaskInfo] {
        let liveIds = Set(conversations.map(\.id))
        return Array(
            tasks
                .filter { task in
                    guard !task.isDone, task.sessionId == nil || !liveIds.contains(task.sessionId!) else {
                        return false
                    }
                    return project == nil || task.project == project
                }
                .sorted { $0.updatedAt > $1.updatedAt }
                .prefix(10)
        )
    }

    var body: some View {
        if query.isEmpty && (scope == .all || scope == .sessions) {
            let recent = Self.recentSessions(appState.conversations, project: project)
            let looseTasks = Self.recentSessionlessTasks(
                appState.tasks, conversations: appState.conversations, project: project)
            if !recent.isEmpty || !looseTasks.isEmpty {
                Section {
                    ForEach(recent) {
                        conversationLink(id: $0.id, archived: false, title: $0.title, live: $0, hit: nil)
                    }
                    ForEach(looseTasks) { task in
                        taskRowButton(task)
                    }
                } header: {
                    header(L10n.t("common.recent"))
                }
                .listSectionSeparator(.hidden)
            }
        } else {
            results
        }
    }

    private func taskRowButton(_ task: TaskInfo) -> some View {
        Button {
            onOpenTask(task)
        } label: {
            HStack(spacing: 10) {
                TaskMark(attention: task.attention)
                VStack(alignment: .leading, spacing: 2) {
                    Text(task.title).font(GookoFont.body).foregroundStyle(.primary).lineLimit(1)
                    if let summary = task.summary, !summary.isEmpty {
                        Text(summary).font(GookoFont.secondary).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .gookoListRow()
    }

    /// Open tasks without a live session matching `query` (for local instant results alongside server hits).
    static func matchingTasks(
        _ tasks: [TaskInfo], conversations: [ConversationInfo], project: String?, query: String
    ) -> [TaskInfo] {
        let qLower = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !qLower.isEmpty else { return [] }
        let liveIds = Set(conversations.map(\.id))
        return tasks.filter { task in
            guard !task.isDone, task.sessionId == nil || !liveIds.contains(task.sessionId!) else {
                return false
            }
            if let project, task.project != project { return false }
            return task.title.lowercased().contains(qLower)
                || (task.summary?.lowercased().contains(qLower) ?? false)
        }
    }

    @ViewBuilder
    private var results: some View {
        let workEntities = response.entities.filter { $0.kind == "pr" || $0.kind == "ticket" }
        let linkEntities = response.entities.filter { $0.kind == "link" }
        let fileEntities = response.entities.filter { $0.kind == "file" }

        // Tasks and sessions: server session hits plus open tasks without a live session.
        let sessionHits = response.conversations.filter { $0.kind == "session" }
        let taskHits = Self.matchingTasks(
            appState.tasks, conversations: appState.conversations, project: project, query: query)
        if (scope == .all || scope == .sessions) && (!sessionHits.isEmpty || !taskHits.isEmpty) {
            Section {
                ForEach(sessionHits) { hit in
                    let live = hit.archived ? nil : appState.conversations.first { $0.id == hit.id }
                    conversationLink(id: hit.id, archived: hit.archived, title: hit.title, live: live, hit: hit)
                }
                ForEach(taskHits) { task in
                    taskRowButton(task)
                }
            } header: {
                header(L10n.t("tasks.title"))
            }
            .listSectionSeparator(.hidden)
        }
        entitySection("PR & JIRA", workEntities)
        entitySection(L10n.t("common.links"), linkEntities)
        entitySection(L10n.t("common.files"), fileEntities)
        if !response.messages.isEmpty {
            Section {
                ForEach(response.messages) { hit in
                    NavigationLink(
                        value: HomeRoute.conversation(
                            hit.conversationId, jumpSeq: hit.seq, archived: hit.archived,
                            archivedTitle: hit.conversationTitle)
                    ) {
                        SearchMessageHitRow(hit: hit)
                    }
                    .navigationLinkIndicatorVisibility(.hidden)
                    .gookoListRow()
                }
            } header: {
                header(L10n.t("common.messages"))
            }
            .listSectionSeparator(.hidden)
        }
    }

    /// A conversation as its list shows it (a live one), or the found record (an archived one).
    private func conversationLink(
        id: String, archived: Bool, title: String, live: ConversationInfo?, hit: SearchConversationHit?
    ) -> some View {
        NavigationLink(value: HomeRoute.conversation(id, jumpSeq: nil, archived: archived, archivedTitle: title)) {
            if let live {
                ConversationRow(
                    conversation: live,
                    projectBadgeTitle: project == nil ? projectTitle(live.project) : nil,
                    draftPreview: appState.draftStore.draftPreview(for: live.id)
                )
            } else if let hit {
                SearchConversationHitRow(hit: hit, projectTitle: projectTitle(hit.project))
            }
        }
        .navigationLinkIndicatorVisibility(.hidden)
        .gookoListRow(
            leading: live != nil ? ConversationRow.sessionLeadingInset : 16,
            separatorFrom: live != nil ? ConversationRow.sessionSeparatorInset : 42)
    }

    @ViewBuilder
    private func entitySection(_ title: String, _ entities: [SearchEntityHit]) -> some View {
        if !entities.isEmpty {
            Section {
                ForEach(entities) { entityRow($0) }
            } header: {
                header(title)
            }
            .listSectionSeparator(.hidden)
        }
    }

    private func entityRow(_ entity: SearchEntityHit) -> some View {
        let route = HomeRoute.conversation(
            entity.conversationId,
            jumpSeq: entity.seq > 0 ? entity.seq : nil,
            archived: entity.archived,
            archivedTitle: entity.conversationTitle
        )
        return HStack(spacing: 8) {
            NavigationLink(value: route) {
                SearchEntityHitRow(entity: entity)
            }
            .navigationLinkIndicatorVisibility(.hidden)

            if let urlStr = entity.url, let url = URL(string: urlStr) {
                Button {
                    openURL(url)
                } label: {
                    Image(systemName: "arrow.up.right.square")
                        .font(GookoFont.secondaryMedium)
                        .foregroundStyle(.secondary)
                        .frame(width: 30, height: 30)
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(L10n.t("search.openInBrowser"))
            }
        }
        .gookoListRow(separatorFrom: 42)
        .contextMenu {
            if let urlStr = entity.url, let url = URL(string: urlStr) {
                Button {
                    UIPasteboard.general.string = urlStr
                } label: {
                    Label(L10n.t("search.copyLink"), systemImage: "doc.on.doc")
                }
                Button {
                    openURL(url)
                } label: {
                    Label(L10n.t("search.openInBrowser"), systemImage: "safari")
                }
            } else {
                Button {
                    UIPasteboard.general.string = entity.key
                } label: {
                    Label(
                        entity.kind == "file" ? L10n.t("search.copyPath") : L10n.t("search.copyId"),
                        systemImage: "doc.on.doc")
                }
            }
            Button {
                onOpen(route)
            } label: {
                Label(L10n.t("search.jumpToMessage"), systemImage: "bubble.left")
            }
        }
    }

    private func projectTitle(_ id: String?) -> String? {
        guard let id else { return nil }
        return appState.projects.first { $0.id == id }?.title
    }

    private func header(_ title: String) -> some View {
        gookoListHeader(title)
    }
}

struct SearchConversationHitRow: View {
    let hit: SearchConversationHit
    let projectTitle: String?

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: hit.kind == "main" || hit.kind == "assistant" ? "sparkles" : "bubble.left")
                .font(GookoFont.secondaryMedium)
                .foregroundStyle(.secondary)
                .frame(width: 30, height: 30)
                .background(Color(.secondarySystemFill), in: Circle())

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(hit.title)
                        .font(GookoFont.bodyMedium)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if hit.archived {
                        Text(L10n.t("common.archived"))
                            .font(GookoFont.badgeMedium)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Color(.tertiarySystemFill), in: Capsule())
                    }
                }
                let cleanPreview = hit.preview.map(ConversationRow.plainPreview)
                let sub = [projectTitle, hit.branch, cleanPreview].compactMap { $0?.isEmpty == false ? $0 : nil }
                    .joined(separator: " / ")
                if !sub.isEmpty {
                    Text(sub)
                        .font(GookoFont.meta)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 4)
            Text(ConversationRow.compactRelativeTime(fromMillis: hit.updatedAt))
                .font(GookoFont.metaDigits)
                .foregroundStyle(.secondary)
        }
    }
}

struct SearchEntityHitRow: View {
    let entity: SearchEntityHit

    var body: some View {
        HStack(spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color(.secondarySystemFill))
                    .frame(width: 30, height: 30)
                if let brand = ChatLinkIcon.fromServerKind(entity.iconKind) {
                    ChatLinkBrandView(icon: brand, size: 16)
                } else {
                    Image(systemName: fallbackSystemImage)
                        .font(GookoFont.secondaryMedium)
                        .foregroundStyle(.secondary)
                }
            }

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(entity.title)
                        .font(GookoFont.secondaryMedium)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if let state = entity.prState {
                        Text(state)
                            .font(GookoFont.badgeSemibold)
                            .foregroundStyle(state == "MERGED" ? .purple : state == "OPEN" ? .green : .secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1.5)
                            .background(Color(.tertiarySystemFill), in: Capsule())
                    } else if entity.archived {
                        Text(L10n.t("common.archived"))
                            .font(GookoFont.badge)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1.5)
                            .background(Color(.tertiarySystemFill), in: Capsule())
                    } else if entity.count > 1 {
                        Text("×\(entity.count)")
                            .font(GookoFont.badgeDigits)
                            .foregroundStyle(.secondary)
                    }
                }
                let meta = [entity.subtitle, entity.conversationTitle].compactMap { $0?.isEmpty == false ? $0 : nil }
                    .joined(separator: " / ")
                HStack(spacing: 4) {
                    Text(meta)
                        .font(GookoFont.meta)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Text(ConversationRow.compactRelativeTime(fromMillis: entity.timestampMs))
                        .font(GookoFont.metaDigits)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private var fallbackSystemImage: String {
        switch entity.iconKind {
        case "image": return "photo"
        case "code": return "chevron.left.forwardslash.chevron.right"
        default: break
        }
        switch entity.kind {
        case "pr": return "arrow.triangle.pull"
        case "ticket": return "ticket"
        case "file": return "doc"
        default: return "link"
        }
    }
}

struct SearchMessageHitRow: View {
    let hit: SearchMessageHit

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                Text(hit.conversationTitle)
                    .font(GookoFont.metaSemibold)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                if hit.archived {
                    Text(L10n.t("common.archived"))
                        .font(GookoFont.badge)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                }
                Text(roleLabel)
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                Spacer(minLength: 4)
                Text(ConversationRow.compactRelativeTime(fromMillis: hit.timestampMs))
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(.secondary)
            }
            Text(highlightedAttributedSnippet)
                .font(GookoFont.secondary)
                .foregroundStyle(.primary)
                .lineLimit(2)
        }
    }

    private var roleLabel: String {
        switch hit.role {
        case "user": L10n.t("common.you")
        case "assistant": L10n.t("common.assistant")
        case "tool": L10n.t("common.tool")
        default: L10n.t("common.notice")
        }
    }

    private var highlightedAttributedSnippet: AttributedString {
        let nsText = hit.snippet as NSString
        var attr = AttributedString(hit.snippet)
        for span in hit.highlights where span.count == 2 {
            let start = max(0, min(nsText.length, span[0]))
            let end = max(start, min(nsText.length, span[1]))
            guard end > start else { continue }
            let nsRange = NSRange(location: start, length: end - start)
            guard let stringRange = Range(nsRange, in: hit.snippet),
                let lower = AttributedString.Index(stringRange.lowerBound, within: attr),
                let upper = AttributedString.Index(stringRange.upperBound, within: attr)
            else { continue }
            attr[lower..<upper].font = GookoFont.secondarySemibold
            attr[lower..<upper].backgroundColor = Color.accentColor.opacity(0.18)
        }
        return attr
    }
}
