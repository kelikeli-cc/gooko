// memory/ in the search index (recall_history): a person's Gooko and assistants keep what they remember as
// Markdown topic files in their homes. The files are cut into chunks (a list item with the lines under it, a paragraph),
// labelled with the file's title and the heading above them, and indexed with the conversations' tokenizer (CJK
// bigrams, BM25). The files are the truth and anyone may edit them: a search first brings the homes it looks in up to
// date by size and modification time, so what was written a moment ago is found and what was deleted is gone.
import { readFileSync, statSync } from "node:fs";
import { basename, relative } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { memoryFiles } from "../assistant.ts";
import { buildFtsQuery, buildSearchTokens, buildSnippet, foldWidth, matchesAllTerms } from "../search.ts";
import { withoutSourceMarks } from "../shared/memory-notes.ts";
import { findRelatedMemory, type RelatedMemoryHit, type RelatedMemoryOptions } from "./related.ts";

export interface MemoryChunk {
  /** The heading the chunk is under (not the file's title); "" before the first one. */
  readonly heading: string;
  /** Under a `## History` (or 历史) heading: superseded facts kept for the record. */
  readonly history: boolean;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly text: string;
}

export interface MemoryHit {
  readonly conversationId: string;
  /** Relative to the home, e.g. `memory/people.md`. */
  readonly path: string;
  readonly title: string;
  readonly heading: string;
  readonly history: boolean;
  /** `12` or `12-18`. */
  readonly lines: string;
  readonly snippet: string;
  /** Has only some of the words (the looser search after too few chunks had all of them). */
  readonly partial: boolean;
}

/** Where a person's memory is: a conversation (their Gooko, an assistant) and its home. */
export interface MemoryScope {
  readonly conversationId: string;
  readonly home: string;
}

const MAX_FILE_BYTES = 512 * 1024;
/** Bumped when the tokens change: the index is emptied and rebuilt from the files at the next searches. */
const MEMORY_INDEX_VERSION = "2";
/** Fewer chunks than this with all the words: the ones with some of them follow. */
const STRICT_ENOUGH = 3;
const MAX_CHUNK_CHARS = 1200;
const HISTORY_HEADING = /^(history|历史|过时|已过时)/i;
const LIST_ITEM = /^([-*+]|\d+[.)])\s/;
const FENCE = /^\s*(```|~~~)/;

/** A memory file cut into chunks; its title is the first `# ` heading. */
export function chunkMarkdown(text: string): { readonly title: string; readonly chunks: MemoryChunk[] } {
  const lines = text.split("\n");
  const chunks: MemoryChunk[] = [];
  let title = "";
  let heading = "";
  let historyLevel = 0;
  let fence = false;
  let current: { start: number; lines: string[]; chars: number } | undefined;
  const flush = (end: number) => {
    const body = current?.lines.join("\n").trim();
    if (current && body) chunks.push({ heading, history: historyLevel > 0, lineStart: current.start, lineEnd: end, text: body });
    current = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const n = i + 1;
    const line = lines[i]!.trimEnd();
    if (!fence) {
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        flush(n - 1);
        const level = h[1]!.length;
        const label = h[2]!.trim();
        if (level === 1 && !title) {
          title = label;
          continue;
        }
        if (historyLevel && level <= historyLevel) historyLevel = 0;
        if (HISTORY_HEADING.test(label)) historyLevel = level;
        heading = label;
        continue;
      }
      if (!line.trim()) {
        flush(n - 1);
        continue;
      }
      // A new top-level list item starts a chunk; indented lines belong to the item above them.
      if (LIST_ITEM.test(line)) flush(n - 1);
    }
    if (FENCE.test(line)) fence = !fence;
    current ??= { start: n, lines: [], chars: 0 };
    current.lines.push(line);
    current.chars += line.length + 1;
    if (current.chars > MAX_CHUNK_CHARS && !fence) flush(n);
  }
  flush(lines.length);
  return { title, chunks };
}

export class MemoryIndex {
  readonly #db: DatabaseSync;
  readonly #statements = new Map<string, StatementSync>();

