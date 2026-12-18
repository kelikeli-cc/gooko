import Foundation
import SQLite3

extension HistoryCacheStore {
    /// Keeps what is cached under `epoch`, for a delta snapshot of that epoch: the host matched the client's last entry,
    /// and an entry's `seq` stays the same entry across epochs, so a new process (or server) does not make them stale.
    public func adoptEpoch(conversation: String, epoch: Int, mediaRev: Int? = nil) {
        guard let db = openIfNeeded(), let meta = fetchConversationMeta(db: db, conversation: conversation) else {
            return
        }
        let nextMediaRev = mediaRev ?? meta.mediaRev
        guard meta.epoch != epoch || meta.mediaRev != nextMediaRev,
            execute(db, sql: "BEGIN IMMEDIATE")
        else { return }
        var committed = false
        defer { if !committed { _ = execute(db, sql: "ROLLBACK") } }
        if meta.epoch != epoch {
            for table in ["entries", "ranges", "conversations"] {
                var stmt: OpaquePointer?
                guard
                    sqlite3_prepare_v2(db, "UPDATE \(table) SET epoch = ? WHERE conversation_id = ?", -1, &stmt, nil)
                        == SQLITE_OK, let stmt
                else { return }
                defer { sqlite3_finalize(stmt) }
                sqlite3_bind_int64(stmt, 1, Int64(epoch))
                bindText(stmt, index: 2, value: conversation)
                guard sqlite3_step(stmt) == SQLITE_DONE else { return }
            }
        }
        if meta.mediaRev != nextMediaRev {
            var stmt: OpaquePointer?
            guard
                sqlite3_prepare_v2(
                    db, "UPDATE conversations SET media_rev = ? WHERE conversation_id = ?", -1, &stmt, nil)
                    == SQLITE_OK, let stmt
            else { return }
            defer { sqlite3_finalize(stmt) }
            sqlite3_bind_int64(stmt, 1, Int64(nextMediaRev))
            bindText(stmt, index: 2, value: conversation)
            guard sqlite3_step(stmt) == SQLITE_DONE else { return }
        }
        committed = execute(db, sql: "COMMIT")
    }

    /// Replaces already-cached entries in place (e.g. after background media ingestion emits `entry_updated`)
    /// without inserting holes or modifying contiguous `ranges`.
    public func replaceEntries(
        conversation: String, epoch: Int, entries: [ProjectedEntry], mediaRev: Int? = nil
    ) {
        guard !entries.isEmpty, let db = openIfNeeded() else { return }
        guard let meta = fetchConversationMeta(db: db, conversation: conversation), meta.epoch == epoch else { return }
        guard execute(db, sql: "BEGIN IMMEDIATE") else { return }
        var committed = false
        defer { if !committed { _ = execute(db, sql: "ROLLBACK") } }

        let oldSizeSQL = "SELECT byte_size FROM entries WHERE conversation_id = ? AND epoch = ? AND seq = ?"
        let updateSQL = """
            UPDATE entries
            SET payload = ?, byte_size = ?, search_role = ?, search_text = ?, search_fold = ?, search_ts = ?, entry_id = ?
            WHERE conversation_id = ? AND epoch = ? AND seq = ?
            """
        var oldStmt: OpaquePointer?
        var updStmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, oldSizeSQL, -1, &oldStmt, nil) == SQLITE_OK, let oldStmt,
            sqlite3_prepare_v2(db, updateSQL, -1, &updStmt, nil) == SQLITE_OK, let updStmt
        else { return }
        defer {
            sqlite3_finalize(oldStmt)
            sqlite3_finalize(updStmt)
        }

        var deltaBytes = 0
        for item in entries {
            sqlite3_reset(oldStmt)
            sqlite3_clear_bindings(oldStmt)
            bindText(oldStmt, index: 1, value: conversation)
            sqlite3_bind_int64(oldStmt, 2, Int64(epoch))
            sqlite3_bind_int64(oldStmt, 3, Int64(item.seq))
            guard sqlite3_step(oldStmt) == SQLITE_ROW else { continue }
            let oldBytes = Int(sqlite3_column_int64(oldStmt, 0))
            guard let data = try? encoder.encode(item) else { continue }
            let idx = Self.extractSearchIndex(item)

            sqlite3_reset(updStmt)
            sqlite3_clear_bindings(updStmt)
            bindBlob(updStmt, index: 1, data: data)
            sqlite3_bind_int64(updStmt, 2, Int64(data.count))
            bindText(updStmt, index: 3, value: idx?.role ?? "")
            bindOptionalText(updStmt, index: 4, value: idx?.text)
            bindOptionalText(updStmt, index: 5, value: idx?.text.lowercased())
            if let ts = idx?.tsMs { sqlite3_bind_double(updStmt, 6, ts) } else { sqlite3_bind_null(updStmt, 6) }
            bindOptionalText(updStmt, index: 7, value: idx?.entryId)
            bindText(updStmt, index: 8, value: conversation)
            sqlite3_bind_int64(updStmt, 9, Int64(epoch))
            sqlite3_bind_int64(updStmt, 10, Int64(item.seq))
            guard sqlite3_step(updStmt) == SQLITE_DONE else { return }
            deltaBytes += data.count - oldBytes
        }

        if let mediaRev, mediaRev != meta.mediaRev {
            var revStmt: OpaquePointer?
            guard
                sqlite3_prepare_v2(
                    db, "UPDATE conversations SET media_rev = ?, updated_at = ? WHERE conversation_id = ?", -1,
                    &revStmt, nil) == SQLITE_OK, let revStmt
            else { return }
            defer { sqlite3_finalize(revStmt) }
            sqlite3_bind_int64(revStmt, 1, Int64(mediaRev))
            sqlite3_bind_int64(revStmt, 2, Int64(Date().timeIntervalSince1970 * 1000))
            bindText(revStmt, index: 3, value: conversation)
            guard sqlite3_step(revStmt) == SQLITE_DONE else { return }
        }

        guard execute(db, sql: "COMMIT") else { return }
        committed = true
        if let prevTotal = cachedTotalBytes {
            cachedTotalBytes = max(0, prevTotal + deltaBytes)
        }
        touchedAt[conversation] = Date()
    }
}
