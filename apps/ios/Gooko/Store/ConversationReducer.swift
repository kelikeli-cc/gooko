import Foundation

public struct ConversationCursor: Sendable, Equatable {
    public let epoch: Int
    public var seq: Int

    public init(epoch: Int, seq: Int) {
        self.epoch = epoch
        self.seq = seq
    }
}

public struct ConversationViewState: Sendable, Equatable {
    public var loaded: Bool
    public var epoch: Int?
    public var mediaRev: Int?
    public var entries: [ProjectedEntry]
    public var total: Int
    public var state: ConversationState
    public var draft: LiveDraft
    public var interrupted: [String]
    public var loadingHistory: Bool

    public init(
        loaded: Bool,
        epoch: Int?,
        mediaRev: Int? = nil,
        entries: [ProjectedEntry],
        total: Int,
        state: ConversationState,
        draft: LiveDraft,
        interrupted: [String],
        loadingHistory: Bool
    ) {
        self.loaded = loaded
        self.epoch = epoch
        self.mediaRev = mediaRev
        self.entries = entries
        self.total = total
        self.state = state
        self.draft = draft
        self.interrupted = interrupted
        self.loadingHistory = loadingHistory
    }

    public static let empty = ConversationViewState(
        loaded: false,
        epoch: nil,
        mediaRev: nil,
        entries: [],
        total: 0,
        state: .idle,
        draft: .empty,
        interrupted: [],
        loadingHistory: false
    )
}

/// Pure, deterministic reducer mirroring `apps/desktop/src/client.ts`.
public enum ConversationReducer {
    public static func applySnapshot(_ payload: SnapshotPayload) -> ConversationViewState {
        ConversationViewState(
            loaded: true,
            epoch: payload.epoch,
            mediaRev: payload.mediaRev,
            entries: payload.entries,
            total: payload.total,
            state: payload.state,
            draft: payload.draft,
            interrupted: payload.interrupted,
            loadingHistory: false
        )
    }

    /// Applies a snapshot while keeping older history the client already paged in when epoch matches and ranges overlap.
    public static func applySnapshot(_ payload: SnapshotPayload, preserving previous: ConversationViewState)
        -> ConversationViewState
    {
        var next = applySnapshot(payload)
        guard previous.loaded,
            previous.epoch == nil || previous.epoch == payload.epoch,
            previous.mediaRev == nil || payload.mediaRev == nil || previous.mediaRev == payload.mediaRev,
            let firstSeq = payload.entries.first?.seq,
            previous.entries.contains(where: { $0.seq == firstSeq })
        else { return next }
        let older = previous.entries.prefix { $0.seq < firstSeq }
        if !older.isEmpty {
            next.entries = Array(older) + next.entries
        }
        return next
    }

    public static func applyEntry(_ entry: ProjectedEntry, to view: ConversationViewState) -> ConversationViewState {
        var next = view
        // A snapshot taken between `appendEntries` and broadcast can already contain this seq; update in place.
        if let existingIndex = next.entries.firstIndex(where: { $0.seq == entry.seq }) {
            next.entries[existingIndex] = entry
        } else {
            next.entries.append(entry)
            next.total += 1
        }
        if entry.isAssistant {
            next.draft.dropWritten()
        }
        return next
    }

    /// Replaces an already-loaded entry in place (e.g. after background media ingestion emits `entry_updated`).
    /// Never appends, never increments `total`, and never clears the draft.
    public static func applyEntryUpdate(
        _ entry: ProjectedEntry, mediaRev: Int, to view: ConversationViewState
    ) -> ConversationViewState {
        var next = view
        next.mediaRev = mediaRev
        if let existingIndex = next.entries.firstIndex(where: { $0.seq == entry.seq }) {
            next.entries[existingIndex] = entry
        }
        return next
    }

    public static func applyState(_ state: ConversationState, to view: ConversationViewState) -> ConversationViewState {
        var next = view
        next.state = state
        if !state.streaming {
            next.draft = next.draft.withoutRun
        }
        return next
    }

