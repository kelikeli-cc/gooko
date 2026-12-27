import SwiftUI

/// What waits to be started on the task screen: what the person asked to have noted, or what a scheduled task or an
/// assistant noticed. Starting it opens the conversation it becomes; a suggestion is turned down with a reason, a note is
/// only taken off.
struct SuggestionsSection: View {
    let title: String
    /// The ones shown.
    let suggestions: [SuggestionInfo]
    /// How many more wait behind a row that shows them.
    var hidden = 0
    let appState: AppState
    let desk: TaskDesk
    var onShowAll: () -> Void = {}
    let onDetail: (SuggestionInfo) -> Void
    let onOpen: (HomeRoute) -> Void

    var body: some View {
        let isConnected = appState.connectionStatus == .connected
        Section {
            ForEach(suggestions) { suggestion in
                Button {
                    onDetail(suggestion)
                } label: {
                    SuggestionRow(
                        suggestion: suggestion,
                        who: appState.filedUnder(project: suggestion.project, list: suggestion.list))
                }
                .buttonStyle(.pressable)
                .gookoListRow()
                // Not by a swipe all the way: it starts work.
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    if isConnected { startButton(suggestion).tint(.gray) }
                }
                .contextMenu {
                    if isConnected {
                        startButton(suggestion)
                        Divider()
                        SuggestionAnswers(suggestion: suggestion) { desk.request(appState, .suggestionsDismiss, $0) }
                    }
                }
            }
            if hidden > 0 {
                Button(action: onShowAll) {
                    Text(L10n.plural("tasks.moreSuggestions", count: hidden))
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.pressable)
                .gookoListRow()
            }
        } header: {
            gookoListHeader(title)
        }
        .listSectionSeparator(.hidden)
    }

    private func startButton(_ suggestion: SuggestionInfo) -> some View {
        Button {
            desk.start(appState, suggestion, onOpen: onOpen)
        } label: {
            Label(L10n.t("tasks.startAction"), systemImage: "play")
        }
    }
}

/// How a person says no, as the server takes it: why, for a suggestion; what they asked to note is only taken off.
struct SuggestionAnswers: View {
    let suggestion: SuggestionInfo
    let dismiss: ([String: JSONValue]) -> Void

    var body: some View {
        if suggestion.asked == true {
            Button(role: .destructive) {
                dismiss(["id": .string(suggestion.id)])
            } label: {
                Label(L10n.t("tasks.remove"), systemImage: "minus.circle")
            }
        } else {
            answer("irrelevant", L10n.t("tasks.suggestion.irrelevant"))
            answer("handled", L10n.t("tasks.suggestion.handled"))
            answer("later", L10n.t("tasks.suggestion.later"))
        }
    }

    private func answer(_ reason: String, _ word: String) -> some View {
        Button(word) { dismiss(["id": .string(suggestion.id), "reason": .string(reason)]) }
    }
}

/// A suggestion in the list, set like a task's row: its title, then its project (or whose list it would go on) and why now (failing that,
/// what was seen). The whole of it is in its card.
struct SuggestionRow: View {
    let suggestion: SuggestionInfo
    var who: String?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let why = [suggestion.why, suggestion.noticed].compactMap { $0 }.first { !$0.isEmpty }
        let second = [who, why].compactMap { $0 }.joined(separator: " · ")
        VStack(alignment: .leading, spacing: 3) {
            Text(suggestion.title)
                .font(GookoFont.bodyMedium)
                .foregroundStyle(.primary)
            if !second.isEmpty {
                Text(second)
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
            }
        }
        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// The card of what waits to be started: why now, what was noticed, how it would go, where it was seen; the button that
/// starts it, and how to say no.
struct SuggestionDetailSheet: View {
    @Bindable var appState: AppState
    /// The suggestion as it was when the sheet opened; shown as it is now while it still waits.
    let opened: SuggestionInfo
    /// Started: on to the conversation it became.
    let onOpen: (HomeRoute) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var busy = false
    @State private var errorText: String?

