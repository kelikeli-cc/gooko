import Foundation
import SQLite3

extension HistoryCacheStore {
    /// Local offline search across cached entries when the host Mac is unreachable.
    /// Uses pre-extracted `search_role`/`search_text` SQL columns (zero JSON BLOB decoding).
    public func searchLocal(
        query rawQuery: String,
        conversationId: String? = nil,
        conversationTitles: [String: (title: String, kind: String, project: String?, archived: Bool)] = [:],
        project: String? = nil,
        limit: Int = 25
    ) -> (messages: [SearchMessageHit], totalMessages: Int?) {
        let query = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty, limit > 0, let db = openIfNeeded() else { return ([], nil) }
        let terms =
            query
            .lowercased()
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
            .filter { !$0.isEmpty }
        guard !terms.isEmpty else { return ([], nil) }

        var basePredicates: [String] = []
        var baseBindings: [String] = []
        if let conversationId {
            basePredicates.append("e.conversation_id = ?")
            baseBindings.append(conversationId)
        }
        if let project {
            let ids = conversationTitles.compactMap { key, meta in meta.project == project ? key : nil }
            guard !ids.isEmpty, let encoded = try? encoder.encode(ids) else {
                return ([], conversationId == nil ? nil : 0)
            }
            basePredicates.append("e.conversation_id IN (SELECT value FROM json_each(?))")
            baseBindings.append(String(decoding: encoded, as: UTF8.self))
        }
        let orderBy = conversationId == nil ? "c.updated_at DESC, e.seq DESC" : "e.seq DESC"

        // 1. Fast indexed path: Unicode-accurate `instr(search_fold, ?)` avoids SQLite's ASCII-only `LIKE` and touches zero BLOBs.
        var indexedPreds =
            ["e.search_role IS NOT NULL", "e.search_role != ''", "e.search_fold IS NOT NULL"] + basePredicates
        var indexedBindings = baseBindings
        for term in terms {
            indexedPreds.append("instr(e.search_fold, ?) > 0")
            indexedBindings.append(term)
        }
        let indexedLimit = conversationId == nil ? limit : 500
        let indexedSQL = """
            SELECT e.conversation_id, e.seq, e.entry_id, e.search_role, e.search_text, e.search_ts, c.updated_at
            FROM entries e
            JOIN conversations c ON c.conversation_id = e.conversation_id AND c.epoch = e.epoch
            WHERE \(indexedPreds.joined(separator: " AND "))
            ORDER BY \(orderBy)
            LIMIT \(indexedLimit)
            """
        var scoredHits: [(updatedAt: Int64, seq: Int, hit: SearchMessageHit)] = []
        var seen = Set<String>()
        var stmt: OpaquePointer?
        if sqlite3_prepare_v2(db, indexedSQL, -1, &stmt, nil) == SQLITE_OK, let stmt {
            defer { sqlite3_finalize(stmt) }
            for (index, value) in indexedBindings.enumerated() {
                bindText(stmt, index: Int32(index + 1), value: value)
            }
            while sqlite3_step(stmt) == SQLITE_ROW {
                if Task.isCancelled { return ([], nil) }
                guard let cIdPtr = sqlite3_column_text(stmt, 0),
                    let rolePtr = sqlite3_column_text(stmt, 3),
                    let textPtr = sqlite3_column_text(stmt, 4)
                else { continue }
                let convId = String(cString: cIdPtr)
                let seq = Int(sqlite3_column_int64(stmt, 1))
                let role = String(cString: rolePtr)
                let flat = String(cString: textPtr)
                let dedupeKey = "\(convId):\(seq)"
                guard seen.insert(dedupeKey).inserted else { continue }
                let entryId = sqlite3_column_text(stmt, 2).map { String(cString: $0) } ?? "\(seq)"
                let tsMs =
                    sqlite3_column_type(stmt, 5) == SQLITE_NULL
                    ? (Date().timeIntervalSince1970 * 1000) : sqlite3_column_double(stmt, 5)
                let updatedAt = sqlite3_column_int64(stmt, 6)
                let (snippet, highlights) = Self.buildLocalSnippet(flat: flat, terms: terms)
                let meta = conversationTitles[convId]
                scoredHits.append(
                    (
                        updatedAt,
                        seq,
                        SearchMessageHit(
                            conversationId: convId,
                            conversationTitle: meta?.title ?? convId,
                            conversationKind: meta?.kind ?? ConversationIds.kind(of: convId),
                            project: meta?.project,
                            archived: meta?.archived ?? false,
                            seq: seq,
                            entryId: entryId,
                            role: role,
                            timestampMs: tsMs,
                            snippet: snippet,
                            highlights: highlights
                        )
                    ))
            }
        }

        let hits = scoredHits.map(\.hit)
        let total = conversationId != nil ? hits.count : nil
        return (Array(hits.prefix(limit)), total)
    }

