import Foundation
import Observation

/// Per-conversation observable view model with O(1) incremental entry projection and adaptive draft coalescing.
@MainActor
@Observable
public final class ConversationViewModel {
    public let id: String
    public private(set) var loaded = false
    public private(set) var epoch: Int?
    public private(set) var mediaRev: Int?
    /// True while showing disk-cached history before a live snapshot arrives on the current connection.
    public private(set) var isFromCache = false
    public private(set) var displayItems: [DisplayItem] = []
    /// Messages sent from this device that the host has not shown back yet: drawn at the tail at once, so a send never
    /// waits on the round trip (or on a cold agent) to appear (`unshownSending`). Each is forgotten when its send fails,
    /// or a little after the host accepted it.
    public internal(set) var sending: [SendingMessage] = []
    public private(set) var draftSegments: [TurnSegment] = []
    public private(set) var state: ConversationState = .idle
    public private(set) var total = 0
    public private(set) var interrupted: [String] = []
    public private(set) var compactionError: String?
    public private(set) var loadingHistory = false
    public private(set) var pendingDecisions: PendingDecisionBatch?
    public private(set) var queuedMessages: [QueuedMessage] = []
    /// Messages the host took that the agent does not have yet (`HandoffMessage`), from any device.
    public internal(set) var handoff: [HandoffMessage] = []
    public private(set) var pendingNotes: [PendingNoteSummary] = []
    /// The quick replies the latest turn offers while a tap still answers it (`Dock.next`).
    public private(set) var dockNext: DockNext?
    public private(set) var pendingSecretRequest: PendingSecretRequest?
    public private(set) var routineSecretNotices: [RoutineSecretNotice] = []
    public private(set) var mcpSignInNotices: [McpSignInNotice] = []
    public private(set) var earliestSeq: Int?
    public private(set) var latestSeq: Int?
    /// True while viewing a historical anchor window (`history_around`) that does not reach the latest live tail.
    public private(set) var anchorHasNewer = false
    /// Metadata returned by `history_around` when viewing an archived session read-only.
    public private(set) var archivedInfo: ConversationInfo?

    /// Incremented ONLY on newly appended entries or streaming growth (never on `prependHistory`),
    /// so `ChatView` can auto-scroll smoothly without jumping when loading older messages.
    public private(set) var scrollTrigger: UInt64 = 0

    /// Incremented on every snapshot, so `ChatView` can resume paging older history after a resubscribe.
    public private(set) var snapshotTick: UInt64 = 0

    public var hasMoreHistory: Bool {
        loaded && rawState.entries.count < total && (earliestSeq ?? 0) > 1
    }

    /// When the live turn began (ms since 1970), for its elapsed count: the run's opening until the message that began
    /// the turn is stored (`LiveTurnStart`). Not the newest stored message's time: that one may be from hours before.
    /// Nothing counts while the turn waits on a card (its person is the one to act), and the time it waited on one is
    /// not the turn's: the count starts that much later.
    public func liveTurnStartedAt(runStartedAt: Double?) -> Double? {
        if pendingDecisions?.inTurn == true { return nil }
        guard let start = LiveTurnStart.startedAt(runStartedAt: runStartedAt, entries: rawState.entries) else {
            return nil
        }
        let waited = trailingAssistantEntries.reduce(0) { sum, entry in
            entry.parts.reduce(sum) { sum, part in
                guard case .toolCall(let callId, "ask_user", _, _, _) = part, let result = toolResults[callId],
                    !result.answers.isEmpty
                else { return sum }
                return sum + (result.durationMs ?? 0)
            }
        }
        return start + Double(waited)
    }

    @ObservationIgnored var rawState: ConversationViewState = .empty
    @ObservationIgnored private var toolResults: [String: ToolResultSummary] = [:]
    @ObservationIgnored private var trailingAssistantEntries: [ProjectedAssistantEntry] = []
    @ObservationIgnored private var trailingAssistantItemIndex: Int?
    @ObservationIgnored private var trailingTriggerMs: Double?
    @ObservationIgnored private var pendingDraftFlush: Task<Void, Never>?
    @ObservationIgnored private var pendingDraftClearTask: Task<Void, Never>?
    @ObservationIgnored private var mutationGeneration: UInt64 = 0
    /// Counts snapshots and anchor windows only: the mutations that replace a snapshot still being parsed.
    @ObservationIgnored private var snapshotGeneration: UInt64 = 0

