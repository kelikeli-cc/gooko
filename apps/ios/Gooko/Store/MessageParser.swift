import Foundation

public struct AssistantToolImage: Sendable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let file: FileObject
    /// `"inline"` (resized Pi tool output image) or `"path"` (host path screenshot).
    public let source: String
    public let sourcePath: String?
    /// The tool call that returned it: the picture is shown with that call's step.
    public var callId: String? = nil

    public init(
        id: String,
        name: String,
        file: FileObject,
        source: String = "path",
        sourcePath: String? = nil,
        callId: String? = nil
    ) {
        self.id = id
        self.name = name
        self.file = file
        self.source = source
        self.sourcePath = sourcePath ?? file.sourcePath
        self.callId = callId
    }
}

public enum MarkdownImagePath {
    /// Extracts a host filesystem path from a Markdown image URL, or returns `nil` for remote HTTP(S) URLs.
    public static func hostPath(from url: URL) -> String? {
        if url.isFileURL {
            return url.path
        }
        guard url.scheme == nil else {
            return nil
        }
        let raw = url.absoluteString.removingPercentEncoding ?? url.absoluteString
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("/") || trimmed.hasPrefix("~/") {
            return trimmed
        }
        return nil
    }
}

public enum ProcessStep: Sendable, Equatable, Identifiable {
    case thinking(id: String, text: String)
    case narration(id: String, text: String)
    /// `summary` is the row's words ("读取 a.swift"); `detail` keeps the raw input and, while it runs, its last output line.
    case tool(
        id: String, name: String, summary: String, isError: Bool, output: String?, isRunning: Bool,
        detail: ToolStepDetail? = nil)

    public var id: String {
        switch self {
        case .thinking(let id, _): id
        case .narration(let id, _): id
        case .tool(let id, _, _, _, _, _, _): id
        }
    }
}

public enum TurnSegment: Sendable, Equatable, Identifiable {
    case process(id: String, steps: [ProcessStep])
    case text(id: String, markdown: String)

    public var id: String {
        switch self {
        case .process(let id, _): id
        case .text(let id, _): id
        }
    }
}

/// Whether a turn asked with `ask_user` cards, and what those cards got while the turn waited on them (protocol 14:
/// the call's result carries the answers, no message of the person's does).
public struct TurnAsks: Sendable, Equatable {
    public var asked: Bool
    public var answered: [AnsweredItem]

    public init(asked: Bool = false, answered: [AnsweredItem] = []) {
        self.asked = asked
        self.answered = answered
    }
}

public enum DisplayItem: Sendable, Equatable, Identifiable {
    case notice(id: String, title: String, preview: String, body: String, time: String? = nil, count: Int = 1)
    case trigger(id: String, trigger: SystemTriggerItem)
    case runResultCards(id: String, cards: [RunResultCardItem], rest: RunResultCardsRest? = nil, time: String? = nil)
    case compaction(id: String, summary: String, time: String? = nil)
    /// A routine's report posted into the conversation (`gooko-routine-result`): its name and time, then the report.
    case routineResult(id: String, title: String, body: String)
    case user(
        id: String, text: String, files: [FileObject], answers: [AnsweredItem], sender: QueuedSender? = nil,
        timestampMs: Double? = nil)
    /// `files`: content-addressed `FileObject` map keyed by `file.id` across the turn.
    case assistant(
        id: String,
        segments: [TurnSegment],
        toolImages: [AssistantToolImage],
        stop: EntryStop? = nil,
        files: [String: FileObject],
        durationMs: Int? = nil,
        /// What the turn says the owner has to do next (its `wrap_up`, or an older reply's hidden line; projected on the server).
        todo: String? = nil,
        timestampMs: Double? = nil,
        /// The turn's valid, non-failed `ask_user` calls (anchor merged decision receipts), and what they got while it
        /// waited on them.
        asks: TurnAsks = TurnAsks()
    )