    public static func prependHistory(_ historyEntries: [ProjectedEntry], to view: ConversationViewState)
        -> ConversationViewState
    {
        var next = view
        let known = Set(next.entries.map(\.seq))
        let fresh = historyEntries.filter { !known.contains($0.seq) }
        next.entries = fresh + next.entries
        next.loadingHistory = false
        return next
    }

    public struct LiveEventChanges: Sendable, Equatable {
        public let draftChanged: Bool
        public let stateChanged: Bool
        public let interruptedChanged: Bool
        public let dockChanged: Bool

        public init(
            draftChanged: Bool,
            stateChanged: Bool,
            interruptedChanged: Bool,
            dockChanged: Bool = false
        ) {
            self.draftChanged = draftChanged
            self.stateChanged = stateChanged
            self.interruptedChanged = interruptedChanged
            self.dockChanged = dockChanged
        }
    }

    public static func applyLiveEvent(_ event: JSONValue, to view: ConversationViewState) -> ConversationViewState {
        var next = view
        _ = applyLiveEventInPlace(event, to: &next)
        return next
    }

    /// Mutates `view` in-place so `draft.parts[i].text.append(delta)` preserves unique Swift COW ownership (amortized O(1)).
    @discardableResult
    public static func applyLiveEventInPlace(_ event: JSONValue, to view: inout ConversationViewState)
        -> LiveEventChanges
    {
        guard let type = event["type"]?.stringValue else {
            return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false)
        }

        switch type {
        case "message_start":
            if event["message"]?["role"]?.stringValue == "assistant" {
                let changed = view.draft.hasWritten
                if changed { view.draft.dropWritten() }
                return LiveEventChanges(draftChanged: changed, stateChanged: false, interruptedChanged: false)
            }
            return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false)

