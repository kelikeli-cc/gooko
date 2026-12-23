import SwiftUI
import UIKit

/// A chat's history: search its messages, or look through the media, files and links in it, on any day. The lists are
/// the host's (`ChatHistoryModel`); a message goes back to the chat, at that message.
struct ChatHistorySheet: View {
    let appState: AppState
    let conversationId: String
    /// What to call the one who answers (an assistant's own chat).
    let assistantName: String?
    /// Kept by the chat after a pick, so that coming back from one result starts where it was left.
    @Binding var search: ChatHistorySearch
    let onGoTo: (Int) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var model = ChatHistoryModel()
    @State private var isSearching: Bool
    @State private var isPickingDay = false

    init(
        appState: AppState, conversationId: String, assistantName: String?, search: Binding<ChatHistorySearch>,
        onGoTo: @escaping (Int) -> Void
    ) {
        self.appState = appState
        self.conversationId = conversationId
        self.assistantName = assistantName
        _search = search
        self.onGoTo = onGoTo
        // Back from a result, the results come first, not the keyboard.
        _isSearching = State(initialValue: search.wrappedValue == ChatHistorySearch())
    }

    private var isConnected: Bool { appState.connectionStatus == .connected }

    var body: some View {
        NavigationStack {
            list
                .safeAreaInset(edge: .top, spacing: 0) { filters }
                .scrollDismissesKeyboard(.immediately)
                .overlay { emptyState }
                .navigationTitle(L10n.t("chat.history.title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            isPickingDay = true
                        } label: {
                            Image(systemName: "calendar")
                        }
                        .accessibilityLabel(L10n.t("chat.history.byDay"))
                        .popover(isPresented: $isPickingDay) { dayPicker }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        ConfirmButton(title: L10n.t("common.done")) { dismiss() }
                    }
                }
        }
        .searchable(
            text: $search.text, isPresented: $isSearching, placement: .navigationBarDrawer(displayMode: .always),
            prompt: L10n.t("chat.history.placeholder")
        )
        // The day and Done stay in reach while the field has the keyboard.
        .searchPresentationToolbarBehavior(.avoidHidingContent)
        .task(id: LoadKey(search: search, isConnected: isConnected)) {
            await model.load(search, conversation: conversationId, appState: appState)
            // While the host still builds its index, more turns up by itself.
            while model.indexing != nil, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled else { return }
                await model.refresh(conversation: conversationId, appState: appState)
            }
        }
    }

    private struct LoadKey: Equatable {
        let search: ChatHistorySearch
        let isConnected: Bool
    }

    // MARK: - What to look for

    private var filters: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker(L10n.t("chat.history.title"), selection: $search.kind) {
                ForEach(RecordKind.allCases) { kind in
                    Text(Self.label(kind)).tag(kind)
                }
            }
            .pickerStyle(.segmented)
            if let day = search.day {
                Button {
                    search.day = nil
                } label: {
                    HStack(spacing: 5) {
                        Text(day.formatted(.dateTime.year().month().day().locale(L10n.currentLocale)))
                        Image(systemName: "xmark")
                            .font(GookoFont.badgeMedium)
                            .foregroundStyle(.secondary)
                    }
                    .font(GookoFont.metaMedium)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 30)
                    .background(Color(.secondarySystemFill), in: Capsule())
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(L10n.t("chat.history.clearDayA11y"))
            }
            if let indexing = model.indexing {
                note(L10n.t("search.indexing", indexing.done, indexing.total))
            } else if model.isOffline && !model.records.isEmpty {
                note(L10n.t("chat.history.offlineResults"))
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.systemBackground))
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(GookoFont.metaDigits)
            .foregroundStyle(.secondary)
    }

    private var dayPicker: some View {
        DatePicker(
            L10n.t("chat.history.byDay"),
            selection: Binding(
                get: { search.day ?? Date() },
                set: { day in
                    search.day = day
                    isPickingDay = false
                }),
            in: ...Date(),
            displayedComponents: .date
        )
        .datePickerStyle(.graphical)
        .labelsHidden()
        .environment(\.locale, L10n.currentLocale)
        .padding(12)
        .frame(minWidth: 320, minHeight: 340)
        .presentationCompactAdaptation(.popover)
    }

    private static func label(_ kind: RecordKind) -> String {
        switch kind {
        case .message: L10n.t("common.messages")
        case .media: L10n.t("chat.history.media")
        case .file: L10n.t("common.files")
        case .link: L10n.t("common.links")
        }
    }

    // MARK: - What was found

    @ViewBuilder
    private var list: some View {
        if search.kind == .media {
            ScrollView {
                ChatHistoryMediaGrid(appState: appState, records: model.records, onGoTo: goTo)
                more
            }
        } else {
            List {
                ForEach(model.records) { record in
                    row(record)
                }
                more
                    .listRowSeparator(.hidden)
            }
            .listStyle(.plain)
        }
    }

    @ViewBuilder
    private func row(_ record: ConversationRecord) -> some View {
        switch record.content {
        case .message(let message):
            Button {
                goTo(record.seq)
            } label: {
                ChatHistoryMessageRow(
                    message: message, timestampMs: record.timestampMs, assistantName: assistantName)
            }
            .buttonStyle(.plain)
            .gookoListRow()
        case .file(let file):
            Button {
                open(file)
            } label: {
                ChatHistoryItemRow(
                    title: file.name,
                    detail: Int64(file.size).formatted(.byteCount(style: .file)),
                    timestampMs: record.timestampMs
                ) {
                    ChatLinkBrandView(icon: .forFile(file.name), size: 18).grayscale(1)
                }
            }
            .buttonStyle(.plain)
            .gookoListRow(separatorFrom: ChatHistoryItemRow<EmptyView>.textInset)
            .contextMenu {
                let actions = HostFileActions(appState: appState, presenter: { UIViewController.topMost })
                Button {
                    actions.saveToFiles(hostFile(file))
                } label: {
                    Label(L10n.t("chat.file.saveToFiles"), systemImage: "square.and.arrow.down")
                }
                Button {
                    actions.share(hostFile(file))
                } label: {
                    Label(L10n.t("common.share"), systemImage: "square.and.arrow.up")
                }
                goToButton(record.seq)
            }
        case .link(let link):
            ChatHistoryLinkRow(link: link, timestampMs: record.timestampMs)
                .gookoListRow(separatorFrom: ChatHistoryItemRow<EmptyView>.textInset)
                .contextMenu {
                    Button {
                        UIPasteboard.general.string = link.url
                    } label: {
                        Label(L10n.t("search.copyLink"), systemImage: "doc.on.doc")
                    }
                    goToButton(record.seq)
                }
        case .media:
            EmptyView()
        }
    }

    /// The end of the list: the page before is asked for when it comes into sight.
    @ViewBuilder
    private var more: some View {
        if model.hasMore {
            ProgressView()
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                // A new one for each page: one still in sight asks again.
                .id(model.records.count)
                .task { await model.loadMore(conversation: conversationId, appState: appState) }
        }
    }

    @ViewBuilder
    private var emptyState: some View {
        if model.records.isEmpty {
            if model.isLoading {
                EmptyView()
            } else if model.isOffline && (search.kind != .message || search.query.isEmpty) {
                ContentUnavailableView(
                    L10n.t("common.offline"), systemImage: "wifi.slash",
                    description: Text(L10n.t("chat.history.offlineHint")))
            } else if let errorMessage = model.errorMessage {
                ContentUnavailableView(
                    L10n.t("chat.history.failed"), systemImage: "exclamationmark.triangle",
                    description: Text(errorMessage))
            } else if !search.query.isEmpty {
                ContentUnavailableView.search(text: search.query)
            } else {
                ContentUnavailableView(Self.emptyTitle(search), systemImage: Self.symbol(search.kind))
            }
        }
    }

    private static func emptyTitle(_ search: ChatHistorySearch) -> String {
        if search.isNarrowed { return L10n.t("home.empty.noMatches") }
        return switch search.kind {
        case .message: L10n.t("chat.history.empty.message")
        case .media: L10n.t("chat.history.empty.media")
        case .file: L10n.t("chat.history.empty.file")
        case .link: L10n.t("chat.history.empty.link")
        }
    }

    private static func symbol(_ kind: RecordKind) -> String {
        switch kind {
        case .message: "bubble.left"
        case .media: "photo"
        case .file: "doc"
        case .link: "link"
        }
    }

    private func goToButton(_ seq: Int) -> some View {
        Button {
            goTo(seq)
        } label: {
            Label(L10n.t("search.jumpToMessage"), systemImage: "bubble.left")
        }
    }

    private func goTo(_ seq: Int) {
        dismiss()
        onGoTo(seq)
    }

    private func open(_ file: FileObject) {
        HostFileOpener.shared.open(hostFile(file), appState: appState) { UIViewController.topMost }
    }

    private func hostFile(_ file: FileObject) -> HostFile {
        HostFile(fileId: file.id, sourcePath: file.sourcePath, name: file.name)
    }
}