    public init(id: String) {
        self.id = id
    }

    public var tailCursor: SubscribeSince? {
        guard loaded, !anchorHasNewer, let last = rawState.entries.last, last.seq > 0, !last.entryId.isEmpty else {
            return nil
        }
        return SubscribeSince(seq: last.seq, entryId: last.entryId, mediaRev: mediaRev)
    }

    public func reloadForLanguageChange() {
        guard loaded else { return }
        rebuildAllDisplayItems()
    }

    public func applySnapshot(_ payload: SnapshotPayload) {
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil
        isFromCache = false
        if anchorHasNewer {
            // Preserve the jumped-to historical window until the reader taps "回到最新".
            rawState.epoch = payload.epoch
            rawState.mediaRev = payload.mediaRev
            rawState.total = payload.total
            rawState.state = payload.state
            rawState.draft = payload.draft
            rawState.interrupted = payload.interrupted
            epoch = payload.epoch
            mediaRev = payload.mediaRev
            total = payload.total
            state = payload.state
            interrupted = payload.interrupted
            applyDock(payload.draft.dock)
            snapshotTick &+= 1
            return
        }
        rawState = ConversationReducer.applySnapshot(payload, preserving: rawState)
        rebuildAllDisplayItems()
        scrollTrigger &+= 1
        snapshotTick &+= 1
    }

    /// Applies a server snapshot off `@MainActor` (or incrementally when `payload.delta == true`) so chat opens and
    /// reconnects never block 120 Hz NavigationStack transitions. Returns `false` if a delta `baseSeq` mismatches local tail.
    public func applySnapshotOffMain(_ payload: SnapshotPayload) async -> Bool {
        if anchorHasNewer {
            applySnapshot(payload)
            return true
        }
        if payload.delta == true {
            guard rawState.entries.last?.seq == payload.baseSeq else { return false }
            mutationGeneration &+= 1
            snapshotGeneration &+= 1
            pendingDraftFlush?.cancel()
            pendingDraftFlush = nil
            pendingDraftClearTask?.cancel()
            pendingDraftClearTask = nil
            isFromCache = false
            rawState.epoch = payload.epoch
            rawState.mediaRev = payload.mediaRev
            rawState.total = payload.total
            rawState.state = payload.state
            rawState.draft = payload.draft
            rawState.interrupted = payload.interrupted
            rawState.loadingHistory = false
            loaded = true
            epoch = payload.epoch
            mediaRev = payload.mediaRev
            total = payload.total
            state = payload.state
            interrupted = payload.interrupted
            applyDock(payload.draft.dock)
            loadingHistory = false
            for entry in payload.entries {
                applyEntry(entry)
            }
            // The draft is the run's as it is now, after these entries: a stored reply among them must not empty it.
            rawState.draft = payload.draft
            rawState.total = payload.total
            total = payload.total
            draftSegments = MessageParser.buildDraftSegments(from: payload.draft)
            applyDock(payload.draft.dock)
            snapshotTick &+= 1
            return true
        }
        // Fast no-op when an identical live tail already sits in memory (e.g., quick tab switch / brief reconnect).
        if loaded, !isFromCache, epoch == payload.epoch, mediaRev == payload.mediaRev,
            latestSeq == payload.entries.last?.seq,
            rawState.entries.count == payload.entries.count, rawState.entries.first?.seq == payload.entries.first?.seq,
            state == payload.state, rawState.draft == payload.draft, interrupted == payload.interrupted
        {
            rawState.total = payload.total
            total = payload.total
            snapshotTick &+= 1
            return true
        }
        let nextState = ConversationReducer.applySnapshot(payload, preserving: rawState)
        let entries = nextState.entries
        let draft = nextState.draft
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        let gen = mutationGeneration
        let snapshotGen = snapshotGeneration
        let parsed = await Task.detached(priority: .userInitiated) {
            () -> (
                items: [DisplayItem], toolResults: [String: ToolResultSummary], draftSegs: [TurnSegment]
            ) in
            var results: [String: ToolResultSummary] = [:]
            for projected in entries {
                if let extracted = MessageParser.extractToolResult(from: projected) {
                    results[extracted.callId] = extracted.summary
                }
            }
            let items = MessageParser.buildDisplayItems(from: entries, precomputedToolResults: results)
            let draftSegs = MessageParser.buildDraftSegments(from: draft)
            return (items, results, draftSegs)
        }.value
        guard mutationGeneration == gen else {
            // A history page or cached tail landed meanwhile; this snapshot was built on the older state and is
            // still the newest one, so report it as not applied and let the caller ask for it again.
            return snapshotGeneration != snapshotGen
        }
        // Invalidate any `prependHistoryOffMain` that started while this snapshot was parsing so it merges onto
        // the newly committed entries instead of overwriting them with a stale pre-snapshot slice.
        mutationGeneration &+= 1
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil
        isFromCache = false
        rawState = nextState
        loaded = nextState.loaded
        epoch = nextState.epoch
        mediaRev = nextState.mediaRev
        total = nextState.total
        state = nextState.state
        interrupted = nextState.interrupted
        applyDock(nextState.draft.dock)
        loadingHistory = nextState.loadingHistory
        earliestSeq = nextState.entries.first?.seq
        latestSeq = nextState.entries.last?.seq
        toolResults = parsed.toolResults
        displayItems = parsed.items
        draftSegments = parsed.draftSegs
        rebuildTrailingAssistantIndex()
        scrollTrigger &+= 1
        snapshotTick &+= 1
        return true
    }