        case "message_update":
            guard let update = event["assistantMessageEvent"],
                let updateType = update["type"]?.stringValue,
                let contentIndex = update["contentIndex"]?.intValue,
                contentIndex >= 0
            else { return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false) }

            let kind: String
            if updateType.hasPrefix("thinking") {
                kind = "thinking"
            } else if updateType.hasPrefix("text") {
                kind = "text"
            } else {
                return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false)
            }

            // A running tool is no block of the message being written: the blocks are counted without them.
            var changed = false
            var at: Int?
            var blocks = 0
            for (index, part) in view.draft.parts.enumerated() where !part.isTool {
                if blocks == contentIndex {
                    at = index
                    break
                }
                blocks += 1
            }
            if at == nil {
                while blocks <= contentIndex {
                    view.draft.parts.append(DraftPart(type: blocks == contentIndex ? kind : "text", text: ""))
                    blocks += 1
                }
                at = view.draft.parts.count - 1
                changed = true
            }
            guard let at else {
                return LiveEventChanges(draftChanged: changed, stateChanged: false, interruptedChanged: false)
            }
            if view.draft.parts[at].type != kind {
                view.draft.parts[at].type = kind
                changed = true
            }
            if updateType.hasSuffix("_end"), let authoritative = update["content"]?.stringValue {
                if view.draft.parts[at].text != authoritative {
                    view.draft.parts[at].text = authoritative
                    changed = true
                }
            } else if let delta = update["delta"]?.stringValue, !delta.isEmpty {
                view.draft.parts[at].text.append(delta)
                changed = true
            }
            return LiveEventChanges(draftChanged: changed, stateChanged: false, interruptedChanged: false)

        case "tool_execution_start":
            guard let toolCallId = event["toolCallId"]?.stringValue,
                let toolName = event["toolName"]?.stringValue
            else { return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false) }
            let started = DraftPart(
                callId: toolCallId,
                tool: DraftTool(
                    name: toolName,
                    args: event["args"],
                    step: ToolStepLabel(wire: event["step"]) ?? .unlabeled(toolName),
                    startedAt: Date().timeIntervalSince1970 * 1000
                ))
            // After what is there: the order of the parts is the order things happened in.
            if let index = view.draft.parts.firstIndex(where: { $0.callId == toolCallId }) {
                view.draft.parts[index] = started
            } else {
                view.draft.parts.append(started)
            }
            return LiveEventChanges(draftChanged: true, stateChanged: false, interruptedChanged: false)

        case "tool_execution_update":
            guard let toolCallId = event["toolCallId"]?.stringValue, let tail = event["tail"]?.stringValue,
                let index = view.draft.parts.firstIndex(where: { $0.callId == toolCallId }),
                view.draft.parts[index].tool?.tail != tail
            else { return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false) }
            view.draft.parts[index].tool?.tail = tail
            return LiveEventChanges(draftChanged: true, stateChanged: false, interruptedChanged: false)

        case "tool_execution_end":
            guard let toolCallId = event["toolCallId"]?.stringValue,
                let index = view.draft.parts.firstIndex(where: { $0.callId == toolCallId })
            else {
                return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false)
            }
            view.draft.parts.remove(at: index)
            return LiveEventChanges(draftChanged: true, stateChanged: false, interruptedChanged: false)

        case "compaction_start":
            let nextState = ConversationState(
                running: view.state.running,
                streaming: view.state.streaming,
                compacting: true,
                compactionReason: event["reason"]?.stringValue,
                retry: view.state.retry,
                model: view.state.model,
                thinkingLevel: view.state.thinkingLevel
            )
            let stateChanged = view.state != nextState
            view.state = nextState
            return LiveEventChanges(draftChanged: false, stateChanged: stateChanged, interruptedChanged: false)

        case "compaction_end":
            let nextState = ConversationState(
                running: view.state.running,
                streaming: view.state.streaming,
                compacting: nil,
                compactionReason: nil,
                retry: view.state.retry,
                model: view.state.model,
                thinkingLevel: view.state.thinkingLevel
            )
            let stateChanged = view.state != nextState
            view.state = nextState
            return LiveEventChanges(draftChanged: false, stateChanged: stateChanged, interruptedChanged: false)

        case "gooko_interrupted":
            if let messages = event["messages"]?.arrayValue?.compactMap(\.stringValue), !messages.isEmpty {
                view.interrupted.append(contentsOf: messages)
                return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: true)
            }
            return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false)

        case "gooko_dock":
            guard let rawDock = event["dock"],
                let data = try? JSONEncoder().encode(rawDock),
                let decoded = try? JSONDecoder().decode(Dock.self, from: data)
            else {
                return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false)
            }
            let changed = view.draft.dock != decoded
            view.draft.dock = decoded
            return LiveEventChanges(
                draftChanged: false, stateChanged: false, interruptedChanged: false, dockChanged: changed)

        default:
            return LiveEventChanges(draftChanged: false, stateChanged: false, interruptedChanged: false)
        }
    }

    /// Entry seqs are contiguous per conversation, so a history page joins the window only if it ends right before it.
    public static func historyJoins(_ page: [ProjectedEntry], earliestSeq: Int?) -> Bool {
        guard let last = page.last?.seq, let earliestSeq else { return false }
        return last + 1 == earliestSeq
    }

    public static func requiresResubscribe(cursor: ConversationCursor?, epoch: Int, seq: Int) -> Bool {
        guard let cursor else { return true }
        return cursor.epoch != epoch || cursor.seq + 1 != seq
    }
}

public enum CommandAckResult: Sendable, Equatable {
    case accepted
    case duplicate
    /// The host refused it (its key is spent: a retry needs a new one).
    case failed(String)
    /// It never left the phone (offline, the socket refused the write): retrying with the same key is safe.
    case notSent(String)
    /// It may or may not have run (no acknowledgement): retry with the same key so the host runs it at most once.
    case unknown(String)
}