  constructor(db: DatabaseSync) {
    this.#db = db;
    // External-content FTS5: one file's chunks can be replaced on their own (the conversations' index is contentless).
    db.exec(`
      CREATE TABLE IF NOT EXISTS memory_files (
        conversation_id TEXT NOT NULL,
        path TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        size INTEGER NOT NULL,
        PRIMARY KEY (conversation_id, path)
      );
      CREATE TABLE IF NOT EXISTS memory_chunks (
        chunk_id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        path TEXT NOT NULL,
        title TEXT NOT NULL,
        heading TEXT NOT NULL,
        history INTEGER NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL,
        plain_text TEXT NOT NULL,
        tokens TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_chunks_file ON memory_chunks (conversation_id, path);
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        tokens,
        content='memory_chunks',
        content_rowid='chunk_id',
        tokenize="unicode61 remove_diacritics 2 tokenchars '-_#'"
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts_vocab USING fts5vocab(memory_fts, instance);
      CREATE TRIGGER IF NOT EXISTS memory_chunks_ai AFTER INSERT ON memory_chunks BEGIN
        INSERT INTO memory_fts(rowid, tokens) VALUES (new.chunk_id, new.tokens);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_chunks_ad AFTER DELETE ON memory_chunks BEGIN
        INSERT INTO memory_fts(memory_fts, rowid, tokens) VALUES ('delete', old.chunk_id, old.tokens);
      END;
      CREATE TRIGGER IF NOT EXISTS memory_chunks_au AFTER UPDATE ON memory_chunks BEGIN
        INSERT INTO memory_fts(memory_fts, rowid, tokens) VALUES ('delete', old.chunk_id, old.tokens);
        INSERT INTO memory_fts(rowid, tokens) VALUES (new.chunk_id, new.tokens);
      END;
    `);
    const version = db.prepare("SELECT v FROM kv WHERE k = 'memory_index_version'").get() as { v: string } | undefined;
    if (version?.v !== MEMORY_INDEX_VERSION) {
      db.exec("DELETE FROM memory_chunks; DELETE FROM memory_files;");
      db.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('memory_index_version', ?)").run(MEMORY_INDEX_VERSION);
    }
  }

  #stmt(sql: string): StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  /** Brings one home's memory/ in the index up to date (files added, changed or gone since the last time). */
  sync(scope: MemoryScope): void {
    const { conversationId, home } = scope;
    const onDisk = new Map<string, { file: string; mtimeMs: number; size: number }>();
    for (const file of memoryFiles(home)) {
      try {
        const st = statSync(file);
        if (st.isFile() && st.size <= MAX_FILE_BYTES) onDisk.set(relative(home, file), { file, mtimeMs: st.mtimeMs, size: st.size });
      } catch {}
    }
    const known = new Map(
      (
        this.#stmt("SELECT path, mtime_ms, size FROM memory_files WHERE conversation_id = ?").all(conversationId) as {
          path: string;
          mtime_ms: number;
          size: number;
        }[]
      ).map((row) => [row.path, row]),
    );
    const changed = [...onDisk].filter(([path, f]) => known.get(path)?.mtime_ms !== f.mtimeMs || known.get(path)?.size !== f.size);
    const gone = [...known.keys()].filter((path) => !onDisk.has(path));
    if (changed.length === 0 && gone.length === 0) return;
    this.#db.exec("BEGIN");
    try {
      for (const path of gone) this.#forgetFile(conversationId, path);
      for (const [path, f] of changed) {
        let text: string;
        try {
          text = readFileSync(f.file, "utf8");
        } catch {
          this.#forgetFile(conversationId, path);
          continue;
        }
        this.#stmt("DELETE FROM memory_chunks WHERE conversation_id = ? AND path = ?").run(conversationId, path);
        const { title, chunks } = chunkMarkdown(text);
        const stem = basename(path, ".md");
        const insert = this.#stmt(
          "INSERT INTO memory_chunks (conversation_id, path, title, heading, history, line_start, line_end, plain_text, tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        );
        for (const c of chunks) {
          const tokens = buildSearchTokens(`${stem}\n${title}\n${c.heading}\n${withoutSourceMarks(c.text)}`);
          insert.run(conversationId, path, title || stem, c.heading, c.history ? 1 : 0, c.lineStart, c.lineEnd, c.text, tokens);
        }
        this.#stmt("INSERT OR REPLACE INTO memory_files (conversation_id, path, mtime_ms, size) VALUES (?, ?, ?, ?)").run(
          conversationId,
          path,
          f.mtimeMs,
          f.size,
        );
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Drops a home from the index (its conversation is gone). */
  forget(conversationId: string): void {
    this.#stmt("DELETE FROM memory_chunks WHERE conversation_id = ?").run(conversationId);
    this.#stmt("DELETE FROM memory_files WHERE conversation_id = ?").run(conversationId);
  }

  #forgetFile(conversationId: string, path: string): void {
    this.#stmt("DELETE FROM memory_chunks WHERE conversation_id = ? AND path = ?").run(conversationId, path);
    this.#stmt("DELETE FROM memory_files WHERE conversation_id = ? AND path = ?").run(conversationId, path);
  }