    /// Monotonic counter bumped on anchor enter/exit so off-main anchor parsing is never aborted by live snapshots.
    @ObservationIgnored private var anchorGeneration: UInt64 = 0

    /// Loads an anchor window returned by `history_around` (for deep search jump or read-only archived session viewing).
    public func applyAnchorWindow(_ payload: HistoryAroundResponse) {
        anchorGeneration &+= 1
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil
        isFromCache = false
        anchorHasNewer = payload.hasNewer
        let isArchivedAnchor = payload.archived == true || payload.info?.setup == "archived"
        if isArchivedAnchor, let info = payload.info { archivedInfo = info }
        let anchorDraft: LiveDraft =
            isArchivedAnchor ? .empty : (payload.hasNewer ? rawState.draft.withoutRun : rawState.draft)
        rawState = ConversationViewState(
            loaded: true, epoch: payload.epoch, entries: payload.entries, total: payload.total,
            state: isArchivedAnchor ? .idle : rawState.state, draft: anchorDraft,
            interrupted: isArchivedAnchor ? [] : rawState.interrupted, loadingHistory: false)
        if isArchivedAnchor { clearLiveDockForArchived() }
        if (payload.hasNewer || isArchivedAnchor) && !draftSegments.isEmpty { draftSegments = [] }
        rebuildAllDisplayItems()
        snapshotTick &+= 1
    }

    /// Off-main variant of `applyAnchorWindow` so jumping into a heavy session never hitches the UI thread.
    public func applyAnchorWindowOffMain(_ payload: HistoryAroundResponse) async {
        anchorGeneration &+= 1
        let anchorGen = anchorGeneration
        let entries = payload.entries
        let parsed = await Task.detached(priority: .userInitiated) {
            () -> (items: [DisplayItem], toolResults: [String: ToolResultSummary]) in
            var results: [String: ToolResultSummary] = [:]
            for projected in entries {
                if let extracted = MessageParser.extractToolResult(from: projected) {
                    results[extracted.callId] = extracted.summary
                }
            }
            let items = MessageParser.buildDisplayItems(from: entries, precomputedToolResults: results)
            return (items, results)
        }.value
        guard anchorGeneration == anchorGen else { return }
        mutationGeneration &+= 1
        snapshotGeneration &+= 1
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil
        isFromCache = false
        anchorHasNewer = payload.hasNewer
        let isArchivedAnchor = payload.archived == true || payload.info?.setup == "archived"
        if isArchivedAnchor, let info = payload.info { archivedInfo = info }
        let anchorDraft: LiveDraft =
            isArchivedAnchor ? .empty : (payload.hasNewer ? rawState.draft.withoutRun : rawState.draft)
        rawState = ConversationViewState(
            loaded: true, epoch: payload.epoch, entries: payload.entries, total: payload.total,
            state: isArchivedAnchor ? .idle : rawState.state, draft: anchorDraft,
            interrupted: isArchivedAnchor ? [] : rawState.interrupted, loadingHistory: false)
        toolResults = parsed.toolResults
        displayItems = parsed.items
        loaded = true
        epoch = payload.epoch
        total = payload.total
        earliestSeq = payload.entries.first?.seq
        latestSeq = payload.entries.last?.seq
        loadingHistory = false
        if isArchivedAnchor { clearLiveDockForArchived() }
        if (payload.hasNewer || isArchivedAnchor) && !draftSegments.isEmpty { draftSegments = [] }
        rebuildTrailingAssistantIndex()
        applyDock(rawState.draft.dock)
        snapshotTick &+= 1
    }