    var body: some View {
        let suggestion = appState.suggestions.first { $0.id == opened.id } ?? opened
        let isConnected = appState.connectionStatus == .connected
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(suggestion.title).font(GookoFont.bodySemibold)
                        if let filed = appState.filedUnder(project: suggestion.project, list: suggestion.list) {
                            Text(filed).font(GookoFont.secondary).foregroundStyle(.secondary)
                        }
                    }
                    // Why now leads, under the title, with no heading of its own.
                    if let why = suggestion.why, !why.isEmpty {
                        Text(why).font(GookoFont.body)
                    }
                    part(L10n.t("tasks.suggestion.noticed"), suggestion.noticed)
                    part(L10n.t("tasks.suggestion.plan"), suggestion.plan)
                    if let link = suggestion.sourceLink, let url = TaskText.webLink(link) {
                        VStack(alignment: .leading, spacing: 0) {
                            gookoSectionHeader(L10n.t("tasks.suggestion.source"))
                            Button {
                                openURL(url)
                            } label: {
                                // The arrow says it opens outside the app (the accent color here is the text's own).
                                HStack(alignment: .firstTextBaseline, spacing: 4) {
                                    Text(TaskText.linkLabel(link)).font(GookoFont.secondary).multilineTextAlignment(
                                        .leading)
                                    Image(systemName: "arrow.up.right").font(GookoFont.badgeSemibold).foregroundStyle(
                                        .secondary
                                    )
                                    .accessibilityHidden(true)
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                        }
                    }
                    // A refusal is said here, where the person is looking.
                    if let errorText {
                        Text(errorText).font(GookoFont.meta).foregroundStyle(.primary)
                    }
                    HStack(spacing: 10) {
                        if suggestion.asked == true {
                            Button {
                                send(.suggestionsDismiss, ["id": .string(opened.id)])
                            } label: {
                                answerLabel(L10n.t("tasks.remove"))
                            }
                            .buttonStyle(.glass)
                        } else {
                            Menu {
                                SuggestionAnswers(suggestion: suggestion) { send(.suggestionsDismiss, $0) }
                            } label: {
                                answerLabel(L10n.t("tasks.suggestion.dismiss"))
                            }
                            .buttonStyle(.glass)
                        }
                        // Under way: said, not only by buttons going grey.
                        if busy { ProgressView().controlSize(.small) }
                    }
                    .disabled(!isConnected || busy)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .scrollBounceBehavior(.basedOnSize)
            .navigationTitle(L10n.t(suggestion.asked == true ? "tasks.section.asked" : "tasks.section.suggestions"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.close")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton(title: L10n.t("tasks.startAction")) {
                        send(.suggestionsAccept, ["id": .string(opened.id)])
                    }
                    .disabled(!isConnected || busy)
                }
            }
        }
        .presentationDetents([.medium, .large])
        // Answered elsewhere, taken back or past its time: nothing left to answer.
        .onChange(of: appState.suggestions.contains { $0.id == opened.id }) { _, waiting in
            if !waiting && !busy { dismiss() }
        }
    }

    private func answerLabel(_ title: String) -> some View {
        Text(title)
            .font(GookoFont.secondarySemibold)
            .padding(.horizontal, 8)
            .frame(minHeight: GookoButton.sheetMinHeight)
    }

    @ViewBuilder
    private func part(_ label: String, _ text: String?) -> some View {
        if let text, !text.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                gookoSectionHeader(label)
                Text(text).font(GookoFont.body)
            }
        }
    }

    private func send(_ method: RpcMethod, _ params: [String: JSONValue]) {
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                let answer = try await appState.request(method: method, params: params, timeout: .seconds(45))
                dismiss()
                if let id = answer?["conversationId"]?.stringValue { onOpen(.conversation(id, title: opened.title)) }
            } catch {
                errorText = error.localizedDescription
            }
        }
    }
}
