import SwiftUI

/// A project as Home lists it (the first of two levels, the map): its open
/// tasks in the map's order (`TaskMap`), those set aside apart. Every project, the most recently active first (as the
/// assistants above); empty ones after them by name; what is in none comes last, as "No project".
struct HomeProjectItem: Identifiable, Equatable {
    let id: String
    let title: String
    /// False for "No project".
    let isProject: Bool
    /// Open tasks not set aside, in the map's order: the first is the one its row speaks for.
    let tasks: [TaskInfo]
    /// Set aside, collected at the end of its page.
    let parked: [TaskInfo]
    /// Its tasks' sessions that have something unread.
    let unreadSessionIds: [String]

    var count: Int { tasks.count + parked.count }
    /// The task that most needs the person, if any is not set aside.
    var lead: TaskInfo? { tasks.first }
    /// When any of its tasks last changed (ms); 0 without one. Those set aside do not count: they are out of the way.
    var updatedAt: Double { tasks.map(\.updatedAt).max() ?? 0 }

    /// `projects`: id and title of each configured project. `noProjectTitle`: what "No project" is called.
    static func build(
        projects: [(id: String, title: String)], tasks: [TaskInfo], conversations: [ConversationInfo],
        noProjectTitle: String
    ) -> [HomeProjectItem] {
        let known = projects.map(\.id)
        let open = tasks.filter { !$0.isDone }
        let unread = Set(conversations.filter { $0.unread && $0.setup != "archived" }.map(\.id))
        func item(id: String, title: String, isProject: Bool) -> HomeProjectItem {
            let mine = open.filter { routeId(project: $0.project, projects: known) == id }
            return HomeProjectItem(
                id: id, title: title, isProject: isProject,
                tasks: TaskMap.ordered(mine),
                parked: mine.filter { $0.attention == .parked }.sorted(by: TaskInbox.before),
                unreadSessionIds: mine.compactMap { task in task.sessionId.flatMap { unread.contains($0) ? $0 : nil } })
        }
        let items = projects.map { item(id: $0.id, title: $0.title, isProject: true) }
            .sorted { lhs, rhs in
                if lhs.updatedAt != rhs.updatedAt { return lhs.updatedAt > rhs.updatedAt }
                return lhs.title.localizedStandardCompare(rhs.title) == .orderedAscending
            }
        let loose = item(id: TaskMap.noProjectId, title: noProjectTitle, isProject: false)
        return items + (loose.count > 0 ? [loose] : [])
    }

    /// Where a task or a session lives on Home: its project's page, or "No project".
    static func routeId(project: String?, projects: [String]) -> String {
        guard let project, projects.contains(project) else { return TaskMap.noProjectId }
        return project
    }
}

/// A project row on Home, shaped like an assistant's: a folder badge the size of its avatar, the name, then the task
/// that most needs the person: its mark, its time and its title.
struct HomeProjectRow: View {
    let item: HomeProjectItem

    var body: some View {
        HStack(alignment: .top, spacing: ConversationRow.avatarGap) {
            // "No project" is not the inbox (a tray): loose things, stacked.
            Image(systemName: item.isProject ? "folder.fill" : "rectangle.stack.fill")
                .font(GookoFont.bodyMedium)
                .foregroundStyle(.secondary)
                .frame(width: ConversationRow.avatarSize, height: ConversationRow.avatarSize)
                .background(Color(uiColor: ChatPalette.assistantBubbleFill), in: Circle())
                .overlay { Circle().strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5) }
                .padding(.top, 2)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .center, spacing: 8) {
                    Text(item.title)
                        .font(GookoFont.bodySemibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .layoutPriority(1)
                    Spacer(minLength: 4)
                    trailing
                }
                Text(summary)
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .contentShape(Rectangle())
        // The mark is drawn only: where the task it speaks for stands is said.
        .accessibilityValue(item.lead.map { TaskText.word($0.reason) } ?? "")
    }

    /// The task that most needs the person (the list is in that order); with all of it set aside, how many are.
    private var summary: String {
        if let lead = item.lead { return lead.title }
        if !item.parked.isEmpty { return L10n.plural("home.project.parked", count: item.parked.count) }
        return L10n.t("home.project.empty")
    }

    /// The mark and the time of the task named under it. How many tasks it holds shows inside, not here.
    @ViewBuilder
    private var trailing: some View {
        if let lead = item.lead {
            HStack(spacing: 6) {
                if let color = Self.markColor(lead.attention) {
                    Circle().fill(color)
                        .frame(width: 7, height: 7)
                        .accessibilityHidden(true)
                }
                Text(ConversationRow.compactRelativeTime(fromMillis: lead.updatedAt))
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(.secondary)
            }
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: false)
        }
    }

    /// Only what asks for the person has a mark here, simpler than `TaskMark` as no words explain it: red for what has
    /// stopped on them, blue for something to look at (an assistant's unread dot). Work under way needs nothing.
    static func markColor(_ attention: TaskAttention) -> Color? {
        switch attention {
        case .blocked: .red
        case .yours, .news: .blue
        case .running, .quiet, .parked, .done: nil
        }
    }
}