    public func markLoadedEmpty() {
        loaded = true
        rawState.loaded = true
    }

    public func clearAnchorMode() {
        anchorGeneration &+= 1
        anchorHasNewer = false
    }

    public func dismissCompactionError() {
        compactionError = nil
    }

    /// Maps any stored entry `seq` to the `DisplayItem.id` containing (or nearest to) it for search jump scrolling.
    public func displayItemId(containingSeq targetSeq: Int) -> String? {
        guard !displayItems.isEmpty, !rawState.entries.isEmpty else { return nil }
        var seqByEntryId: [String: Int] = [:]
        seqByEntryId.reserveCapacity(rawState.entries.count)
        for projected in rawState.entries {
            let eid = projected.entryId.isEmpty ? "seq-\(projected.seq)" : projected.entryId
            seqByEntryId[eid] = projected.seq
            seqByEntryId["turn-\(projected.seq)"] = projected.seq
        }
        var itemMinSeqs: [(id: String, minSeq: Int)] = []
        itemMinSeqs.reserveCapacity(displayItems.count)
        for item in displayItems {
            let baseId = item.id
            if let seq = seqByEntryId[baseId] {
                itemMinSeqs.append((item.id, seq))
            }
        }
        guard !itemMinSeqs.isEmpty else { return displayItems.last?.id }
        var bestId = itemMinSeqs[0].id
        var bestDist = abs(targetSeq - itemMinSeqs[0].minSeq)
        for i in itemMinSeqs.indices {
            let cur = itemMinSeqs[i]
            let nextStart = i + 1 < itemMinSeqs.count ? itemMinSeqs[i + 1].minSeq : Int.max
            if targetSeq >= cur.minSeq && targetSeq < nextStart {
                return cur.id
            }
            let dist = abs(targetSeq - cur.minSeq)
            if dist < bestDist {
                bestDist = dist
                bestId = cur.id
            }
        }
        return bestId
    }

    /// Hydrates an unloaded conversation immediately from local SQLite cache off the main thread.
    /// Ignored if a live snapshot already arrived first.
    /// Shows the streamed draft now rather than at the next cadence tick (the scroll lab steps a reply token by token).
    func flushPendingDraft() {
        pendingDraftFlush?.cancel()
        pendingDraftFlush = nil
        let nextDraft = MessageParser.buildDraftSegments(from: rawState.draft)
        if nextDraft != draftSegments {
            draftSegments = nextDraft
            scrollTrigger &+= 1
        }
    }

    public func applyCachedSnapshot(_ slice: CachedHistorySlice) async {
        guard !loaded, !slice.entries.isEmpty else { return }
        let gen = mutationGeneration
        let entries = slice.entries
        let parsed = await Task.detached(priority: .userInitiated) {
            () -> (items: [DisplayItem], toolResults: [String: ToolResultSummary]) in
            var results: [String: ToolResultSummary] = [:]
            for projected in entries {
                if let extracted = MessageParser.extractToolResult(from: projected) {
                    results[extracted.callId] = extracted.summary
                }
            }
            let items = MessageParser.buildDisplayItems(from: entries, precomputedToolResults: results)
            return (items, results)
        }.value

        guard !loaded, mutationGeneration == gen else { return }
        mutationGeneration &+= 1
        rawState = ConversationViewState(
            loaded: true,
            epoch: slice.epoch,
            mediaRev: slice.mediaRev,
            entries: entries,
            total: max(slice.total, entries.last?.seq ?? entries.count),
            state: .idle,
            draft: .empty,
            interrupted: [],
            loadingHistory: false
        )
        loaded = true
        epoch = rawState.epoch
        mediaRev = rawState.mediaRev
        isFromCache = true
        total = rawState.total
        state = .idle
        interrupted = []
        loadingHistory = false
        earliestSeq = rawState.entries.first?.seq
        latestSeq = rawState.entries.last?.seq
        toolResults = parsed.toolResults
        displayItems = parsed.items
        draftSegments = []
        applyDock(nil)
        rebuildTrailingAssistantIndex()
        scrollTrigger &+= 1
    }

