import Foundation
import Observation
import OSLog
import SwiftUI

/// Persists unsent composer text drafts across navigation & app restarts (14-day TTL, 50-entry LRU),
/// syncs conversation drafts across devices through the Gooko server (LWW + offline dirty tombstones),
/// and retains staged attachments & in-flight uploads across conversation switches.
@MainActor
@Observable
public final class ComposerDraftStore {
    public static let newSessionMessageKey = "__new_session_message__"
    public static let draftTTLMs: Double = 14 * 24 * 60 * 60 * 1000

    private static let storageKey = "gooko.composerDrafts.v2"
    private static let logger = Logger(subsystem: AppIdentity.bundleID, category: "drafts")
    private static let maxDrafts = 50
    private static let maxDraftChars = 64 * 1024

    private struct StoredDraft: Codable {
        var text: String
        /// Epoch milliseconds (matches Server & Desktop).
        var updatedAt: Double
        var dirtyCloud: Bool?
        /// The draft's files already on the host: synced with the text, and kept across a relaunch.
        var files: [FileObject]? = nil
        /// The passage the message being written replies to.
        var quote: MessageQuote? = nil

        var hasContent: Bool {
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !(files ?? []).isEmpty || quote != nil
        }

        var record: DraftRecord { DraftRecord(text: text, updatedAt: updatedAt, files: files, quote: quote) }
    }

    private struct DraftAside {
        var text = ""
        var attachments: [StagedAttachment] = []
        var quote: MessageQuote?
    }

    /// Monotonically incremented on attachment/composer state changes.
    public private(set) var revision: Int = 0
    /// Bumped only when list previews actually need refreshing (empty<->non-empty, flush, clear, remote sync),
    /// preventing hidden HomeShellView / ProjectSessionsView from re-evaluating on every keystroke in ChatView.
    public private(set) var listPreviewRevision: Int = 0
    /// Per-conversation remote revision counters so multiple `.draft` frames in one tick never overwrite each other.
    public private(set) var remoteRevisions: [String: Int] = [:]
    /// Bumped when a full `welcome` snapshot reconciles drafts.
    public private(set) var remoteSnapshotRevision: Int = 0

    /// Bumped when a quote is picked, taken out or synced: the chat reads its quote, and must not be drawn again for every
    /// step of an upload (`revision`).
    public private(set) var quoteRevision: Int = 0

    @ObservationIgnored private var previewCache: [String: String] = [:]

    @ObservationIgnored public var cloudPusher: (@MainActor (String, DraftRecord) async -> Bool)?
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let storageURL: URL?
    @ObservationIgnored private let nowMs: () -> Double
    @ObservationIgnored private let cloudDebounceNs: UInt64
    @ObservationIgnored private var textDrafts: [String: StoredDraft] = [:]
    @ObservationIgnored private var stagedAttachments: [String: [StagedAttachment]] = [:]
    /// Drafts that made room for a queued message being edited in their composer. Their uploads go on.
    @ObservationIgnored private var draftsAside: [String: DraftAside] = [:]
    @ObservationIgnored private var uploadTasks: [UUID: Task<Void, Never>] = [:]
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var cloudTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var dirty = false

    public init(
        defaults: UserDefaults = .standard,
        storageURL: URL? = nil,
        cloudDebounceMs: UInt64 = 600,
        nowMs: @escaping () -> Double = { Date().timeIntervalSince1970 * 1000 }
    ) {
        self.defaults = defaults
        // Production uses an atomic file in Application Support (avoiding multi-MB UserDefaults blobs in cfprefsd);
        // unit tests passing a custom UserDefaults suite stay isolated without touching disk unless storageURL is provided.
        self.storageURL = storageURL ?? (defaults === UserDefaults.standard ? Self.defaultStorageURL() : nil)
        self.cloudDebounceNs = cloudDebounceMs * 1_000_000
        self.nowMs = nowMs
        hydrate()
    }