    static func extractSearchIndex(_ projected: ProjectedEntry) -> (
        role: String, text: String, tsMs: Double, entryId: String
    )? {
        let role: String
        let rawText: String
        switch projected {
        case .user(let e):
            role = "user"
            var parts: [String] = []
            if !e.text.isEmpty { parts.append(e.text) }
            let fileNames = (e.files ?? []).map(\.name).filter { !$0.isEmpty }
            if !fileNames.isEmpty { parts.append(fileNames.joined(separator: " ")) }
            rawText = parts.joined(separator: "\n")
        case .assistant(let e):
            role = "assistant"
            var parts = e.parts.compactMap { part -> String? in
                if case .text(let text) = part { return text }
                return nil
            }
            let fileNames = Array(Set((e.files ?? [:]).values.map(\.name).filter { !$0.isEmpty })).sorted()
            if !fileNames.isEmpty { parts.append(fileNames.joined(separator: " ")) }
            rawText = parts.joined(separator: "\n")
        case .notice(let e):
            role = "notice"
            switch e.notice {
            case .notes(let n):
                var parts: [String] = []
                if !n.body.isEmpty { parts.append(n.body) }
                for card in n.cards ?? [] {
                    if !card.title.isEmpty { parts.append(card.title) }
                    if !card.reply.isEmpty { parts.append(card.reply) }
                    let cardNames = Array(Set((card.files ?? [:]).values.map(\.name).filter { !$0.isEmpty })).sorted()
                    if !cardNames.isEmpty { parts.append(cardNames.joined(separator: " ")) }
                }
                if let rest = n.rest, !rest.body.isEmpty { parts.append(rest.body) }
                rawText = parts.joined(separator: "\n")
            case .routineResult(_, _, let body), .extensionError(_, _, let body), .dream(let body, _):
                rawText = body
            }
        case .trigger(let e):
            role = "notice"
            // The same text as the desktop app's index (`triggerSearchText`, src/shared/system-trigger.ts).
            let outcomes = (e.details?.jobs ?? []).flatMap { [$0.description, $0.outcome, $0.tail ?? ""] }
            rawText = ([e.name] + e.line.names + [e.body] + outcomes).filter { !$0.isEmpty }.joined(separator: "\n")
        case .hidden, .toolResult, .compaction:
            return nil
        }
        let flat = cleanTextForLocalSearch(rawText)
        guard !flat.isEmpty else { return nil }
        let tsMs = projected.timestamp ?? (Date().timeIntervalSince1970 * 1000)
        return (role, flat, tsMs, projected.entryId)
    }

    private static func cleanTextForLocalSearch(_ raw: String) -> String {
        MarkdownPlainText.strip(raw, maxChars: 16_384)
    }

    private static func buildLocalSnippet(flat: String, terms: [String], maxChars: Int = 120) -> (String, [[Int]]) {
        let chars = Array(flat)
        var firstHitOffset: Int?
        for term in terms {
            if let range = flat.range(of: term, options: .caseInsensitive) {
                let offset = flat.distance(from: flat.startIndex, to: range.lowerBound)
                if firstHitOffset == nil || offset < firstHitOffset! {
                    firstHitOffset = offset
                }
            }
        }

        var start = 0
        var end = min(chars.count, maxChars)
        if let firstHitOffset, firstHitOffset > 36, chars.count > maxChars {
            start = max(0, firstHitOffset - 36)
            end = min(chars.count, start + maxChars)
            if end - start < maxChars { start = max(0, end - maxChars) }
        }

        let prefix = start > 0 ? "…" : ""
        let suffix = end < chars.count ? "…" : ""
        let snippet = prefix + String(chars[start..<end]) + suffix

        // Compute exact UTF-16 highlight offsets directly on `snippet` (never on `.lowercased()`, which can shift UTF-16 length e.g. `İ`).
        let nsSnippet = snippet as NSString
        var rawSpans: [(Int, Int)] = []
        for term in terms where !term.isEmpty {
            var searchStart = 0
            while searchStart < nsSnippet.length {
                let found = nsSnippet.range(
                    of: term,
                    options: [.caseInsensitive, .literal],
                    range: NSRange(location: searchStart, length: nsSnippet.length - searchStart)
                )
                guard found.location != NSNotFound else { break }
                rawSpans.append((found.location, found.location + found.length))
                searchStart = found.location + max(1, found.length)
            }
        }
        rawSpans.sort { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 > $1.1 }
        var merged: [[Int]] = []
        for span in rawSpans {
            if let last = merged.last, span.0 <= last[1] {
                if span.1 > last[1] { merged[merged.count - 1][1] = span.1 }
            } else {
                merged.append([span.0, span.1])
            }
        }
        return (snippet, merged)
    }
}