    /// Incrementally updates `displayItems` in O(1) amortized time instead of re-parsing the full history.
    public func applyEntry(_ entry: ProjectedEntry) {
        if anchorHasNewer {
            rawState.total += 1
            total = rawState.total
            if entry.isAssistant {
                rawState.draft.dropWritten()
            }
            return
        }
        mutationGeneration &+= 1
        rawState = ConversationReducer.applyEntry(entry, to: rawState)
        total = rawState.total
        earliestSeq = rawState.entries.first?.seq
        latestSeq = rawState.entries.last?.seq

        switch entry {
        case .hidden:
            break
        case .toolResult:
            if let extracted = MessageParser.extractToolResult(from: entry) {
                toolResults[extracted.callId] = extracted.summary
                refreshTrailingAssistantTurn()
            }
        case .assistant(let assistantEntry):
            pendingDraftFlush?.cancel()
            pendingDraftFlush = nil
            pendingDraftClearTask?.cancel()
            pendingDraftClearTask = nil
            trailingAssistantEntries.append(assistantEntry)
            refreshTrailingAssistantTurn()
            let nextDraft = MessageParser.buildDraftSegments(from: rawState.draft)
            if nextDraft != draftSegments {
                draftSegments = nextDraft
            }
        case .compaction:
            trailingAssistantEntries.removeAll(keepingCapacity: true)
            trailingAssistantItemIndex = nil
            if let item = MessageParser.buildSingleNonAssistantItem(from: entry) {
                displayItems.append(item)
            }
        case .notice, .trigger, .user:
            if let item = MessageParser.buildSingleNonAssistantItem(from: entry) {
                trailingAssistantEntries.removeAll(keepingCapacity: true)
                trailingAssistantItemIndex = nil
                displayItems.append(item)
                trailingTriggerMs = entry.timestamp
            }
        }

        scrollTrigger &+= 1
    }

    /// Replaces an already-loaded entry in place (after background media ingestion emits `entry_updated`)
    /// without appending, incrementing `total`, clearing `draftSegments`, or forcing a scroll-to-bottom.
    public func applyEntryUpdate(_ entry: ProjectedEntry, mediaRev nextMediaRev: Int) {
        rawState.mediaRev = nextMediaRev
        mediaRev = nextMediaRev
        guard !anchorHasNewer else { return }
        guard rawState.entries.contains(where: { $0.seq == entry.seq }) else { return }
        mutationGeneration &+= 1
        rawState = ConversationReducer.applyEntryUpdate(entry, mediaRev: nextMediaRev, to: rawState)
        if let extracted = MessageParser.extractToolResult(from: entry) {
            toolResults[extracted.callId] = extracted.summary
        }
        displayItems = MessageParser.buildDisplayItems(from: rawState.entries, precomputedToolResults: toolResults)
        rebuildTrailingAssistantIndex()
    }

