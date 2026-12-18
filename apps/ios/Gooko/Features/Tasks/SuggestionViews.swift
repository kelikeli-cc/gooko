import SwiftUI

/// The suggestions on the task screen: work a scheduled task or an assistant noticed, for the person to add as a
/// task, start now, or turn down with a reason.
struct SuggestionsSection: View {
    /// The ones shown.
    let suggestions: [SuggestionInfo]
    /// How many more wait behind a row that shows them.
    let hidden: Int
    /// The assistant whose list one would go on, where the screen shows more than one list.
    let who: (SuggestionInfo) -> String?
    let isConnected: Bool
    let onOpen: (SuggestionInfo) -> Void
    let onShowAll: () -> Void
    /// A person's answer: the request and its fields (the list itself comes back from the server).
    let answer: (_ method: String, _ params: [String: JSONValue]) -> Void

    var body: some View {
        Section {
            ForEach(suggestions) { suggestion in
                Button {
                    onOpen(suggestion)
                } label: {
                    SuggestionRow(suggestion: suggestion, who: who(suggestion))
                }
                .buttonStyle(.pressable)
                .gookoListRow(leading: TaskRow.leadingInset, separatorFrom: TaskRow.textLeadingOffset)
                .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                    if isConnected {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            answer("suggestion_accept", ["id": .string(suggestion.id)])
                        } label: {
                            Label(L10n.t("tasks.suggestion.add"), systemImage: "plus")
                        }
                        .tint(.green)
                    }
                }
                .contextMenu {
                    if isConnected {
                        Button {
                            answer("suggestion_accept", ["id": .string(suggestion.id)])
                        } label: {
                            Label(L10n.t("tasks.suggestion.add"), systemImage: "plus")
                        }
                        Button {
                            answer("suggestion_accept", ["id": .string(suggestion.id), "start": .bool(true)])
                        } label: {
                            Label(L10n.t("tasks.suggestion.start"), systemImage: "play")
                        }
                        Divider()
                        ForEach(SuggestionText.reasons, id: \.self) { reason in
                            Button {
                                answer("suggestion_dismiss", ["id": .string(suggestion.id), "reason": .string(reason)])
                            } label: {
                                Text(SuggestionText.reason(reason))
                            }
                        }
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
                .gookoListRow(leading: TaskRow.leadingInset + TaskRow.textLeadingOffset)
            }
        } header: {
            gookoListHeader(L10n.t("tasks.section.suggestions"))
        }
        .listSectionSeparator(.hidden)
    }
}

enum SuggestionText {
    /// Why a person turns one down, as the server takes it.
    static let reasons = ["irrelevant", "handled", "later"]

    static func reason(_ reason: String) -> String {
        switch reason {
        case "irrelevant": L10n.t("tasks.suggestion.irrelevant")
        case "handled": L10n.t("tasks.suggestion.handled")
        default: L10n.t("tasks.suggestion.later")
        }
    }
}

/// A suggestion in the list: a dashed ring (not a task yet), its title, why and what was noticed, whose list.
struct SuggestionRow: View {
    let suggestion: SuggestionInfo
    var who: String?

    var body: some View {
        // One line: why now, or failing that what was seen. The whole of both is in its card.
        let second = [suggestion.why, suggestion.noticed].compactMap { $0 }.first { !$0.isEmpty } ?? ""
        HStack(alignment: .top, spacing: TaskRow.markGap) {
            // Centered on the title's first line at every text size.
            ZStack {
                Text(" ").font(GookoFont.bodySemibold).hidden()
                Circle()
                    .strokeBorder(Color(uiColor: .secondaryLabel), style: StrokeStyle(lineWidth: 1.5, dash: [2, 2]))
                    .frame(width: 7, height: 7)
                    .accessibilityHidden(true)
            }
            .frame(width: TaskRow.markSlotWidth)
            VStack(alignment: .leading, spacing: 3) {
                Text(suggestion.title)
                    .font(GookoFont.bodySemibold)
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                if !second.isEmpty {
                    Text(second)
                        .font(GookoFont.secondary)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
                if let who {
                    Text(who)
                        .font(GookoFont.meta)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }
}

/// A suggestion's card: why now, what was noticed, how it would go, where it was seen, and the person's three answers.
struct SuggestionDetailSheet: View {
    @Bindable var appState: AppState
    /// The suggestion as it was when the sheet opened; shown as it is now while it still waits.
    let opened: SuggestionInfo
    let listName: (String) -> String
    /// Started: the session that was opened for it, to go to.
    let onStarted: (String) -> Void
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
                        Text(listName(suggestion.list)).font(GookoFont.secondary).foregroundStyle(.secondary)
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
                        Text(errorText).font(GookoFont.meta).foregroundStyle(.red)
                    }
                    // Two glass buttons side by side share one container.
                    GlassEffectContainer(spacing: 10) {
                        HStack(spacing: 10) {
                            Button {
                                send("suggestion_accept", ["start": .bool(true)])
                            } label: {
                                Text(L10n.t("tasks.suggestion.start"))
                                    .font(GookoFont.secondarySemibold)
                                    .padding(.horizontal, 8)
                                    .frame(minHeight: GookoButton.sheetMinHeight)
                            }
                            .buttonStyle(.glass)
                            Menu {
                                ForEach(SuggestionText.reasons, id: \.self) { reason in
                                    Button(SuggestionText.reason(reason)) {
                                        send("suggestion_dismiss", ["reason": .string(reason)])
                                    }
                                }
                            } label: {
                                Text(L10n.t("tasks.suggestion.dismiss"))
                                    .font(GookoFont.secondarySemibold)
                                    .padding(.horizontal, 8)
                                    .frame(minHeight: GookoButton.sheetMinHeight)
                            }
                            .buttonStyle(.glass)
                            // Under way: said, not only by buttons going grey.
                            if busy { ProgressView().controlSize(.small) }
                        }
                    }
                    .disabled(!isConnected || busy)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .scrollBounceBehavior(.basedOnSize)
            .navigationTitle(L10n.t("tasks.suggestion.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.close")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.t("tasks.suggestion.add")) { send("suggestion_accept", [:]) }
                        .disabled(!isConnected || busy)
                }
            }
        }
        .presentationDetents([.medium, .large])
        // Answered elsewhere, taken back or past its time: nothing left to answer.
        .onChange(of: appState.suggestions.contains { $0.id == opened.id }) { _, waiting in
            if !waiting { dismiss() }
        }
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

    private func send(_ method: String, _ extra: [String: JSONValue]) {
        busy = true
        errorText = nil
        Task {
            defer { busy = false }
            do {
                let answer = try await appState.request(
                    method: method, params: extra.merging(["id": .string(opened.id)]) { _, id in id })
                dismiss()
                // Started: on to the session that was opened for it.
                if case .object(let result)? = answer, case .object(let task)? = result["task"],
                    case .string(let session)? = task["sessionId"], extra["start"] == .bool(true)
                {
                    onStarted(session)
                }
            } catch {
                errorText = error.localizedDescription
            }
        }
    }
}
