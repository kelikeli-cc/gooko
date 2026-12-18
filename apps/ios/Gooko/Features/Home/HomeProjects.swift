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
    /// When anything in it last changed (ms); 0 when it is empty.
    var updatedAt: Double { (tasks + parked).map(\.updatedAt).max() ?? 0 }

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

/// A project row on Home, shaped like an assistant's: a folder badge the size of its avatar, the name and when anything in
/// it last changed, then one line of what is in it.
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

    /// The mark of the task it speaks for, then when anything in it last changed (as an assistant's row shows its last
    /// message). How many tasks it holds shows inside, not here.
    private var trailing: some View {
        HStack(spacing: 6) {
            if let lead = item.lead {
                TaskMark(attention: lead.attention)
            }
            if item.updatedAt > 0 {
                Text(ConversationRow.compactRelativeTime(fromMillis: item.updatedAt))
                    .font(GookoFont.metaDigits)
                    .foregroundStyle(.secondary)
            }
        }
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
    }
}