  /** The best chunks for `query` in these homes' memory (brought up to date first); superseded facts rank lower. */
  search(query: string, scopes: readonly MemoryScope[], limit = 8): MemoryHit[] {
    if (scopes.length === 0) return [];
    for (const scope of scopes) {
      try {
        this.sync(scope);
      } catch (error) {
        console.error(`indexing the memory of ${scope.conversationId} failed:`, error);
      }
    }
    const parsed = buildFtsQuery(query);
    if (!parsed.ftsMatch) return [];
    type Row = {
      chunk_id: number;
      conversation_id: string;
      path: string;
      title: string;
      heading: string;
      history: number;
      line_start: number;
      line_end: number;
      plain_text: string;
      score: number;
    };
    const ids = scopes.map((s) => s.conversationId);
    const find = (match: string): Row[] => {
      try {
        return this.#stmt(
          `SELECT c.chunk_id, c.conversation_id, c.path, c.title, c.heading, c.history, c.line_start, c.line_end, c.plain_text, bm25(memory_fts) AS score
           FROM memory_fts JOIN memory_chunks c ON c.chunk_id = memory_fts.rowid
           WHERE memory_fts MATCH ? AND c.conversation_id IN (${ids.map(() => "?").join(", ")})
           ORDER BY score LIMIT 200`,
        ).all(match, ...ids) as Row[];
      } catch {
        return [];
      }
    };
    const haystack = (row: Row) => foldWidth(`${row.path}\n${row.title}\n${row.heading}\n${row.plain_text}`.toLowerCase());
    const ranked = (rows: Row[]) =>
      rows.map((row) => ({ row, relevance: (1 - row.score) * (row.history ? 0.5 : 1) })).sort((a, b) => b.relevance - a.relevance);
    const strict = ranked(find(parsed.ftsMatch).filter((row) => matchesAllTerms(haystack(row), parsed.verifyTerms)));
    const found: { row: Row; terms: readonly string[]; partial: boolean }[] = strict.map(({ row }) => ({ row, terms: parsed.verifyTerms, partial: false }));
    // Too few with every word (`证书到期` has the pair 书到, a note says `证书 2027-03 到期`): the chunks with some of the
    // same clauses, after them; with three clauses or more, two of them at least (not `域名到期` for `证书到期`).
    if (strict.length < STRICT_ENOUGH && parsed.clauses.length >= 2) {
      const words = parsed.clauses.map((clause) =>
        clause
          .replace(/^"|"\*?$/g, "")
          .replace(/""/g, '"')
          .toLowerCase(),
      );
      const need = parsed.clauses.length >= 3 ? 2 : 1;
      const taken = new Set(strict.map(({ row }) => row.chunk_id));
      const loose = find(parsed.clauses.join(" OR "))
        .filter((row) => !taken.has(row.chunk_id))
        .map((row) => {
          const hay = haystack(row);
          return { row, terms: words.filter((word) => hay.includes(word)) };
        })
        .filter(({ terms }) => terms.length >= need);
      const relevance = new Map(ranked(loose.map(({ row }) => row)).map(({ row, relevance }) => [row.chunk_id, relevance]));
      loose.sort((a, b) => b.terms.length - a.terms.length || relevance.get(b.row.chunk_id)! - relevance.get(a.row.chunk_id)!);
      found.push(...loose.map(({ row, terms }) => ({ row, terms, partial: true })));
    }
    // A word in a file's title matches every chunk of it: a few per file, so one file does not fill the answer.
    const perFile = new Map<string, number>();
    return found
      .filter(({ row }) => {
        const key = `${row.conversation_id}\n${row.path}`;
        perFile.set(key, (perFile.get(key) ?? 0) + 1);
        return perFile.get(key)! <= 3;
      })
      .slice(0, limit)
      .map(({ row, terms, partial }) => ({
        conversationId: row.conversation_id,
        path: row.path,
        title: row.title,
        heading: row.heading,
        history: row.history === 1,
        lines: row.line_start === row.line_end ? String(row.line_start) : `${row.line_start}-${row.line_end}`,
        snippet: buildSnippet(row.plain_text, terms, 320).snippet,
        partial,
      }));
  }

  /** Finds memory passages related to a whole message (for per-turn auto-recall); never returns `## History` chunks. */
  related(text: string, scopes: readonly MemoryScope[], options?: RelatedMemoryOptions): RelatedMemoryHit[] {
    return this.relatedMany([text], scopes, options)[0] ?? [];
  }

  /** `related` for several messages, the scopes synced once. */
  relatedMany(texts: readonly string[], scopes: readonly MemoryScope[], options?: RelatedMemoryOptions): RelatedMemoryHit[][] {
    if (scopes.length === 0) return texts.map(() => []);
    for (const scope of scopes) {
      try {
        this.sync(scope);
      } catch (error) {
        console.error(`indexing the memory of ${scope.conversationId} failed:`, error);
      }
    }
    return texts.map((text) => findRelatedMemory(this.#db, scopes, text, options));
  }
}