    public var id: String {
        switch self {
        case .notice(let id, _, _, _, _, _): id
        case .trigger(let id, _): id
        case .runResultCards(let id, _, _, _): id
        case .compaction(let id, _, _): id
        case .routineResult(let id, _, _): id
        case .user(let id, _, _, _, _, _): id
        case .assistant(let id, _, _, _, _, _, _, _, _): id
        }
    }

    public var timestampMs: Double? {
        switch self {
        case .user(_, _, _, _, _, let ts), .assistant(_, _, _, _, _, _, _, let ts, _): ts
        case .notice, .trigger, .runResultCards, .compaction, .routineResult: nil
        }
    }

    public var copyableText: String? {
        switch self {
        case .notice(_, _, _, let body, _, _):
            return body
        case .trigger(_, let trigger):
            return trigger.body.isEmpty ? trigger.title : trigger.body
        case .runResultCards(_, let cards, let rest, _):
            let parts =
                cards.map { GookoURI.humanize($0.reply, files: $0.files) }.filter { !$0.isEmpty }
                + (rest.map { [$0.body] } ?? [])
            return parts.isEmpty ? nil : parts.joined(separator: "\n\n")
        case .compaction(_, let summary, _):
            return summary.isEmpty ? nil : summary
        case .routineResult(_, _, let body):
            return body
        case .user(_, let text, _, let answers, _, _):
            if !answers.isEmpty {
                let sep = L10n.currentLanguage == .en ? ": " : "："
                return answers.map { "\($0.header ?? $0.question)\(sep)\($0.answer)" }.joined(separator: "\n")
            }
            return text.isEmpty ? nil : text
        case .assistant(_, let segments, _, _, let files, _, _, _, _):
            let texts = segments.compactMap { seg -> String? in
                if case .text(_, let md) = seg { return GookoURI.humanize(md, files: files) }
                return nil
            }
            return texts.isEmpty ? nil : texts.joined(separator: "\n\n")
        }
    }
}

public struct ToolResultSummary: Sendable, Equatable {
    public let isError: Bool
    public let output: String
    public let durationMs: Int?
    public let receipt: ToolReceipt?
    /// What its `ask_user` card got while the turn waited on it.
    public let answers: [AnsweredItem]
    public let files: [ToolFileItem]
    public let timestampMs: Double?
    public let nestedCalls: [NestedToolCall]
    public let nestedCallsComplete: Bool
    public let isAborted: Bool

    public init(
        isError: Bool,
        output: String,
        durationMs: Int? = nil,
        receipt: ToolReceipt? = nil,
        answers: [AnsweredItem] = [],
        files: [ToolFileItem] = [],
        timestampMs: Double? = nil,
        nestedCalls: [NestedToolCall] = [],
        nestedCallsComplete: Bool = true,
        isAborted: Bool = false
    ) {
        self.isError = isError
        self.output = output
        self.durationMs = durationMs
        self.receipt = receipt
        self.answers = answers
        self.files = files
        self.timestampMs = timestampMs
        self.nestedCalls = nestedCalls
        self.nestedCallsComplete = nestedCallsComplete
        self.isAborted = isAborted
    }
}

/// Pure Swift 6 display-item builder consuming server-projected protocol v12 `ProjectedEntry` values.
public enum MessageParser {
    private static let isoFractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let isoPlain = Date.ISO8601FormatStyle(includingFractionalSeconds: false)

    public static func parseTimestampMs(_ raw: String?) -> Double? {
        guard let raw, !raw.isEmpty else { return nil }
        if let date = try? isoFractional.parse(raw) {
            return date.timeIntervalSince1970 * 1000
        }
        if let date = try? isoPlain.parse(raw) {
            return date.timeIntervalSince1970 * 1000
        }
        return nil
    }