    private static func defaultStorageURL() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return
            base
            .appendingPathComponent("Gooko", isDirectory: true)
            .appendingPathComponent("composer-drafts-v2.json")
    }

    private static func isCloudKey(_ key: String) -> Bool {
        !key.isEmpty && !key.hasPrefix("__")
    }

    private func isExpired(_ updatedAt: Double) -> Bool {
        nowMs() - updatedAt > Self.draftTTLMs
    }

    public func remoteRevision(for key: String) -> Int {
        remoteSnapshotRevision &+ (remoteRevisions[key] ?? 0)
    }

    public func text(for key: String) -> String {
        guard let entry = textDrafts[key] else { return "" }
        if isExpired(entry.updatedAt) {
            textDrafts.removeValue(forKey: key)
            schedulePersist()
            return ""
        }
        return entry.text
    }

    public func setText(_ raw: String, for key: String) {
        let clamped = raw.count > Self.maxDraftChars ? String(raw.prefix(Self.maxDraftChars)) : raw
        let prevEntry = textDrafts[key]
        let existing = prevEntry?.text ?? ""
        guard clamped != existing else { return }

        if clamped.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            guard let prevEntry, !prevEntry.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            if Self.isCloudKey(key) {
                edit(key) { $0.text = "" }
            } else {
                textDrafts.removeValue(forKey: key)
            }
            previewCache.removeValue(forKey: key)
            revision &+= 1
            listPreviewRevision &+= 1
            schedulePersist()
            scheduleCloudPush(key: key, immediate: true)
            return
        }
        let wasEmpty = prevEntry?.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true
        edit(key) { $0.text = clamped }
        previewCache.removeValue(forKey: key)
        enforceLimit()
        if wasEmpty { listPreviewRevision &+= 1 }
        schedulePersist()
        scheduleCloudPush(key: key, immediate: false)
    }

    /// What the draft replies to.
    public func quote(for key: String) -> MessageQuote? {
        _ = quoteRevision
        return textDrafts[key]?.quote
    }

    /// A new quote takes the place of the last; nil takes it out.
    public func setQuote(_ quote: MessageQuote?, for key: String) {
        guard Self.isCloudKey(key), textDrafts[key]?.quote != quote else { return }
        edit(key) { $0.quote = quote }
        enforceLimit()
        quoteRevision &+= 1
        revision &+= 1
        listPreviewRevision &+= 1
        schedulePersist()
        scheduleCloudPush(key: key, immediate: true)
    }

    /// Changes one part of a draft on this device: the rest of it stays, and all of it goes to the cloud.
    private func edit(_ key: String, _ change: (inout StoredDraft) -> Void) {
        var entry = textDrafts[key] ?? StoredDraft(text: "", updatedAt: 0)
        change(&entry)
        entry.updatedAt = nowMs()
        entry.dirtyCloud = true
        textDrafts[key] = entry
    }

    public func attachments(for key: String) -> [StagedAttachment] {
        stagedAttachments[key] ?? []
    }

    public func setAttachments(_ items: [StagedAttachment], for key: String) {
        let hadItems = !(stagedAttachments[key]?.isEmpty ?? true)
        if items.isEmpty {
            guard hadItems else { return }
            stagedAttachments.removeValue(forKey: key)
        } else {
            stagedAttachments[key] = items
        }
        syncRefs(key)
        revision &+= 1
    }

    public func appendAttachment(_ item: StagedAttachment, for key: String) {
        var list = stagedAttachments[key] ?? []
        list.append(item)
        stagedAttachments[key] = list
        syncRefs(key)
        revision &+= 1
    }

    /// One text under another in the same draft.
    public static func joined(_ first: String, _ second: String) -> String {
        let blank = { (text: String) in text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        if blank(first) { return second }
        if blank(second) { return first }
        var head = first[...]
        while head.last?.isWhitespace == true { head.removeLast() }
        return "\(head)\n\n\(second)"
    }

    /// Messages no agent got go back behind what the draft has: words, files, and the first quote if it has none. On
    /// disk when it returns, as the host is told to let go of them next. Returns the ones that fit.
    public func putBack(_ items: [QueuedMessage], for key: String) -> [QueuedMessage] {
        var words = text(for: key)
        let taken = Array(
            items.prefix { item in
                let next = Self.joined(words, item.text.trimmingCharacters(in: .whitespacesAndNewlines))
                guard next.count <= Self.maxDraftChars else { return false }
                words = next
                return true
            })
        guard !taken.isEmpty else { return [] }
        var tray = attachments(for: key)
        for file in taken.flatMap({ $0.files ?? [] }) where !tray.contains(where: { $0.uploadedFile?.id == file.id }) {
            tray.append(Self.staged(file))
        }
        stagedAttachments[key] = tray.isEmpty ? nil : tray
        let refs = tray.compactMap { $0.error == nil ? $0.uploadedFile : nil }
        edit(key) {
            $0.text = words
            $0.files = refs.isEmpty ? nil : refs
            $0.quote = $0.quote ?? taken.compactMap(\.quote).first
        }
        previewCache.removeValue(forKey: key)
        enforceLimit()
        quoteRevision &+= 1
        revision &+= 1
        listPreviewRevision &+= 1
        dirty = true
        flush()
        scheduleCloudPush(key: key, immediate: true)
        return taken
    }

    /// Empties the composer for a queued message to be edited in it; the draft, with `text` as typed, waits aside.
    func setAside(text: String, for key: String) {
        addAside(text: text, attachments: attachments(for: key), quote: textDrafts[key]?.quote, for: key)
        // Out of the tray first: emptying it would end their uploads.
        if stagedAttachments.removeValue(forKey: key) != nil { revision &+= 1 }
        clear(for: key)
    }

    /// More for the draft set aside, before what it has.
    func addAside(text: String, attachments: [StagedAttachment], quote: MessageQuote?, for key: String) {
        var aside = draftsAside[key] ?? DraftAside()
        aside.text = Self.joined(text, aside.text)
        aside.attachments =
            attachments.filter { item in !aside.attachments.contains { $0.id == item.id } }
            + aside.attachments
        aside.quote = aside.quote ?? quote
        draftsAside[key] = aside
    }

    func hasAside(for key: String) -> Bool { draftsAside[key] != nil }

    /// The draft set aside is the draft again, its attachments as they are by now. What was edited in its place goes, or
    /// with `edited` stays under it. Returns the words for the composer (a draft here is cut at `maxDraftChars`).
    func restoreAside(for key: String, keeping edited: String? = nil) -> String {
        guard let aside = draftsAside.removeValue(forKey: key) else {
            let words = Self.joined(text(for: key), edited ?? "")
            setText(words, for: key)
            return words
        }
        if edited == nil { clear(for: key) }
        let words = Self.joined(aside.text, edited ?? "")
        setText(words, for: key)
        setQuote(aside.quote, for: key)
        setAttachments(aside.attachments + attachments(for: key), for: key)
        return words
    }

    /// Whether the draft still has it, in the tray or set aside.
    func holdsAttachment(_ id: UUID, for key: String) -> Bool {
        (attachments(for: key) + (draftsAside[key]?.attachments ?? [])).contains { $0.id == id }
    }

    public func updateAttachment(id: UUID, for key: String, mutate: (inout StagedAttachment) -> Void) {
        if let idx = draftsAside[key]?.attachments.firstIndex(where: { $0.id == id }) {
            mutate(&draftsAside[key]!.attachments[idx])
            return
        }
        guard var list = stagedAttachments[key], let idx = list.firstIndex(where: { $0.id == id }) else { return }
        mutate(&list[idx])
        stagedAttachments[key] = list
        syncRefs(key)
        revision &+= 1
    }

    public func removeAttachment(id: UUID, for key: String) {
        guard var list = stagedAttachments[key], let index = list.firstIndex(where: { $0.id == id }) else { return }
        release([list.remove(at: index)])
        if list.isEmpty { stagedAttachments.removeValue(forKey: key) } else { stagedAttachments[key] = list }
        syncRefs(key)
        revision &+= 1
    }

    /// Attachments leave the tray: an upload still going stops, and the copy kept to send a failed file again goes too
    /// (it can be as large as any attachment).
    private func release(_ items: [StagedAttachment]) {
        for item in items {
            uploadTasks.removeValue(forKey: item.id)?.cancel()
            if let file = item.retryFile { try? FileManager.default.removeItem(at: file) }
        }
    }

    /// After the tray changed: when the files on the host are not what the draft has, the draft takes them
    /// (stamped now) and goes to the cloud, so another device sees them.
    private func syncRefs(_ key: String) {
        guard Self.isCloudKey(key) else { return }
        let refs = (stagedAttachments[key] ?? []).compactMap { $0.error == nil ? $0.uploadedFile : nil }
        guard (textDrafts[key]?.files ?? []).map({ "\($0.id):\($0.name)" }) != refs.map({ "\($0.id):\($0.name)" })
        else {
            return
        }
        edit(key) { $0.files = refs.isEmpty ? nil : refs }
        previewCache.removeValue(forKey: key)
        enforceLimit()
        schedulePersist()
        scheduleCloudPush(key: key, immediate: true)
    }

    /// A synced file as the tray shows it: on the host already, its picture loaded when shown.
    private static func staged(_ ref: FileObject) -> StagedAttachment {
        var item = StagedAttachment(
            name: ref.name, previewImage: nil, byteSize: ref.size,
            isVideo: ref.isVideo)
        item.uploadedFile = ref
        item.uploadProgress = 1
        return item
    }

    /// A newer draft from the host: its files replace the uploaded ones here; ones still uploading here stay.
    private func adoptRemoteFiles(_ key: String, _ refs: [FileObject]) {
        let previous = stagedAttachments[key] ?? []
        var byId: [String: [StagedAttachment]] = [:]
        for item in previous {
            if let ref = item.uploadedFile { byId[ref.id, default: []].append(item) }
        }
        let kept = refs.map { ref -> StagedAttachment in
            if var list = byId[ref.id], !list.isEmpty {
                let reused = list.removeFirst()
                byId[ref.id] = list
                return reused
            }
            return Self.staged(ref)
        }
        let next = kept + previous.filter { $0.uploadedFile == nil }
        if next.isEmpty { stagedAttachments.removeValue(forKey: key) } else { stagedAttachments[key] = next }
    }

    public func registerUploadTask(id: UUID, task: Task<Void, Never>) {
        uploadTasks[id]?.cancel()
        uploadTasks[id] = task
    }

    public func finishUploadTask(id: UUID) {
        uploadTasks.removeValue(forKey: id)
    }

    /// Clears the submitted text and quote only if the user hasn't already started typing a new message while sending.
    public func clearSubmitted(
        for key: String, expectedText: String, submittedAttachmentIds: Set<UUID>, quote: MessageQuote? = nil
    ) {
        var changed = false
        if let current = textDrafts[key], current.text == expectedText {
            if Self.isCloudKey(key) {
                edit(key) {
                    $0.text = ""
                    if $0.quote == quote { $0.quote = nil }
                }
                if quote != nil { quoteRevision &+= 1 }
            } else {
                textDrafts.removeValue(forKey: key)
            }
            schedulePersist()
            scheduleCloudPush(key: key, immediate: true)
            changed = true
        }
        if !submittedAttachmentIds.isEmpty, var existing = stagedAttachments[key] {
            let before = existing.count
            release(existing.filter { submittedAttachmentIds.contains($0.id) })
            existing.removeAll { submittedAttachmentIds.contains($0.id) }
            if existing.count != before {
                if existing.isEmpty {
                    stagedAttachments.removeValue(forKey: key)
                } else {
                    stagedAttachments[key] = existing
                }
                syncRefs(key)
                changed = true
            }
        }
        if changed {
            previewCache.removeValue(forKey: key)
            revision &+= 1
            listPreviewRevision &+= 1
        }
    }

    public func clear(for key: String, syncCloud: Bool = true) {
        cloudTasks.removeValue(forKey: key)?.cancel()
        let prev = textDrafts[key]
        let hadContent = prev?.hasContent ?? false
        if prev?.quote != nil { quoteRevision &+= 1 }
        if prev != nil {
            if syncCloud && Self.isCloudKey(key) {
                let ts = nowMs()
                textDrafts[key] = StoredDraft(text: "", updatedAt: ts, dirtyCloud: true)
                schedulePersist()
                scheduleCloudPush(key: key, immediate: true)
            } else {
                textDrafts.removeValue(forKey: key)
                schedulePersist()
            }
            previewCache.removeValue(forKey: key)
        }
        if let removed = stagedAttachments.removeValue(forKey: key) {
            release(removed)
            revision &+= 1
            listPreviewRevision &+= 1
        } else if hadContent {
            revision &+= 1
            listPreviewRevision &+= 1
        }
    }

    public func clearAll() {
        let hadAny = !textDrafts.isEmpty || !stagedAttachments.isEmpty
        for task in cloudTasks.values { task.cancel() }
        cloudTasks.removeAll()
        for task in uploadTasks.values { task.cancel() }
        uploadTasks.removeAll()
        textDrafts.removeAll()
        previewCache.removeAll()
        for removed in stagedAttachments.values { release(removed) }
        stagedAttachments.removeAll()
        for aside in draftsAside.values { release(aside.attachments) }
        draftsAside.removeAll()
        dirty = true
        flush()
        if hadAny {
            quoteRevision &+= 1
            revision &+= 1
            listPreviewRevision &+= 1
        }
    }

    public func hasDraft(for key: String) -> Bool {
        _ = revision
        if let entry = textDrafts[key] {
            if isExpired(entry.updatedAt) {
                textDrafts.removeValue(forKey: key)
                schedulePersist()
            } else if entry.hasContent {
                return true
            }
        }
        return !(stagedAttachments[key]?.isEmpty ?? true)
    }

    public func draftPreview(for key: String) -> String? {
        _ = listPreviewRevision
        if let entry = textDrafts[key] {
            if isExpired(entry.updatedAt) {
                textDrafts.removeValue(forKey: key)
                previewCache.removeValue(forKey: key)
                schedulePersist()
            } else {
                let collapsed =
                    previewCache[key] ?? entry.text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                previewCache[key] = collapsed
                if !collapsed.isEmpty { return collapsed }
            }
        }
        if let first = stagedAttachments[key]?.first {
            return "[\(first.name)]"
        }
        return textDrafts[key]?.quote?.line
    }

    /// Reconciles server cloud drafts on `welcome`: newer timestamps win, offline local edits & tombstones push up,
    /// and previously-synced local drafts missing on the server are cleared.
    public func applyRemoteSnapshot(_ remoteDrafts: [String: DraftRecord]) {
        var changed = pruneExpired()
        var remoteKeys = Set<String>()
        for (key, remote) in remoteDrafts {
            let refs = remote.files ?? []
            guard Self.isCloudKey(key),
                !remote.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !refs.isEmpty
                    || remote.quote != nil,
                !isExpired(remote.updatedAt)
            else { continue }
            remoteKeys.insert(key)
            let local = textDrafts[key]
            if local == nil || remote.updatedAt > (local?.updatedAt ?? 0) {
                cloudTasks.removeValue(forKey: key)?.cancel()
                let clamped =
                    remote.text.count > Self.maxDraftChars
                    ? String(remote.text.prefix(Self.maxDraftChars)) : remote.text
                if local?.text != clamped || local?.updatedAt != remote.updatedAt || local?.dirtyCloud == true
                    || (local?.files ?? []) != refs || local?.quote != remote.quote
                {
                    textDrafts[key] = StoredDraft(
                        text: clamped, updatedAt: remote.updatedAt, dirtyCloud: nil,
                        files: refs.isEmpty ? nil : refs, quote: remote.quote)
                    adoptRemoteFiles(key, refs)
                    changed = true
                }
            } else if let local, local.updatedAt > remote.updatedAt || local.dirtyCloud == true {
                scheduleCloudPush(key: key, immediate: true)
            }
        }
        for (key, local) in Array(textDrafts) where Self.isCloudKey(key) && !remoteKeys.contains(key) {
            if local.dirtyCloud == true {
                if !local.hasContent {
                    textDrafts.removeValue(forKey: key)
                    changed = true
                } else {
                    scheduleCloudPush(key: key, immediate: true)
                }
            } else {
                textDrafts.removeValue(forKey: key)
                if local.files != nil { adoptRemoteFiles(key, []) }
                changed = true
            }
        }
        if changed {
            previewCache.removeAll()
            enforceLimit()
            schedulePersist()
            quoteRevision &+= 1
            revision &+= 1
            listPreviewRevision &+= 1
            remoteSnapshotRevision &+= 1
        }
    }

    public func applyRemoteDraft(
        conversation: String, text: String, updatedAt: Double, files: [FileObject] = [], quote: MessageQuote? = nil
    ) {
        guard Self.isCloudKey(conversation) else { return }
        if let local = textDrafts[conversation], local.updatedAt > updatedAt { return }
        cloudTasks.removeValue(forKey: conversation)?.cancel()
        if textDrafts[conversation]?.quote != quote { quoteRevision &+= 1 }
        let clamped = text.count > Self.maxDraftChars ? String(text.prefix(Self.maxDraftChars)) : text
        if clamped.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && files.isEmpty && quote == nil {
            let hadRefs = (stagedAttachments[conversation] ?? []).contains { $0.uploadedFile != nil }
            if hadRefs { adoptRemoteFiles(conversation, []) }
            let had = textDrafts.removeValue(forKey: conversation) != nil || hadRefs
            previewCache.removeValue(forKey: conversation)
            if had {
                schedulePersist()
                revision &+= 1
                listPreviewRevision &+= 1
            }
            remoteRevisions[conversation, default: 0] &+= 1
            return
        }
        if let local = textDrafts[conversation], local.text == clamped, local.updatedAt == updatedAt,
            local.dirtyCloud != true, (local.files ?? []) == files, local.quote == quote
        {
            return
        }
        textDrafts[conversation] = StoredDraft(
            text: clamped, updatedAt: updatedAt, dirtyCloud: nil, files: files.isEmpty ? nil : files, quote: quote)
        adoptRemoteFiles(conversation, files)
        previewCache.removeValue(forKey: conversation)
        enforceLimit()
        schedulePersist()
        revision &+= 1
        listPreviewRevision &+= 1
        remoteRevisions[conversation, default: 0] &+= 1
    }

    /// Immediately pushes any pending dirty cloud drafts and waits for them to finish.
    /// Cancelling the caller cancels the in-flight pushes started by this flush.
    public func flushCloud() async {
        guard cloudPusher != nil else { return }
        var tasks: [Task<Void, Never>] = []
        for (key, entry) in Array(textDrafts) where Self.isCloudKey(key) && entry.dirtyCloud == true {
            if let task = scheduleCloudPush(key: key, immediate: true) {
                tasks.append(task)
            }
        }
        guard !tasks.isEmpty else { return }
        let pendingTasks = tasks
        await withTaskCancellationHandler {
            for task in pendingTasks {
                await task.value
            }
        } onCancel: {
            for task in pendingTasks {
                task.cancel()
            }
        }
    }

    public func flush() {
        saveTask?.cancel()
        saveTask = nil
        guard dirty else { return }
        dirty = false
        listPreviewRevision &+= 1
        persistNow()
    }

    private func persistNow() {
        if let storageURL {
            if textDrafts.isEmpty {
                try? FileManager.default.removeItem(at: storageURL)
            } else if let data = try? JSONEncoder().encode(textDrafts) {
                do {
                    try FileManager.default.createDirectory(
                        at: storageURL.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try data.write(
                        to: storageURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                } catch {
                    Self.logger.error("Failed to persist drafts file: \(error.localizedDescription, privacy: .public)")
                }
            }
            return
        }
        if textDrafts.isEmpty {
            defaults.removeObject(forKey: Self.storageKey)
        } else if let data = try? JSONEncoder().encode(textDrafts) {
            defaults.set(data, forKey: Self.storageKey)
        }
    }

    private func hydrate() {
        let data: Data? =
            if let storageURL { try? Data(contentsOf: storageURL) } else { defaults.data(forKey: Self.storageKey) }
        guard let data,
            let rawMap = try? JSONDecoder().decode([String: JSONValue].self, from: data)
        else { return }
        let encoder = JSONEncoder()
        let decoder = JSONDecoder()
        var pruned = false
        for (key, rawValue) in rawMap {
            guard !key.isEmpty else { continue }
            guard let entryData = try? encoder.encode(rawValue),
                let value = try? decoder.decode(StoredDraft.self, from: entryData)
            else {
                pruned = true
                continue
            }
            let isTombstone = !value.hasContent && value.dirtyCloud == true && Self.isCloudKey(key)
            guard value.hasContent || isTombstone else { continue }
            let tsMs = value.updatedAt
            if isExpired(tsMs) {
                pruned = true
                continue
            }
            let clamped =
                isTombstone
                ? ""
                : (value.text.count > Self.maxDraftChars ? String(value.text.prefix(Self.maxDraftChars)) : value.text)
            textDrafts[key] = StoredDraft(
                text: clamped, updatedAt: tsMs, dirtyCloud: value.dirtyCloud, files: value.files, quote: value.quote)
            if let refs = value.files, !refs.isEmpty { stagedAttachments[key] = refs.map(Self.staged) }
        }
        enforceLimit()
        if pruned {
            schedulePersist()
        }
    }

    private func pruneExpired() -> Bool {
        var removed = false
        for (key, entry) in Array(textDrafts) where isExpired(entry.updatedAt) {
            textDrafts.removeValue(forKey: key)
            removed = true
        }
        if removed { schedulePersist() }
        return removed
    }

    private func enforceLimit() {
        guard textDrafts.count > Self.maxDrafts else { return }
        let overflow = textDrafts.count - Self.maxDrafts
        let oldestKeys =
            textDrafts
            .sorted { $0.value.updatedAt < $1.value.updatedAt }
            .prefix(overflow)
            .map(\.key)
        for key in oldestKeys {
            textDrafts.removeValue(forKey: key)
        }
    }

    private func schedulePersist() {
        dirty = true
        saveTask?.cancel()
        saveTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            self?.flush()
        }
    }

    @discardableResult
    private func scheduleCloudPush(key: String, immediate: Bool) -> Task<Void, Never>? {
        guard Self.isCloudKey(key), let pusher = cloudPusher, let draft = textDrafts[key]?.record else { return nil }
        cloudTasks[key]?.cancel()
        let delayNs = immediate ? 0 : cloudDebounceNs
        let task = Task { [weak self] in
            if delayNs > 0 {
                try? await Task.sleep(nanoseconds: delayNs)
                guard !Task.isCancelled else { return }
            }
            let ok = await pusher(key, draft)
            guard !Task.isCancelled, let self else { return }
            self.cloudTasks.removeValue(forKey: key)
            if ok, var current = self.textDrafts[key], current.updatedAt == draft.updatedAt, current.dirtyCloud == true
            {
                if !current.hasContent {
                    self.textDrafts.removeValue(forKey: key)
                } else {
                    current.dirtyCloud = nil
                    self.textDrafts[key] = current
                }
                self.schedulePersist()
            }
        }
        cloudTasks[key] = task
        return task
    }
}

/// Syncs a chat composer's local bindings with `ComposerDraftStore` (including live cross-device cloud updates
/// and background attachment upload completion without yanking the cursor while the user is actively typing).
private struct ComposerDraftSyncModifier: ViewModifier {
    let store: ComposerDraftStore
    let conversationId: String
    @Binding var text: String
    @Binding var stagedAttachments: [StagedAttachment]
    let isInputFocused: Bool
    let paused: Bool
    @State private var lastLocalEditAt: Date = .distantPast

    func body(content: Content) -> some View {
        content
            .onChange(of: text) { _, newValue in
                guard !paused else { return }
                if newValue != store.text(for: conversationId) { lastLocalEditAt = Date() }
                store.setText(newValue, for: conversationId)
            }
            .onChange(of: stagedAttachments) { _, newValue in
                guard !paused else { return }
                if store.attachments(for: conversationId) != newValue {
                    store.setAttachments(newValue, for: conversationId)
                }
            }
            .onChange(of: store.revision) { _, _ in
                guard !paused else { return }
                let latestAttachments = store.attachments(for: conversationId)
                if stagedAttachments != latestAttachments {
                    stagedAttachments = latestAttachments
                }
            }
            .onChange(of: store.remoteRevision(for: conversationId)) { _, _ in
                guard !paused else { return }
                if isInputFocused && Date().timeIntervalSince(lastLocalEditAt) < 1.5 { return }
                let remote = store.text(for: conversationId)
                if text != remote { text = remote }
            }
    }
}

public extension View {
    func syncComposerDraft(
        store: ComposerDraftStore,
        conversationId: String,
        text: Binding<String>,
        stagedAttachments: Binding<[StagedAttachment]>,
        isInputFocused: Bool,
        paused: Bool = false
    ) -> some View {
        modifier(
            ComposerDraftSyncModifier(
                store: store,
                conversationId: conversationId,
                text: text,
                stagedAttachments: stagedAttachments,
                isInputFocused: isInputFocused,
                paused: paused
            )
        )
    }
}
