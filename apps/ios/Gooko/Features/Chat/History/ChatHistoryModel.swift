import Foundation
import Observation

/// What a chat's history is looking at.
struct ChatHistorySearch: Equatable {
    var kind: RecordKind = .message
    var text = ""
    /// Only this day, by the phone's calendar.
    var day: Date?

    var query: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var isNarrowed: Bool { !query.isEmpty || day != nil }

    /// The day's first moment and the next day's, in ms (a day of 23 or 25 hours too).
    func span(calendar: Calendar = .current) -> Range<Double>? {
        guard let day, let interval = calendar.dateInterval(of: .day, for: day) else { return nil }
        return interval.start.timeIntervalSince1970 * 1000..<interval.end.timeIntervalSince1970 * 1000
    }
}

/// The history's lists: pages the host answers `conversation_records` with. Offline, only a search for words has an
/// answer: the messages kept on this phone.
@MainActor
@Observable
final class ChatHistoryModel {
    private(set) var records: [ConversationRecord] = []
    private(set) var indexing: SearchIndexingProgress?
    /// `records` is what this phone kept.
    private(set) var isOffline = false
    private(set) var isLoading = true
    private(set) var errorMessage: String?
    private var cursor: String?
    private var loaded: ChatHistorySearch?
    private var isLoadingMore = false
    /// `records` is more than the first page.
    private var hasMorePages = false

    var hasMore: Bool { cursor != nil }

    /// The first page. The last list stays while words or a day change; another kind's list never does.
    func load(_ search: ChatHistorySearch, conversation: String, appState: AppState) async {
        if loaded?.kind != search.kind { records = [] }
        cursor = nil
        errorMessage = nil
        isLoading = true
        // Typing: one question for the word, not one for each letter.
        if loaded?.kind == search.kind, loaded?.query != search.query, !search.query.isEmpty {
            try? await Task.sleep(for: .milliseconds(160))
        }
        guard !Task.isCancelled else { return }
        do {
            let page = try await Self.page(of: search, conversation: conversation, cursor: nil, appState: appState)
            guard !Task.isCancelled else { return }
            records = page.response.records
            cursor = page.response.cursor
            hasMorePages = false
            indexing = page.response.indexing
            isOffline = page.offline
        } catch {
            guard !Task.isCancelled else { return }
            records = []
            indexing = nil
            isOffline = appState.connectionStatus != .connected
            errorMessage = isOffline ? nil : error.localizedDescription
        }
        loaded = search
        isLoading = false
    }

    /// The first page again, while the host still builds its index. Whoever has scrolled on keeps the pages they have
    /// until the index is done.
    func refresh(conversation: String, appState: AppState) async {
        guard let search = loaded else { return }
        let page = try? await Self.page(of: search, conversation: conversation, cursor: nil, appState: appState)
        guard !Task.isCancelled, loaded == search, !isLoading else { return }
        indexing = page?.response.indexing
        guard let page, !hasMorePages || indexing == nil else { return }
        records = page.response.records
        cursor = page.response.cursor
        hasMorePages = false
    }

    /// The page before the ones shown, once its end comes near.
    func loadMore(conversation: String, appState: AppState) async {
        guard let from = cursor, let search = loaded, !isLoading, !isLoadingMore else { return }
        isLoadingMore = true
        defer { isLoadingMore = false }
        let page = try? await Self.page(of: search, conversation: conversation, cursor: from, appState: appState)
        // Another list was asked for meanwhile: this page is not part of it.
        guard let page, cursor == from, loaded == search, !isLoading else { return }
        records += page.response.records
        hasMorePages = true
        cursor = page.response.cursor
    }

    private static func page(
        of search: ChatHistorySearch, conversation: String, cursor: String?, appState: AppState
    ) async throws -> (response: ConversationRecordsResponse, offline: Bool) {
        let span = search.span()
        if appState.connectionStatus != .connected, search.kind == .message, !search.query.isEmpty {
            let kept = await appState.search(
                query: search.query, scope: "conversation", conversationId: conversation, kinds: ["message"], limit: 200
            )
            let records = kept.response.messages
                .filter { span?.contains($0.timestampMs) ?? true }
                .map { hit in
                    ConversationRecord(
                        seq: hit.seq, entryId: hit.entryId, timestampMs: hit.timestampMs,
                        content: .message(
                            MessageRecord(
                                role: hit.role, senderName: nil, snippet: hit.snippet, highlights: hit.highlights)))
                }
            return (ConversationRecordsResponse(records: records, cursor: nil, indexing: nil), true)
        }
        var params: [String: JSONValue] = [
            "conversation": .string(conversation),
            "kind": .string(search.kind.rawValue),
        ]
        if !search.query.isEmpty { params["query"] = .string(search.query) }
        if let span {
            params["sinceMs"] = .number(span.lowerBound)
            params["untilMs"] = .number(span.upperBound)
        }
        if let cursor { params["cursor"] = .string(cursor) }
        let response = try await appState.fetch(
            ConversationRecordsResponse.self, method: "conversation_records", params: params)
        return (response, false)
    }

    /// Pictures and videos under the month they are from, in the order they came.
    nonisolated static func byMonth(
        _ records: [ConversationRecord], calendar: Calendar = .current
    ) -> [(month: Date, records: [ConversationRecord])] {
        var groups: [(month: Date, records: [ConversationRecord])] = []
        for record in records {
            let date = Date(timeIntervalSince1970: record.timestampMs / 1000)
            let month = calendar.dateInterval(of: .month, for: date)?.start ?? date
            if groups.last?.month == month {
                groups[groups.count - 1].records.append(record)
            } else {
                groups.append((month, [record]))
            }
        }
        return groups
    }
}
