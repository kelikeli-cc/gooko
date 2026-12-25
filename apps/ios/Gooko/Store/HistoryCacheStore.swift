import Foundation
import SQLite3

/// A contiguous slice of cached conversation history returned from `HistoryCacheStore`.
public struct CachedHistorySlice: Sendable, Equatable {
    public let epoch: Int
    public let total: Int
    public let entries: [ProjectedEntry]
    public let mediaRev: Int

    public init(epoch: Int, total: Int, entries: [ProjectedEntry], mediaRev: Int = 0) {
        self.epoch = epoch
        self.total = total
        self.entries = entries
        self.mediaRev = mediaRev
    }
}

/// Zero-dependency SQLite (WAL) local history cache with Postbox-style contiguous range tracking.
///
/// Gooko's server entries are strictly append-only with monotonic `seq` within an `epoch`. Tracking contiguous
/// `(min_seq, max_seq)` intervals lets upward pagination serve previously seen pages directly from disk in ~1 ms
/// while detecting uncached holes accurately so the network only fills real gaps.
public actor HistoryCacheStore {
    public static let defaultMaxBytes = 50 * 1024 * 1024

    private static let transientDestructor = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    /// Owns the raw `sqlite3*` connection so it closes automatically when the actor deallocates under Swift 6 concurrency.
    private final class SQLiteHandle: @unchecked Sendable {
        let pointer: OpaquePointer
        init(_ pointer: OpaquePointer) { self.pointer = pointer }
        deinit { sqlite3_close_v2(pointer) }
    }

    private let databaseURL: URL?
    private let maxBytes: Int
    private var dbHandle: SQLiteHandle?
    private var writesSincePrune = 0
    var cachedTotalBytes: Int?
    var touchedAt: [String: Date] = [:]
    let encoder: JSONEncoder = {
        let enc = JSONEncoder()
        enc.outputFormatting = [.withoutEscapingSlashes]
        return enc
    }()
    let decoder = JSONDecoder()

    /// Creates a disk-backed cache at `Library/Caches/GookoHistory/history.sqlite` by default,
    /// or an in-memory/custom-path store when `databaseURL` is specified (for tests).
    public init(
        databaseURL: URL? = HistoryCacheStore.defaultDatabaseURL(), maxBytes: Int = HistoryCacheStore.defaultMaxBytes
    ) {
        self.databaseURL = databaseURL
        self.maxBytes = maxBytes
    }

    public static func defaultDatabaseURL() -> URL? {
        guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        return caches.appendingPathComponent("GookoHistory/history.sqlite", isDirectory: false)
    }

    // MARK: - Public API

    /// Loads the newest contiguous cached slice of a conversation for instant cold-start rendering.
    public func loadLatest(conversation: String, limit: Int = 100) -> CachedHistorySlice? {
        guard limit > 0, let db = openIfNeeded() else { return nil }
        guard let meta = fetchConversationMeta(db: db, conversation: conversation) else { return nil }
        guard let topRange = fetchTopRange(db: db, conversation: conversation, epoch: meta.epoch) else { return nil }

        let entries = fetchEntries(
            db: db,
            conversation: conversation,
            epoch: meta.epoch,
            minSeq: topRange.minSeq,
            upperExclusiveSeq: topRange.maxSeq + 1,
            limit: limit
        )
        guard let first = entries.first, let last = entries.last,
            last.seq == topRange.maxSeq,
            last.seq - first.seq + 1 == entries.count
        else { return nil }
        touchConversation(db: db, conversation: conversation)
        return CachedHistorySlice(
            epoch: meta.epoch, total: max(meta.total, topRange.maxSeq), entries: entries, mediaRev: meta.mediaRev)
    }

    /// Loads up to `limit` contiguous cached entries immediately preceding `beforeSeq`.
    /// Returns `nil` when `beforeSeq - 1` falls inside an uncached hole (caller should fetch from the server).
    public func loadOlder(conversation: String, epoch: Int, beforeSeq: Int, limit: Int = 160) -> [ProjectedEntry]? {
        guard beforeSeq > 1, limit > 0, let db = openIfNeeded() else { return nil }
        let targetSeq = beforeSeq - 1
        guard let covering = fetchRangeContaining(db: db, conversation: conversation, epoch: epoch, seq: targetSeq)
        else {
            return nil
        }
        let entries = fetchEntries(
            db: db,
            conversation: conversation,
            epoch: epoch,
            minSeq: covering.minSeq,
            upperExclusiveSeq: beforeSeq,
            limit: limit
        )
        guard let first = entries.first, let last = entries.last,
            last.seq == targetSeq,
            last.seq - first.seq + 1 == entries.count
        else {
            return nil
        }
        touchConversation(db: db, conversation: conversation)
        return entries
    }

    /// Persists entries and merges their contiguous `seq` runs into the conversation's cached ranges.
    /// If `epoch` changed or a non-delta full snapshot carries a new `mediaRev`, stale entries and ranges are wiped atomically.
    public func save(
        conversation: String, epoch: Int, entries: [ProjectedEntry], total: Int? = nil, mediaRev: Int? = nil,
        isDelta: Bool = false
    ) {
        guard !entries.isEmpty, let db = openIfNeeded() else { return }

        let sorted = entries.sorted { $0.seq < $1.seq }
        let existingMeta = fetchConversationMeta(db: db, conversation: conversation)
        // Any other epoch replaces the cached one, a lower one too: the host counts epochs from 0 again after a restart.
        let sameEpoch = existingMeta?.epoch == epoch
        let mediaRevInvalidated =
            sameEpoch && !isDelta && mediaRev != nil && existingMeta != nil && mediaRev != existingMeta?.mediaRev
        let shouldInvalidate = existingMeta != nil && (!sameEpoch || mediaRevInvalidated)
        let toWrite: [ProjectedEntry]
        if sameEpoch && !mediaRevInvalidated {
            let ranges = cachedRanges(conversation: conversation, epoch: epoch)
            toWrite =
                ranges.isEmpty
                ? sorted
                : sorted.filter { item in
                    !ranges.contains { item.seq >= $0.minSeq && item.seq <= $0.maxSeq }
                }
        } else {
            toWrite = sorted
        }
        let maxSeq = sorted.last?.seq ?? 0
        let knownTotal = total.map { max($0, maxSeq) } ?? (sameEpoch ? max(existingMeta?.total ?? 0, maxSeq) : maxSeq)
        let knownMediaRev = mediaRev ?? (sameEpoch ? (existingMeta?.mediaRev ?? 0) : 0)
        if toWrite.isEmpty {
            if let existingMeta, sameEpoch, knownTotal > existingMeta.total || knownMediaRev != existingMeta.mediaRev {
                _ = upsertConversationMeta(
                    db: db, conversation: conversation, epoch: epoch, total: max(knownTotal, existingMeta.total),
                    mediaRev: knownMediaRev)
            }
            return
        }

        // Deduplicate by seq (keeping last) so `batchBytes` matches the actual inserted rows and `cachedTotalBytes` never drifts.
        var dedupedBySeq: [ProjectedEntry] = []
        dedupedBySeq.reserveCapacity(toWrite.count)
        for item in toWrite {
            if let last = dedupedBySeq.last, last.seq == item.seq {
                dedupedBySeq[dedupedBySeq.count - 1] = item
            } else {
                dedupedBySeq.append(item)
            }
        }
        var encoded:
            [(
                seq: Int, data: Data, searchRole: String, searchText: String?, searchFold: String?, searchTs: Double?,
                entryId: String?
            )] = []
        encoded.reserveCapacity(dedupedBySeq.count)
        var batchBytes = 0
        for item in dedupedBySeq {
            guard let data = try? encoder.encode(item) else { continue }
            batchBytes += data.count
            let idx = Self.extractSearchIndex(item)
            // `""` for entries that are not searched (a toolResult).
            encoded.append(
                (item.seq, data, idx?.role ?? "", idx?.text, idx?.text.lowercased(), idx?.tsMs, idx?.entryId))
        }
        guard !encoded.isEmpty, execute(db, sql: "BEGIN IMMEDIATE") else { return }
        var committed = false
        defer { if !committed { _ = execute(db, sql: "ROLLBACK") } }
        var replacedBytes = 0
        if shouldInvalidate {
            replacedBytes = queryConversationBytes(db: db, conversation: conversation)
            deleteConversationRows(db: db, conversation: conversation)
        }

        let insertSQL = """
            INSERT OR REPLACE INTO entries
                (conversation_id, epoch, seq, payload, byte_size, search_role, search_text, search_fold, search_ts, entry_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, insertSQL, -1, &stmt, nil) == SQLITE_OK, let stmt else { return }
        defer { sqlite3_finalize(stmt) }

        for item in encoded {
            sqlite3_reset(stmt)
            sqlite3_clear_bindings(stmt)
            bindText(stmt, index: 1, value: conversation)
            sqlite3_bind_int64(stmt, 2, Int64(epoch))
            sqlite3_bind_int64(stmt, 3, Int64(item.seq))
            bindBlob(stmt, index: 4, data: item.data)
            sqlite3_bind_int64(stmt, 5, Int64(item.data.count))
            bindText(stmt, index: 6, value: item.searchRole)
            bindOptionalText(stmt, index: 7, value: item.searchText)
            bindOptionalText(stmt, index: 8, value: item.searchFold)
            if let ts = item.searchTs { sqlite3_bind_double(stmt, 9, ts) } else { sqlite3_bind_null(stmt, 9) }
            bindOptionalText(stmt, index: 10, value: item.entryId)
            guard sqlite3_step(stmt) == SQLITE_DONE else { return }
        }

        // Split into contiguous seq runs and merge each run with existing touching/overlapping ranges.
        for run in Self.contiguousRuns(of: encoded.map(\.seq)) {
            guard mergeRange(db: db, conversation: conversation, epoch: epoch, minSeq: run.minSeq, maxSeq: run.maxSeq)
            else {
                return
            }
        }

        guard
            upsertConversationMeta(
                db: db, conversation: conversation, epoch: epoch, total: knownTotal, mediaRev: knownMediaRev)
        else {
            return
        }

        guard execute(db, sql: "COMMIT") else { return }
        committed = true
        if let prevTotal = cachedTotalBytes {
            cachedTotalBytes = max(0, prevTotal - replacedBytes + batchBytes)
        }
        touchedAt[conversation] = Date()

        writesSincePrune += 1
        if writesSincePrune >= 20 || batchBytes >= 256 * 1024 {
            writesSincePrune = 0
            pruneIfOverBudget(db: db, keeping: conversation)
        }
    }

    /// Removes all cached history (called on unpair / credential reset).
    public func clearAll() {
        touchedAt.removeAll()
        cachedTotalBytes = 0
        if let db = dbHandle?.pointer {
            _ = execute(
                db, sql: "BEGIN IMMEDIATE; DELETE FROM entries; DELETE FROM ranges; DELETE FROM conversations; COMMIT;")
            _ = execute(db, sql: "PRAGMA wal_checkpoint(TRUNCATE);")
            return
        }
        guard let url = databaseURL else { return }
        removeDatabaseFiles(at: url)
    }

    /// Returns all cached contiguous ranges for a conversation and epoch (primarily for diagnostics and tests).
    public func cachedRanges(conversation: String, epoch: Int) -> [(minSeq: Int, maxSeq: Int)] {
        guard let db = openIfNeeded() else { return [] }
        let sql = "SELECT min_seq, max_seq FROM ranges WHERE conversation_id = ? AND epoch = ? ORDER BY min_seq ASC"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return [] }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        sqlite3_bind_int64(stmt, 2, Int64(epoch))
        var out: [(minSeq: Int, maxSeq: Int)] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            out.append((Int(sqlite3_column_int64(stmt, 0)), Int(sqlite3_column_int64(stmt, 1))))
        }
        return out
    }

    /// Total encoded entry bytes currently stored across all conversations.
    public func totalCachedBytes() -> Int {
        guard let db = openIfNeeded() else { return 0 }
        if let cachedTotalBytes { return cachedTotalBytes }
        let total = queryTotalBytes(db: db)
        cachedTotalBytes = total
        return total
    }

    // MARK: - Range Algebra

    private static func contiguousRuns(of sortedSeqs: [Int]) -> [(minSeq: Int, maxSeq: Int)] {
        guard let first = sortedSeqs.first else { return [] }
        var runs: [(minSeq: Int, maxSeq: Int)] = []
        var runStart = first
        var runEnd = first
        for seq in sortedSeqs.dropFirst() {
            if seq == runEnd || seq == runEnd + 1 {
                runEnd = seq
            } else {
                runs.append((runStart, runEnd))
                runStart = seq
                runEnd = seq
            }
        }
        runs.append((runStart, runEnd))
        return runs
    }

    private func mergeRange(db: OpaquePointer, conversation: String, epoch: Int, minSeq: Int, maxSeq: Int) -> Bool {
        let selectSQL = """
            SELECT min_seq, max_seq FROM ranges
            WHERE conversation_id = ? AND epoch = ? AND max_seq >= ? AND min_seq <= ?
            """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, selectSQL, -1, &stmt, nil) == SQLITE_OK, let stmt else { return false }
        bindText(stmt, index: 1, value: conversation)
        sqlite3_bind_int64(stmt, 2, Int64(epoch))
        sqlite3_bind_int64(stmt, 3, Int64(minSeq - 1))
        sqlite3_bind_int64(stmt, 4, Int64(maxSeq + 1))

        var mergedMin = minSeq
        var mergedMax = maxSeq
        var overlappingMins: [Int] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            let existingMin = Int(sqlite3_column_int64(stmt, 0))
            let existingMax = Int(sqlite3_column_int64(stmt, 1))
            overlappingMins.append(existingMin)
            mergedMin = min(mergedMin, existingMin)
            mergedMax = max(mergedMax, existingMax)
        }
        sqlite3_finalize(stmt)

        if !overlappingMins.isEmpty {
            let deleteSQL = "DELETE FROM ranges WHERE conversation_id = ? AND epoch = ? AND min_seq = ?"
            var delStmt: OpaquePointer?
            guard sqlite3_prepare_v2(db, deleteSQL, -1, &delStmt, nil) == SQLITE_OK, let delStmt else { return false }
            defer { sqlite3_finalize(delStmt) }
            for oldMin in overlappingMins {
                sqlite3_reset(delStmt)
                sqlite3_clear_bindings(delStmt)
                bindText(delStmt, index: 1, value: conversation)
                sqlite3_bind_int64(delStmt, 2, Int64(epoch))
                sqlite3_bind_int64(delStmt, 3, Int64(oldMin))
                guard sqlite3_step(delStmt) == SQLITE_DONE else { return false }
            }
        }

        let insertSQL = "INSERT OR REPLACE INTO ranges (conversation_id, epoch, min_seq, max_seq) VALUES (?, ?, ?, ?)"
        var insStmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, insertSQL, -1, &insStmt, nil) == SQLITE_OK, let insStmt else { return false }
        defer { sqlite3_finalize(insStmt) }
        bindText(insStmt, index: 1, value: conversation)
        sqlite3_bind_int64(insStmt, 2, Int64(epoch))
        sqlite3_bind_int64(insStmt, 3, Int64(mergedMin))
        sqlite3_bind_int64(insStmt, 4, Int64(mergedMax))
        return sqlite3_step(insStmt) == SQLITE_DONE
    }

    // MARK: - Eviction

    private func pruneIfOverBudget(db: OpaquePointer, keeping activeConversation: String) {
        var total = cachedTotalBytes ?? queryTotalBytes(db: db)
        cachedTotalBytes = total
        guard total > maxBytes else { return }
        let target = Int(Double(maxBytes) * 0.8)

        // First evict least-recently-used other conversations whole (tracking freed bytes without re-scanning SUM(byte_size)).
        let lruSQL = "SELECT conversation_id FROM conversations WHERE conversation_id != ? ORDER BY updated_at ASC"
        var stmt: OpaquePointer?
        var candidates: [String] = []
        if sqlite3_prepare_v2(db, lruSQL, -1, &stmt, nil) == SQLITE_OK, let stmt {
            bindText(stmt, index: 1, value: activeConversation)
            while sqlite3_step(stmt) == SQLITE_ROW {
                if let cStr = sqlite3_column_text(stmt, 0) {
                    candidates.append(String(cString: cStr))
                }
            }
            sqlite3_finalize(stmt)
        }

        for conv in candidates where total > target {
            let freed = queryConversationBytes(db: db, conversation: conv)
            if execute(db, sql: "BEGIN IMMEDIATE") {
                deleteConversationRows(db: db, conversation: conv)
                _ = deleteConversationMeta(db: db, conversation: conv)
                if execute(db, sql: "COMMIT") {
                    total = max(0, total - freed)
                } else {
                    _ = execute(db, sql: "ROLLBACK")
                    cachedTotalBytes = nil
                    return
                }
            }
        }

        // If the single active conversation alone exceeds the cap, trim its oldest ranges first.
        guard total > target, let meta = fetchConversationMeta(db: db, conversation: activeConversation) else {
            cachedTotalBytes = total
            return
        }
        let ranges = cachedRanges(conversation: activeConversation, epoch: meta.epoch)
        // Drop older disconnected ranges before trimming the newest contiguous window.
        for range in ranges.dropLast() where total > target {
            let freed = queryRangeBytes(
                db: db, conversation: activeConversation, epoch: meta.epoch, minSeq: range.minSeq, maxSeq: range.maxSeq)
            if execute(db, sql: "BEGIN IMMEDIATE") {
                deleteEntryRange(
                    db: db, conversation: activeConversation, epoch: meta.epoch, minSeq: range.minSeq,
                    maxSeq: range.maxSeq)
                deleteSingleRange(db: db, conversation: activeConversation, epoch: meta.epoch, minSeq: range.minSeq)
                if execute(db, sql: "COMMIT") {
                    total = max(0, total - freed)
                } else {
                    _ = execute(db, sql: "ROLLBACK")
                    cachedTotalBytes = nil
                    return
                }
            }
        }

        // If a single long-running conversation's newest contiguous range still exceeds the budget,
        // trim from its oldest front while preserving the newest 200 entries.
        guard total > target, let newest = ranges.last else {
            cachedTotalBytes = total
            return
        }
        let keepTail = 200
        let maxTrimEnd = newest.maxSeq - keepTail
        guard maxTrimEnd >= newest.minSeq else {
            cachedTotalBytes = total
            return
        }

        let scanSQL = """
            SELECT seq, byte_size FROM entries
            WHERE conversation_id = ? AND epoch = ? AND seq >= ? AND seq <= ?
            ORDER BY seq ASC
            """
        var scanStmt: OpaquePointer?
        var trimThroughSeq: Int?
        var bytesToFree = total - target
        var freed = 0
        if sqlite3_prepare_v2(db, scanSQL, -1, &scanStmt, nil) == SQLITE_OK, let scanStmt {
            bindText(scanStmt, index: 1, value: activeConversation)
            sqlite3_bind_int64(scanStmt, 2, Int64(meta.epoch))
            sqlite3_bind_int64(scanStmt, 3, Int64(newest.minSeq))
            sqlite3_bind_int64(scanStmt, 4, Int64(maxTrimEnd))
            while bytesToFree > 0, sqlite3_step(scanStmt) == SQLITE_ROW {
                let seq = Int(sqlite3_column_int64(scanStmt, 0))
                let size = Int(sqlite3_column_int64(scanStmt, 1))
                trimThroughSeq = seq
                bytesToFree -= size
                freed += size
            }
            sqlite3_finalize(scanStmt)
        }

        if let trimThroughSeq, trimThroughSeq < newest.maxSeq, execute(db, sql: "BEGIN IMMEDIATE") {
            deleteEntryRange(
                db: db, conversation: activeConversation, epoch: meta.epoch, minSeq: newest.minSeq,
                maxSeq: trimThroughSeq)
            deleteSingleRange(db: db, conversation: activeConversation, epoch: meta.epoch, minSeq: newest.minSeq)
            _ = mergeRange(
                db: db, conversation: activeConversation, epoch: meta.epoch, minSeq: trimThroughSeq + 1,
                maxSeq: newest.maxSeq)
            if execute(db, sql: "COMMIT") {
                total = max(0, total - freed)
            } else {
                _ = execute(db, sql: "ROLLBACK")
                cachedTotalBytes = nil
                return
            }
        }
        cachedTotalBytes = total
    }

    // MARK: - Queries

    func fetchConversationMeta(db: OpaquePointer, conversation: String) -> (
        epoch: Int, total: Int, mediaRev: Int
    )? {
        let sql = "SELECT epoch, total, media_rev FROM conversations WHERE conversation_id = ?"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return nil }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        guard sqlite3_step(stmt) == SQLITE_ROW else { return nil }
        return (
            Int(sqlite3_column_int64(stmt, 0)),
            Int(sqlite3_column_int64(stmt, 1)),
            Int(sqlite3_column_int64(stmt, 2))
        )
    }

    private func upsertConversationMeta(
        db: OpaquePointer, conversation: String, epoch: Int, total: Int, mediaRev: Int
    ) -> Bool {
        let sql = """
            INSERT OR REPLACE INTO conversations (conversation_id, epoch, total, updated_at, media_rev)
            VALUES (?, ?, ?, ?, ?)
            """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return false }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        sqlite3_bind_int64(stmt, 2, Int64(epoch))
        sqlite3_bind_int64(stmt, 3, Int64(total))
        sqlite3_bind_int64(stmt, 4, Int64(Date().timeIntervalSince1970 * 1000))
        sqlite3_bind_int64(stmt, 5, Int64(mediaRev))
        return sqlite3_step(stmt) == SQLITE_DONE
    }

    private func touchConversation(db: OpaquePointer, conversation: String) {
        let now = Date()
        if let prev = touchedAt[conversation], now.timeIntervalSince(prev) < 60 { return }
        touchedAt[conversation] = now
        let sql = "UPDATE conversations SET updated_at = ? WHERE conversation_id = ?"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return }
        defer { sqlite3_finalize(stmt) }
        sqlite3_bind_int64(stmt, 1, Int64(now.timeIntervalSince1970 * 1000))
        bindText(stmt, index: 2, value: conversation)
        _ = sqlite3_step(stmt)
    }

    private func deleteConversationMeta(db: OpaquePointer, conversation: String) -> Bool {
        let sql = "DELETE FROM conversations WHERE conversation_id = ?"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return false }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        return sqlite3_step(stmt) == SQLITE_DONE
    }

    private func deleteConversationRows(db: OpaquePointer, conversation: String) {
        for sql in [
            "DELETE FROM entries WHERE conversation_id = ?",
            "DELETE FROM ranges WHERE conversation_id = ?",
        ] {
            var stmt: OpaquePointer?
            if sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt {
                bindText(stmt, index: 1, value: conversation)
                _ = sqlite3_step(stmt)
                sqlite3_finalize(stmt)
            }
        }
    }

    private func deleteEntryRange(db: OpaquePointer, conversation: String, epoch: Int, minSeq: Int, maxSeq: Int) {
        let sql = "DELETE FROM entries WHERE conversation_id = ? AND epoch = ? AND seq >= ? AND seq <= ?"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        sqlite3_bind_int64(stmt, 2, Int64(epoch))
        sqlite3_bind_int64(stmt, 3, Int64(minSeq))
        sqlite3_bind_int64(stmt, 4, Int64(maxSeq))
        _ = sqlite3_step(stmt)
    }

    private func deleteSingleRange(db: OpaquePointer, conversation: String, epoch: Int, minSeq: Int) {
        let sql = "DELETE FROM ranges WHERE conversation_id = ? AND epoch = ? AND min_seq = ?"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        sqlite3_bind_int64(stmt, 2, Int64(epoch))
        sqlite3_bind_int64(stmt, 3, Int64(minSeq))
        _ = sqlite3_step(stmt)
    }

    private func fetchTopRange(db: OpaquePointer, conversation: String, epoch: Int) -> (minSeq: Int, maxSeq: Int)? {
        let sql = """
            SELECT min_seq, max_seq FROM ranges
            WHERE conversation_id = ? AND epoch = ?
            ORDER BY max_seq DESC LIMIT 1
            """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return nil }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        sqlite3_bind_int64(stmt, 2, Int64(epoch))
        guard sqlite3_step(stmt) == SQLITE_ROW else { return nil }
        return (Int(sqlite3_column_int64(stmt, 0)), Int(sqlite3_column_int64(stmt, 1)))
    }

    private func fetchRangeContaining(db: OpaquePointer, conversation: String, epoch: Int, seq: Int) -> (
        minSeq: Int, maxSeq: Int
    )? {
        let sql = """
            SELECT min_seq, max_seq FROM ranges
            WHERE conversation_id = ? AND epoch = ? AND min_seq <= ? AND max_seq >= ?
            LIMIT 1
            """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return nil }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        sqlite3_bind_int64(stmt, 2, Int64(epoch))
        sqlite3_bind_int64(stmt, 3, Int64(seq))
        sqlite3_bind_int64(stmt, 4, Int64(seq))
        guard sqlite3_step(stmt) == SQLITE_ROW else { return nil }
        return (Int(sqlite3_column_int64(stmt, 0)), Int(sqlite3_column_int64(stmt, 1)))
    }

    private func fetchEntries(
        db: OpaquePointer,
        conversation: String,
        epoch: Int,
        minSeq: Int,
        upperExclusiveSeq: Int,
        limit: Int
    ) -> [ProjectedEntry] {
        let sql = """
            SELECT payload FROM entries
            WHERE conversation_id = ? AND epoch = ? AND seq >= ? AND seq < ?
            ORDER BY seq DESC LIMIT ?
            """
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return [] }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        sqlite3_bind_int64(stmt, 2, Int64(epoch))
        sqlite3_bind_int64(stmt, 3, Int64(minSeq))
        sqlite3_bind_int64(stmt, 4, Int64(upperExclusiveSeq))
        sqlite3_bind_int64(stmt, 5, Int64(limit))

        var decoded: [ProjectedEntry] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            let count = Int(sqlite3_column_bytes(stmt, 0))
            guard count > 0, let raw = sqlite3_column_blob(stmt, 0) else { continue }
            let data = Data(bytes: raw, count: count)
            if let entry = try? decoder.decode(ProjectedEntry.self, from: data) {
                decoded.append(entry)
            }
        }
        decoded.reverse()
        return decoded
    }

    private func queryTotalBytes(db: OpaquePointer) -> Int {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, "SELECT COALESCE(SUM(byte_size), 0) FROM entries", -1, &stmt, nil) == SQLITE_OK,
            let stmt
        else {
            return 0
        }
        defer { sqlite3_finalize(stmt) }
        guard sqlite3_step(stmt) == SQLITE_ROW else { return 0 }
        return Int(sqlite3_column_int64(stmt, 0))
    }

    private func queryConversationBytes(db: OpaquePointer, conversation: String) -> Int {
        var stmt: OpaquePointer?
        guard
            sqlite3_prepare_v2(
                db, "SELECT COALESCE(SUM(byte_size), 0) FROM entries WHERE conversation_id = ?", -1, &stmt, nil)
                == SQLITE_OK, let stmt
        else {
            return 0
        }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        guard sqlite3_step(stmt) == SQLITE_ROW else { return 0 }
        return Int(sqlite3_column_int64(stmt, 0))
    }

    private func queryRangeBytes(db: OpaquePointer, conversation: String, epoch: Int, minSeq: Int, maxSeq: Int) -> Int {
        let sql =
            "SELECT COALESCE(SUM(byte_size), 0) FROM entries WHERE conversation_id = ? AND epoch = ? AND seq >= ? AND seq <= ?"
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return 0 }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: conversation)
        sqlite3_bind_int64(stmt, 2, Int64(epoch))
        sqlite3_bind_int64(stmt, 3, Int64(minSeq))
        sqlite3_bind_int64(stmt, 4, Int64(maxSeq))
        guard sqlite3_step(stmt) == SQLITE_ROW else { return 0 }
        return Int(sqlite3_column_int64(stmt, 0))
    }

    func bindOptionalText(_ stmt: OpaquePointer, index: Int32, value: String?) {
        if let value { bindText(stmt, index: index, value: value) } else { sqlite3_bind_null(stmt, index) }
    }

    // MARK: - SQLite Lifecycle

    func openIfNeeded() -> OpaquePointer? {
        if let dbHandle { return dbHandle.pointer }
        if let url = databaseURL {
            do {
                try FileManager.default.createDirectory(
                    at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            } catch {
                return nil
            }
            if let opened = openDatabase(path: url.path) {
                self.dbHandle = SQLiteHandle(opened)
                return opened
            }
            // Corrupt cache file: discard and recreate cleanly.
            removeDatabaseFiles(at: url)
            if let opened = openDatabase(path: url.path) {
                self.dbHandle = SQLiteHandle(opened)
                return opened
            }
            return nil
        } else {
            guard let opened = openDatabase(path: ":memory:") else { return nil }
            self.dbHandle = SQLiteHandle(opened)
            return opened
        }
    }

    private func openDatabase(path: String) -> OpaquePointer? {
        var handle: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        guard sqlite3_open_v2(path, &handle, flags, nil) == SQLITE_OK, let handle else {
            if let handle { sqlite3_close_v2(handle) }
            return nil
        }
        sqlite3_busy_timeout(handle, 2000)
        // The cache only mirrors the host: one written by another version of this store is dropped, not converted
        // (`openIfNeeded` deletes the file and opens a new one).
        if path != ":memory:", tableExists(handle, name: "entries"), userVersion(handle) != Self.cacheSchemaVersion {
            sqlite3_close_v2(handle)
            return nil
        }
        let setup = """
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            CREATE TABLE IF NOT EXISTS conversations (
                conversation_id TEXT PRIMARY KEY,
                epoch INTEGER NOT NULL,
                total INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                media_rev INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS entries (
                conversation_id TEXT NOT NULL,
                epoch INTEGER NOT NULL,
                seq INTEGER NOT NULL,
                payload BLOB NOT NULL,
                byte_size INTEGER NOT NULL,
                search_role TEXT,
                search_text TEXT,
                search_fold TEXT,
                search_ts REAL,
                entry_id TEXT,
                PRIMARY KEY (conversation_id, epoch, seq)
            );
            CREATE TABLE IF NOT EXISTS ranges (
                conversation_id TEXT NOT NULL,
                epoch INTEGER NOT NULL,
                min_seq INTEGER NOT NULL,
                max_seq INTEGER NOT NULL,
                PRIMARY KEY (conversation_id, epoch, min_seq)
            );
            CREATE INDEX IF NOT EXISTS idx_entries_search ON entries (conversation_id, epoch, search_role, seq DESC);
            PRAGMA user_version = \(Self.cacheSchemaVersion);
            """
        guard execute(handle, sql: setup) else {
            sqlite3_close_v2(handle)
            return nil
        }
        return handle
    }

    /// Raise it when the tables, what `extractSearchIndex` writes or what a stored entry holds change (6: a tool
    /// result carries the answers its `ask_user` got in its turn, protocol 14): the cache is then rebuilt from the host.
    private static let cacheSchemaVersion: Int32 = 7

    private func userVersion(_ db: OpaquePointer) -> Int32 {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, "PRAGMA user_version", -1, &stmt, nil) == SQLITE_OK, let stmt else { return 0 }
        defer { sqlite3_finalize(stmt) }
        return sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) : 0
    }

    private func tableExists(_ db: OpaquePointer, name: String) -> Bool {
        var stmt: OpaquePointer?
        guard
            sqlite3_prepare_v2(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", -1, &stmt, nil)
                == SQLITE_OK, let stmt
        else { return false }
        defer { sqlite3_finalize(stmt) }
        bindText(stmt, index: 1, value: name)
        return sqlite3_step(stmt) == SQLITE_ROW
    }

    private func removeDatabaseFiles(at url: URL) {
        let fm = FileManager.default
        for suffix in ["", "-wal", "-shm"] {
            try? fm.removeItem(atPath: url.path + suffix)
        }
    }

    func execute(_ db: OpaquePointer, sql: String) -> Bool {
        sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK
    }

    func bindText(_ stmt: OpaquePointer, index: Int32, value: String) {
        value.withCString { cStr in
            _ = sqlite3_bind_text(stmt, index, cStr, -1, Self.transientDestructor)
        }
    }

    func bindBlob(_ stmt: OpaquePointer, index: Int32, data: Data) {
        data.withUnsafeBytes { raw in
            _ = sqlite3_bind_blob(stmt, index, raw.baseAddress, Int32(raw.count), Self.transientDestructor)
        }
    }
}