    private static func formatClock(fromMs ms: Double?) -> String? {
        guard let ms else { return nil }
        let date = Date(timeIntervalSince1970: ms / 1000)
        let comps = Calendar.current.dateComponents([.hour, .minute], from: date)
        guard let h = comps.hour, let m = comps.minute else { return nil }
        return String(format: "%02d:%02d", h, m)
    }

    /// Formats a finished turn duration (`15 秒` / `15s`, `5 分 48 秒` / `5m 48s`).
    public static func formatTurnDuration(_ ms: Int) -> String {
        let totalSeconds = max(1, Int((Double(ms) / 1000).rounded()))
        if totalSeconds < 60 { return L10n.t("duration.seconds", totalSeconds) }
        let hours = totalSeconds / 3600
        let minutes = (totalSeconds % 3600) / 60
        let seconds = totalSeconds % 60
        if hours > 0 {
            return minutes > 0 ? L10n.t("duration.hoursMinutes", hours, minutes) : L10n.t("duration.hours", hours)
        }
        return seconds > 0 ? L10n.t("duration.minutesSeconds", minutes, seconds) : L10n.t("duration.minutes", minutes)
    }

    /// Folds finished multi-round assistant turns (interleaved narration & multiple tool bursts) into one leading process disclosure.
    public static func foldFinishedSegments(_ segments: [TurnSegment]) -> (segments: [TurnSegment], folded: Bool) {
        let processIndices = segments.indices.filter {
            if case .process = segments[$0] { return true }
            return false
        }
        guard let firstProcIdx = processIndices.first, let lastProcIdx = processIndices.last else {
            return (segments, false)
        }
        let hasPrecedingText = segments[..<lastProcIdx].contains {
            if case .text = $0 { return true }
            return false
        }
        guard processIndices.count > 1 || hasPrecedingText else {
            return (segments, false)
        }

        let foldEnd = lastProcIdx + 1
        guard case .process(let firstProcId, _) = segments[firstProcIdx] else {
            return (segments, false)
        }

        var timeline: [ProcessStep] = []
        for seg in segments[..<foldEnd] {
            switch seg {
            case .process(_, let steps):
                timeline.append(contentsOf: steps)
            case .text(let id, let markdown):
                let trimmed = markdown.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    timeline.append(.narration(id: id, text: trimmed))
                }
            }
        }
        guard !timeline.isEmpty else { return (segments, false) }