    public func applyState(_ newState: ConversationState) {
        pendingDraftClearTask?.cancel()
        pendingDraftClearTask = nil

        if !newState.streaming && rawState.draft.hasWritten {
            // Keep what was streamed briefly if `state(streaming: false)` arrives before the final stored assistant
            // entry so `ChatHistoryController` never deletes `live-draft` and snaps back to the preceding user bubble.
            pendingDraftFlush?.cancel()
            pendingDraftFlush = nil
            rawState.state = newState
            rawState.draft.dropTools()
            if state != rawState.state {
                state = rawState.state
            }
            let nextDraft = MessageParser.buildDraftSegments(from: rawState.draft)
            if nextDraft != draftSegments {
                draftSegments = nextDraft
            }
            pendingDraftClearTask = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(1200))
                guard let self, !Task.isCancelled else { return }
                self.pendingDraftClearTask = nil
                guard !self.rawState.state.streaming, self.rawState.draft.hasWritten else { return }
                self.rawState.draft = self.rawState.draft.withoutRun
                if !self.draftSegments.isEmpty {
                    self.draftSegments = []
                }
            }
        } else {
            rawState = ConversationReducer.applyState(newState, to: rawState)
            if state != rawState.state {
                state = rawState.state
            }
            if !newState.streaming {
                pendingDraftFlush?.cancel()
                pendingDraftFlush = nil
                if !draftSegments.isEmpty {
                    draftSegments = []
                }
            }
        }
    }

    public func applyLiveEvent(_ event: JSONValue) {
        let eventType = event["type"]?.stringValue
        if anchorHasNewer {
            if eventType == "gooko_dock" {
                let changes = ConversationReducer.applyLiveEventInPlace(event, to: &rawState)
                if changes.dockChanged {
                    applyDock(rawState.draft.dock)
                }
            }
            return
        }
        if eventType == "message_start" {
            pendingDraftClearTask?.cancel()
            pendingDraftClearTask = nil
        } else if eventType == "compaction_start" {
            compactionError = nil
        } else if eventType == "compaction_end" {
            let aborted = event["aborted"]?.boolValue == true
            if !aborted, let msg = event["errorMessage"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
                !msg.isEmpty
            {
                compactionError = msg
            }
        }
        let changes = ConversationReducer.applyLiveEventInPlace(event, to: &rawState)
        if changes.stateChanged {
            state = rawState.state
            if rawState.state.isCompacting {
                scrollTrigger &+= 1
            }
        }
        if changes.interruptedChanged {
            interrupted = rawState.interrupted
        }
        if changes.dockChanged {
            applyDock(rawState.draft.dock)
        }
        guard changes.draftChanged else { return }
        if pendingDraftFlush == nil {
            let totalChars = rawState.draft.parts.reduce(0) { $0 + $1.text.count }
            let cadenceMs: Int = totalChars > 4_096 ? 80 : 55
            pendingDraftFlush = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(cadenceMs))
                guard let self, !Task.isCancelled else { return }
                self.flushPendingDraft()
            }
        }
    }

    public func prependHistory(_ entries: [ProjectedEntry]) {
        mutationGeneration &+= 1
        rawState = ConversationReducer.prependHistory(entries, to: rawState)
        rebuildAllDisplayItems()
    }

    /// Parses only the newly prepended history page (plus at most one boundary turn) off the main thread
    /// so upward pagination stays O(pageSize) instead of O(totalLoadedEntries) across deep history.
    public func prependHistoryOffMain(_ entries: [ProjectedEntry]) async {
        let nextState = ConversationReducer.prependHistory(entries, to: rawState)
        let freshCount = nextState.entries.count - rawState.entries.count
        guard freshCount > 0 else {
            rawState.loadingHistory = false
            loadingHistory = false
            return
        }
        let gen = mutationGeneration
        let existingEntries = rawState.entries
        let existingItems = displayItems
        let existingToolResults = toolResults
        let freshSlice = Array(nextState.entries.prefix(freshCount))

        // Find the first turn-starting entry in `existingEntries` so an assistant turn split across the page boundary
        // is rebuilt cleanly while every subsequent settled DisplayItem is reused untouched.
        var boundaryEntryCount = 0
        var droppedExistingItems = 0
        if case .assistant = existingItems.first {
            while boundaryEntryCount < existingEntries.count {
                switch existingEntries[boundaryEntryCount] {
                case .compaction, .notice, .trigger, .user:
                    break
                case .hidden, .assistant, .toolResult:
                    boundaryEntryCount += 1
                    continue
                }
                break
            }
            if boundaryEntryCount > 0 {
                droppedExistingItems = 1
            }
        }
        let sliceToParse =
            boundaryEntryCount > 0
            ? freshSlice + Array(existingEntries.prefix(boundaryEntryCount))
            : freshSlice
        let tailItems = droppedExistingItems > 0 ? Array(existingItems.dropFirst(droppedExistingItems)) : existingItems

        let parsed = await Task.detached(priority: .userInitiated) {
            () -> (items: [DisplayItem], toolResults: [String: ToolResultSummary]) in
            var results = existingToolResults
            for projected in freshSlice {
                if let extracted = MessageParser.extractToolResult(from: projected) {
                    results[extracted.callId] = extracted.summary
                }
            }
            let headItems = MessageParser.buildDisplayItems(from: sliceToParse, precomputedToolResults: results)
            return (headItems + tailItems, results)
        }.value

        if mutationGeneration == gen {
            mutationGeneration &+= 1
            // Only replace entries + loadingHistory so concurrent live `state`/`draft`/`interrupted` updates
            // that arrived during off-main parsing are never overwritten by a stale snapshot.
            rawState.entries = nextState.entries
            rawState.loadingHistory = false
            loaded = rawState.loaded
            total = rawState.total
            loadingHistory = false
            earliestSeq = rawState.entries.first?.seq
            toolResults = parsed.toolResults
            displayItems = parsed.items
            rebuildTrailingAssistantIndex()
        } else if ConversationReducer.historyJoins(entries, earliestSeq: earliestSeq) {
            prependHistory(entries)
        } else {
            setLoadingHistory(false)
        }
    }

    public func setLoadingHistory(_ loading: Bool) {
        rawState.loadingHistory = loading
        loadingHistory = loading
    }

    public func clearInterrupted() {
        rawState.interrupted = []
        interrupted = []
    }

    private func refreshTrailingAssistantTurn() {
        guard !trailingAssistantEntries.isEmpty else { return }
        guard
            let built = MessageParser.buildAssistantTurn(
                from: trailingAssistantEntries, toolResults: toolResults, triggerMs: trailingTriggerMs)
        else {
            return
        }
        if let idx = trailingAssistantItemIndex, idx < displayItems.count {
            if displayItems[idx] != built {
                displayItems[idx] = built
            }
        } else {
            trailingAssistantItemIndex = displayItems.count
            displayItems.append(built)
        }
    }

    private func rebuildAllDisplayItems() {
        loaded = rawState.loaded
        epoch = rawState.epoch
        mediaRev = rawState.mediaRev
        total = rawState.total
        state = rawState.state
        interrupted = rawState.interrupted
        applyDock(rawState.draft.dock)
        loadingHistory = rawState.loadingHistory
        earliestSeq = rawState.entries.first?.seq
        latestSeq = rawState.entries.last?.seq

        toolResults.removeAll(keepingCapacity: true)
        for projected in rawState.entries {
            if let extracted = MessageParser.extractToolResult(from: projected) {
                toolResults[extracted.callId] = extracted.summary
            }
        }

        displayItems = MessageParser.buildDisplayItems(from: rawState.entries, precomputedToolResults: toolResults)
        draftSegments = MessageParser.buildDraftSegments(from: rawState.draft)
        rebuildTrailingAssistantIndex()
    }

    /// Applies the unified server-authoritative `Dock` snapshot atomically.
    private func applyDock(_ dock: Dock?) {
        queuedMessages = dock?.queue ?? []
        setHandoff(dock?.handoff ?? [])
        pendingNotes = dock?.notes ?? []
        dockNext = dock?.next
        pendingDecisions = dock?.pendingDecision
        pendingSecretRequest = dock?.pendingSecretRequest
        routineSecretNotices = dock?.routineSecretNotices ?? []
        mcpSignInNotices = dock?.mcpSignInNotices ?? []
    }

    private func clearLiveDockForArchived() {
        state = .idle
        interrupted = []
        queuedMessages = []
        setHandoff([])
        pendingNotes = []
        dockNext = nil
        pendingSecretRequest = nil
        routineSecretNotices = []
        mcpSignInNotices = []
        pendingDecisions = nil
    }

    /// Rebuilds the trailing assistant index so subsequent incremental `applyEntry` calls stay O(1).
    private func rebuildTrailingAssistantIndex() {
        trailingAssistantEntries.removeAll(keepingCapacity: true)
        trailingTriggerMs = nil
        for projected in rawState.entries.reversed() {
            switch projected {
            case .hidden, .toolResult:
                continue
            case .compaction:
                break
            case .notice, .trigger, .user:
                if MessageParser.buildSingleNonAssistantItem(from: projected) != nil {
                    trailingTriggerMs = projected.timestamp
                }
                break
            case .assistant(let a):
                trailingAssistantEntries.append(a)
                continue
            }
            break
        }
        trailingAssistantEntries.reverse()
        if !trailingAssistantEntries.isEmpty,
            case .assistant = displayItems.last
        {
            trailingAssistantItemIndex = displayItems.count - 1
        } else {
            trailingAssistantItemIndex = nil
        }
    }
}
