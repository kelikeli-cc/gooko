import SwiftUI

/// The search tab (`Tab(role: .search)`): the recent sessions while nothing is typed, filtered by project first and
/// by the kind of result second, then what the host found (`HomeSearch.swift`).
struct SearchTabView: View {
    @Bindable var appState: AppState
    @Binding var path: [HomeRoute]

    @State private var searchText = ""
    @State private var scope: HomeSearchScope = .all
    @State private var project: String?
    @State private var response: SearchResponse = .empty
    @State private var offline = false
    @State private var isLoading = false
    @State private var desk = TaskDesk()

    private var query: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Typed, or a kind the host has to be asked for even with nothing typed.
    private var asksHost: Bool {
        !query.isEmpty || scope == .links || scope == .work || scope == .files
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    HomeSearchFilterBar(
                        projects: appState.projects,
                        project: $project,
                        scope: $scope,
                        isLoading: isLoading,
                        isOffline: offline,
                        indexing: response.indexing
                    )
                    .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 8, trailing: 0))
                    .listRowSeparator(.hidden)
                    .listRowBackground(Color.clear)
                }
                .listSectionSeparator(.hidden)
                HomeSearchResults(
                    appState: appState,
                    query: query,
                    project: project,
                    scope: scope,
                    response: response,
                    onOpen: { path.append($0) },
                    onOpenTask: { desk.detail = $0 }
                )
            }
            .listStyle(.plain)
            .listSectionSpacing(.compact)
            .scrollDismissesKeyboard(.interactively)
            .overlay { emptyState }
            .navigationTitle(L10n.t("common.search"))
            .toolbarTitleDisplayMode(.inlineLarge)
            .navigationDestination(for: HomeRoute.self) { route in
                HomeDestination(appState: appState, route: route, path: $path)
            }
            .taskDesk(desk, appState: appState, listName: appState.taskListName)
        }
        .searchable(text: $searchText, prompt: L10n.t("common.search"))
        // The tab stays alive: a project removed meanwhile stops filtering, and a reconnect asks the host again.
        .onChange(of: appState.projects.map(\.id)) { _, ids in
            if let picked = project, !ids.contains(picked) { project = nil }
        }
        .task(id: "\(query)|\(scope.rawValue)|\(project ?? "")|\(appState.connectionStatus == .connected)") {
            guard asksHost else {
                response = .empty
                offline = false
                isLoading = false
                return
            }
            isLoading = true
            if !query.isEmpty {
                try? await Task.sleep(for: .milliseconds(160))
            }
            guard !Task.isCancelled else { return }
            let result = await appState.search(
                query: query,
                scope: "all",
                kinds: scope.kinds,
                project: project,
                includeArchived: true,
                limit: scope == .all ? 18 : 30
            )
            guard !Task.isCancelled else { return }
            response = result.response
            offline = result.offline
            isLoading = false
        }
    }

    @ViewBuilder
    private var emptyState: some View {
        if asksHost {
            if !isLoading && nothingFound {
                if query.isEmpty {
                    ContentUnavailableView(L10n.t("home.empty.noMatches"), systemImage: "magnifyingglass")
                } else {
                    ContentUnavailableView.search(text: query)
                }
            }
        } else if scope == .messages {
            ContentUnavailableView(L10n.t("home.empty.searchPrompt"), systemImage: "magnifyingglass")
        } else if HomeSearchResults.recentSessions(appState.conversations, project: project).isEmpty
            && HomeSearchResults.recentSessionlessTasks(
                appState.tasks, conversations: appState.conversations, project: project
            ).isEmpty
        {
            ContentUnavailableView(L10n.t("home.empty.noConversations"), systemImage: "bubble.left")
        }
    }

    private var nothingFound: Bool {
        let localTasks =
            (scope == .all || scope == .sessions)
            && !HomeSearchResults.matchingTasks(
                appState.tasks, conversations: appState.conversations, project: project, query: query
            ).isEmpty
        return !localTasks
            && !response.conversations.contains { $0.kind == "session" }
            && response.entities.isEmpty
            && response.messages.isEmpty
    }
}