        var out: [TurnSegment] = [.process(id: firstProcId, steps: timeline)]
        if foldEnd < segments.count {
            out.append(contentsOf: segments[foldEnd...])
        }
        return (out, true)
    }

    public static func extractToolResult(from projected: ProjectedEntry) -> (
        callId: String, summary: ToolResultSummary
    )? {
        guard case .toolResult(let tr) = projected else { return nil }
        let nestedCalls = tr.nestedCalls?.calls.map(NestedToolCall.init(from:)) ?? []
        let complete = tr.nestedCalls?.complete ?? true
        return (
            tr.callId,
            ToolResultSummary(
                isError: tr.isError,
                output: tr.output ?? "",
                durationMs: tr.durationMs,
                receipt: tr.receipt,
                answers: tr.answers ?? [],
                files: tr.files ?? [],
                timestampMs: tr.timestamp,
                nestedCalls: nestedCalls,
                nestedCallsComplete: complete,
                isAborted: tr.aborted == true
            )
        )
    }

    public static func buildSingleNonAssistantItem(from projected: ProjectedEntry) -> DisplayItem? {
        switch projected {
        case .hidden, .assistant, .toolResult:
            return nil

        case .compaction(let c):
            return .compaction(
                id: c.id,
                summary: c.summary.trimmingCharacters(in: .whitespacesAndNewlines),
                time: formatClock(fromMs: c.timestamp)
            )

        case .trigger(let t):
            return TimelinePolicy.systemTriggerNotice(
                id: t.id,
                intent: t.intent,
                name: t.name,
                details: t.details,
                body: t.body,
                time: formatClock(fromMs: t.timestamp),
                absorbable: t.absorb
            )

        case .notice(let n):
            let fallbackTime = formatClock(fromMs: n.timestamp)
            switch n.notice {
            case .routineResult(let name, _, let body):
                let titleName = (name?.isEmpty == false) ? name! : L10n.t("chat.row.routineResult")
                let title = [titleName, fallbackTime].compactMap { $0 }.joined(separator: "  ")
                return .routineResult(id: n.id, title: title, body: body)

            case .extensionError(let extensionPath, let event, let body):
                let source = [extensionPath, event].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " / ")
                return .notice(
                    id: n.id,
                    title: L10n.t("chat.row.extensionError"),
                    preview: body,
                    body: [source, body].filter { !$0.isEmpty }.joined(separator: "\n\n")
                )

            case .dream(let body):
                let text = body.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { return nil }
                return .notice(
                    id: n.id,
                    title: text,
                    preview: "",
                    body: text.count > 24 || text.contains("\n") ? text : "",
                    time: fallbackTime,
                    count: 1
                )

            case .notes(let notes):
                if let cards = notes.cards, !cards.isEmpty {
                    let items = cards.map(RunResultCardItem.init(from:))
                    let restItem: RunResultCardsRest? = notes.rest.map { r in
                        let label = TimelinePolicy.noticeHeadline(finding: r.finding, member: r.member, count: r.count)
                        return RunResultCardsRest(label: label, body: r.body)
                    }
                    return .runResultCards(id: n.id, cards: items, rest: restItem, time: notes.time ?? fallbackTime)
                }
                let headline = TimelinePolicy.noticeHeadline(
                    finding: notes.finding, member: notes.member, count: notes.count)
                return .notice(
                    id: n.id,
                    title: headline,
                    preview: "",
                    body: notes.body,
                    time: notes.time ?? fallbackTime,
                    count: notes.count
                )
            }

        case .user(let u):
            let files = u.files ?? []
            let answers = u.answers ?? []
            guard !u.text.isEmpty || !files.isEmpty || !answers.isEmpty else {
                return nil
            }
            let sender = u.peer.map {
                QueuedSender(kind: "assistant", id: $0.id, conversationId: $0.conversationId, name: $0.name)
            }
            return .user(
                id: u.id,
                text: u.text,
                files: files,
                answers: answers,
                sender: sender,
                timestampMs: u.timestamp
            )
        }
    }

    public static func buildDisplayItems(
        from entries: [ProjectedEntry],
        precomputedToolResults: [String: ToolResultSummary]? = nil
    ) -> [DisplayItem] {
        let toolResults: [String: ToolResultSummary]
        if let precomputedToolResults {
            toolResults = precomputedToolResults
        } else {
            var extractedMap: [String: ToolResultSummary] = [:]
            for projected in entries {
                if let extracted = extractToolResult(from: projected) {
                    extractedMap[extracted.callId] = extracted.summary
                }
            }
            toolResults = extractedMap
        }

        var items: [DisplayItem] = []
        var pendingAssistantGroup: [ProjectedAssistantEntry] = []
        var lastTriggerMs: Double?

        func flushAssistantGroup() {
            guard !pendingAssistantGroup.isEmpty else { return }
            defer {
                pendingAssistantGroup.removeAll(keepingCapacity: true)
                lastTriggerMs = nil
            }
            if let item = buildAssistantTurn(
                from: pendingAssistantGroup, toolResults: toolResults, triggerMs: lastTriggerMs)
            {
                items.append(item)
            }
        }

        for projected in entries {
            switch projected {
            case .hidden, .toolResult:
                continue
            case .assistant(let a):
                pendingAssistantGroup.append(a)
            case .compaction:
                flushAssistantGroup()
                if let item = buildSingleNonAssistantItem(from: projected) {
                    items.append(item)
                }
            case .notice, .trigger, .user:
                flushAssistantGroup()
                if let item = buildSingleNonAssistantItem(from: projected) {
                    items.append(item)
                    lastTriggerMs = projected.timestamp
                }
            }
        }

        flushAssistantGroup()
        return items
    }

    /// Hot-path 32ms draft builder: avoids copying/trimming multi-kilobyte text blocks unnecessarily. The parts are
    /// taken in their order, as a stored message's are (`buildAssistantTurn`): thoughts and running tools gather into
    /// steps until text closes them, so a running tool is a step where it started.
    public static func buildDraftSegments(from draft: LiveDraft) -> [TurnSegment] {
        var segments: [TurnSegment] = []
        var pendingSteps: [ProcessStep] = []

        // A block of steps is named by its first thought, which a tool starting or ending does not move; one of tools
        // alone by the text written before it.
        var processStart: String?
        var toolsStart = 0
        func flushProcess() {
            guard !pendingSteps.isEmpty else { return }
            let tools = toolsStart == 0 ? "tools" : "tools-\(toolsStart)"
            segments.append(.process(id: "draft-proc-\(processStart ?? tools)", steps: pendingSteps))
            pendingSteps.removeAll(keepingCapacity: true)
            processStart = nil
        }

        // The place of a thought or text among what the model writes (the message's content index).
        var idx = 0
        for part in draft.parts {
            if let tool = part.tool, let callId = part.callId {
                if pendingSteps.isEmpty { toolsStart = idx }
                pendingSteps.append(
                    .tool(
                        id: "draft-tool-\(callId)",
                        name: tool.name,
                        summary: tool.step.text(running: true),
                        isError: false,
                        output: nil,
                        isRunning: true,
                        detail: ToolStepDetail(
                            label: tool.step,
                            input: ToolStepLabel.rawInput(tool.args), tail: tool.tail, startedAt: tool.startedAt)
                    )
                )
                continue
            }
            defer { idx += 1 }
            guard part.text.contains(where: { !$0.isWhitespace }) else { continue }
            if part.type == "thinking" {
                let trimmed = part.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if pendingSteps.isEmpty { toolsStart = idx }
                if processStart == nil { processStart = "\(idx)" }
                pendingSteps.append(.thinking(id: "draft-think-\(idx)", text: trimmed))
            } else {
                flushProcess()
                // As in a stored message: text with no step between is one piece, each part a paragraph.
                if case .text(let previousId, let previous) = segments.last {
                    segments[segments.count - 1] = .text(id: previousId, markdown: previous + "\n\n" + part.text)
                } else {
                    segments.append(.text(id: "draft-text-\(idx)", markdown: part.text))
                }
            }
        }
        flushProcess()
        return segments
    }

    public static func buildAssistantTurn(
        from group: [ProjectedAssistantEntry],
        toolResults: [String: ToolResultSummary],
        triggerMs: Double? = nil
    ) -> DisplayItem? {
        guard let first = group.first else { return nil }
        let turnId = first.id.isEmpty ? "turn-\(first.seq)" : first.id
        var segments: [TurnSegment] = []
        var pendingSteps: [ProcessStep] = []
        var rawToolImages: [AssistantToolImage] = []
        var seenFileIds: Set<String> = []
        var stop: EntryStop?
        var todo: String?
        var asks = TurnAsks()
        // How long the turn waited on its person (cards answered in it): not the turn's own time.
        var waitedMs = 0
        var turnFiles: [String: FileObject] = [:]
        var embeddedFileIds = Set<String>()
        var embeddedSourcePaths = Set<String>()
        var firstEntryMs: Double?
        var latestMs: Double?
        var processStartKey: String?
        // The calls of the last message that made any: a stop during a tool comes as one more, empty message after it.
        var lastCallIds: [String] = []
        // How long the thoughts at the end of the pending steps took: the call right after them says it with its thought.
        var trailingThoughtMs: Int?

        func recordTimestamp(_ ms: Double?) {
            guard let ms, ms.isFinite, ms > 0 else { return }
            if firstEntryMs == nil || ms < firstEntryMs! { firstEntryMs = ms }
            if latestMs == nil || ms > latestMs! { latestMs = ms }
        }

        func flushProcess() {
            trailingThoughtMs = nil
            guard !pendingSteps.isEmpty else { return }
            segments.append(.process(id: "\(turnId)-proc-\(processStartKey ?? "0")", steps: pendingSteps))
            pendingSteps.removeAll(keepingCapacity: true)
            processStartKey = nil
        }

        for entry in group {
            recordTimestamp(entry.timestamp)
            // The message's thinking time is its first thought's.
            var thinkingMs = entry.thinkingMs
            // Always update from the latest entry in the turn so a clean concluding reply clears any prior stop.
            stop = entry.stop
            // The last message of the turn says whose turn it is: one that follows without a line clears the line before it.
            todo = entry.todo
            var entryCallIds: [String] = []

            for (idx, part) in entry.parts.enumerated() {
                let blockKey = "\(entry.seq)-\(idx)"
                switch part {
                case .thinking(let text):
                    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        if pendingSteps.isEmpty { processStartKey = blockKey }
                        pendingSteps.append(.thinking(id: "think-\(blockKey)", text: trimmed))
                        if let ms = thinkingMs { trailingThoughtMs = (trailingThoughtMs ?? 0) + ms }
                        thinkingMs = nil
                    }
                case .toolCall(let callId, let name, let args, let stepLabel, let questions):
                    let result = toolResults[callId]
                    // A question that was asked is a card, not a step; an `ask_user` call that failed is a failed step.
                    if name == "ask_user", let questions, !questions.isEmpty, result?.isError != true {
                        asks.asked = true
                        if let result, !result.answers.isEmpty {
                            asks.answered += result.answers
                            waitedMs += result.durationMs ?? 0
                        }
                        continue
                    }
                    if pendingSteps.isEmpty { processStartKey = blockKey }
                    entryCallIds.append(callId)
                    recordTimestamp(result?.timestampMs)
                    let thoughtMs = trailingThoughtMs
                    trailingThoughtMs = nil
                    let outputPreview = result?.output.isEmpty == false ? String(result!.output.prefix(2000)) : nil
                    pendingSteps.append(
                        .tool(
                            id: callId,
                            name: name,
                            summary: stepLabel.text,
                            isError: result?.isError ?? false,
                            output: outputPreview,
                            isRunning: false,
                            detail: ToolStepDetail(
                                label: stepLabel,
                                input: ToolStepLabel.rawInput(args),
                                // The server has worked the time out (measured, else from the stored times).
                                durationMs: result?.durationMs,
                                thoughtMs: thoughtMs,
                                receipt: result?.receipt,
                                unanswered: result == nil && entry.expectingTools == true,
                                interrupted: result?.isAborted ?? false,
                                nestedCalls: result?.nestedCalls ?? [],
                                nestedCallsComplete: result?.nestedCallsComplete ?? true
                            )
                        )
                    )
                    if let result, !result.files.isEmpty {
                        // `read` names the file in its arguments, not its result: the answer that shows that file hides this copy.
                        let readPath = name == "read" ? args["path"]?.stringValue : nil
                        for (fileIdx, item) in result.files.enumerated() {
                            guard item.file.isRenderableInlineImage else { continue }
                            let seenKey = "file:\(item.file.id)"
                            guard !seenFileIds.contains(seenKey) else { continue }
                            seenFileIds.insert(seenKey)
                            rawToolImages.append(
                                AssistantToolImage(
                                    id: "\(callId)-\(item.file.id)-\(fileIdx)",
                                    name: name,
                                    file: item.file,
                                    source: item.source,
                                    sourcePath: item.file.sourcePath ?? readPath,
                                    callId: callId
                                ))
                        }
                    }
                case .text(let text):
                    if text.contains(where: { !$0.isWhitespace }) {
                        flushProcess()
                        // Text with no step between is one piece of the answer, within a message and across messages:
                        // each a paragraph of its own (a single line break would run it into the last one's).
                        if case .text(let previousId, let previous) = segments.last {
                            segments[segments.count - 1] = .text(id: previousId, markdown: previous + "\n\n" + text)
                        } else {
                            segments.append(.text(id: "text-\(blockKey)", markdown: text))
                        }
                        if let entryFiles = entry.files {
                            for (fid, obj) in entryFiles { turnFiles[fid] = obj }
                        }
                        if let ids = entry.embeddedFileIds {
                            for fid in ids {
                                embeddedFileIds.insert(fid)
                                if let srcPath = entry.files?[fid]?.sourcePath {
                                    embeddedSourcePaths.insert(srcPath)
                                }
                            }
                        }
                    }
                }
            }
            if !entryCallIds.isEmpty { lastCallIds = entryCallIds }
        }

        flushProcess()
        // What a stop broke off is not a failure of its own: the call running when it came (the last one), and one that
        // failed without a word. An earlier call that failed with output did fail.
        if case .aborted = stop {
            let brokenOff = Set(
                lastCallIds.filter { callId in
                    guard let result = toolResults[callId], result.isError, !result.isAborted else { return false }
                    return result.output.isEmpty || callId == lastCallIds.last
                })
            if !brokenOff.isEmpty {
                segments = segments.map { segment in
                    guard case .process(let id, let steps) = segment else { return segment }
                    return .process(
                        id: id,
                        steps: steps.map { step in
                            guard
                                case .tool(
                                    let callId, let name, let summary, let isError, let output, let isRunning,
                                    let detail) = step,
                                brokenOff.contains(callId), let detail
                            else { return step }
                            return .tool(
                                id: callId, name: name, summary: summary, isError: isError, output: output,
                                isRunning: isRunning, detail: detail.withInterrupted())
                        })
                }
            }
        }
        // Hide a tool image the answer's Markdown already embeds: always match by `file.id`;
        // for `inline` (resized Pi `read` images), also deduplicate by `sourcePath`.
        let toolImages = rawToolImages.filter { img in
            if embeddedFileIds.contains(img.file.id) { return false }
            if img.source == "inline", let path = img.sourcePath, embeddedSourcePaths.contains(path) { return false }
            return true
        }
        guard !segments.isEmpty || !toolImages.isEmpty || stop != nil || todo != nil || asks.asked
        else { return nil }
        var startMs = firstEntryMs
        if let triggerMs, let first = firstEntryMs, triggerMs > 0, triggerMs <= first, first - triggerMs <= 900_000 {
            startMs = triggerMs
        }
        let durationMs: Int?
        if let startMs, let latestMs {
            let delta = latestMs - startMs - Double(waitedMs)
            durationMs = (delta.isFinite && delta >= 1_000 && delta <= 86_400_000) ? Int(delta) : nil
        } else {
            durationMs = nil
        }
        return .assistant(
            id: turnId,
            segments: segments,
            toolImages: toolImages,
            stop: stop,
            files: turnFiles,
            durationMs: durationMs,
            todo: todo,
            timestampMs: latestMs ?? firstEntryMs,
            asks: asks
        )
    }

    /// A settled turn that ended on no stop while a stored tool call still waits for its result was cut off (a restart,
    /// a crash). While the turn streams, such a call is running (`ChatRow.liveTurn`), not cut.
    public static func isCut(segments: [TurnSegment], stop: EntryStop?, streaming: Bool) -> Bool {
        guard !streaming, stop == nil else { return false }
        return segments.contains { segment in
            guard case .process(_, let steps) = segment else { return false }
            return steps.contains { step in
                if case .tool(_, _, _, _, _, false, let detail) = step { detail?.unanswered == true } else { false }
            }
        }
    }

}
