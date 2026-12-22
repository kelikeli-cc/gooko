import Foundation

public struct NestedToolCall: Sendable, Equatable {
    public enum Status: String, Sendable, Equatable {
        case ok
        case error
        case unfinished
    }

    public let name: String
    public let summary: String?
    public let status: Status
    public let durationMs: Int?
    public let error: String?

    public var isError: Bool { status == .error }

    public init(
        name: String, summary: String? = nil, status: Status = .ok, durationMs: Int? = nil, error: String? = nil
    ) {
        self.name = name
        self.summary = summary
        self.status = status
        self.durationMs = durationMs
        self.error = error
    }

    public init(name: String, summary: String? = nil, isError: Bool, durationMs: Int? = nil, error: String? = nil) {
        self.init(name: name, summary: summary, status: isError ? .error : .ok, durationMs: durationMs, error: error)
    }

    public init(from projected: ProjectedNestedCall) {
        let summary: String? =
            if let s = projected.summary, !s.isEmpty {
                s
            } else if let bytes = projected.argumentsBytes {
                "(\(bytes) B)"
            } else {
                nil
            }
        let status: Status =
            switch projected.status {
            case "error": .error
            case "unfinished": .unfinished
            default: .ok
            }
        self.init(
            name: projected.name,
            summary: summary,
            status: status,
            durationMs: projected.durationMs,
            error: projected.error
        )
    }
}

public struct ToolStepDetail: Sendable, Equatable {
    public let label: ToolStepLabel
    public let input: String
    public let tail: String?
    /// When a running tool started, in milliseconds since 1970.
    public let startedAt: Double?
    /// Completed tool duration in milliseconds when timestamps are available.
    public let durationMs: Int?
    /// The thinking block that led to this tool call (folded into its row, matching Desktop `foldThoughts`).
    public let thought: String?
    /// How long the thoughts right before this call took (`assistant.thinkingMs`): said with `thought` once it is folded here.
    public let thoughtMs: Int?
    /// What the call changed for good (`tool_result.receipt`): a turn shows its receipts under it.
    public let receipt: ToolReceipt?
    /// True when a stored toolCall has no matching toolResult (cut off by restart/crash).
    public let unanswered: Bool
    /// True when the tool itself was aborted (e.g., cancelled parallel subagent).
    public let interrupted: Bool
    /// Calls made inside this tool (codemode `nestedCalls` or subagent `details.toolCalls`).
    public let nestedCalls: [NestedToolCall]
    /// False when the host truncated a codemode call trace (`nestedCalls.complete == false`).
    public let nestedCallsComplete: Bool

    public init(
        label: ToolStepLabel,
        input: String,
        tail: String? = nil,
        startedAt: Double? = nil,
        durationMs: Int? = nil,
        thought: String? = nil,
        thoughtMs: Int? = nil,
        receipt: ToolReceipt? = nil,
        unanswered: Bool = false,
        interrupted: Bool = false,
        nestedCalls: [NestedToolCall] = [],
        nestedCallsComplete: Bool = true
    ) {
        self.label = label
        self.input = input
        self.tail = tail
        self.startedAt = startedAt
        self.durationMs = durationMs
        self.thought = thought
        self.thoughtMs = thoughtMs
        self.receipt = receipt
        self.unanswered = unanswered
        self.interrupted = interrupted
        self.nestedCalls = nestedCalls
        self.nestedCallsComplete = nestedCallsComplete
    }

    public func withThought(_ thought: String) -> ToolStepDetail {
        ToolStepDetail(
            label: label,
            input: input,
            tail: tail,
            startedAt: startedAt,
            durationMs: durationMs,
            thought: thought,
            thoughtMs: thoughtMs,
            receipt: receipt,
            unanswered: unanswered,
            interrupted: interrupted,
            nestedCalls: nestedCalls,
            nestedCallsComplete: nestedCallsComplete
        )
    }

    /// The same step, broken off by a stop instead of failing on its own.
    public func withInterrupted() -> ToolStepDetail {
        ToolStepDetail(
            label: label,
            input: input,
            tail: tail,
            startedAt: startedAt,
            durationMs: durationMs,
            thought: thought,
            thoughtMs: thoughtMs,
            receipt: receipt,
            unanswered: unanswered,
            interrupted: true,
            nestedCalls: nestedCalls,
            nestedCallsComplete: nestedCallsComplete
        )
    }
}

/// What a live process block says about its running tools and thinking, mirroring Desktop (`turnFolding.ts` & `processStatus.ts`).
public enum ProcessLive {
    /// A running tool shows its output under its row only after this long: most commands end sooner and must not flash.
    public static let tailDelayMs: Double = 1_000

    /// The line under a running tool's row: its latest output line, once it has run for a second.
    public static func tailLine(now: Double, startedAt: Double?, isRunning: Bool, tail: String?) -> String? {
        guard isRunning, let startedAt, now - startedAt >= tailDelayMs, let tail else { return nil }
        let line = tail.split(whereSeparator: \.isNewline).last.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        return line.isEmpty ? nil : line
    }

    public static func tailLine(now: Double, step: ProcessStep) -> String? {
        guard case .tool(_, _, _, _, _, let isRunning, let detail) = step else { return nil }
        return tailLine(now: now, startedAt: detail?.startedAt, isRunning: isRunning, tail: detail?.tail)
    }

    /// Ids of the running tools whose output line shows at `now`.
    public static func tailIds(now: Double, steps: [ProcessStep]) -> [String] {
        steps.compactMap { tailLine(now: now, step: $0) == nil ? nil : $0.id }
    }

    /// When the next running tool reaches the delay, if any has not yet.
    public static func nextTailAt(now: Double, steps: [ProcessStep]) -> Double? {
        steps.compactMap { step -> Double? in
            guard case .tool(_, _, _, _, _, true, let detail) = step, let startedAt = detail?.startedAt,
                now - startedAt < tailDelayMs
            else { return nil }
            return startedAt + tailDelayMs
        }.min()
    }

    /// Joins back-to-back thoughts and folds each finished thought into the tool call it led to (`detail.thought`),
    /// so the timeline reads as actions ("Read → Edit → Run") instead of "thought, step, thought, step".
    /// Matches Desktop `foldThoughts` (`apps/desktop/src/turnFolding.ts`).
    public static func foldThoughts(_ steps: [ProcessStep]) -> [ProcessStep] {
        var joined: [ProcessStep] = []
        for step in steps {
            if case .thinking(let id, let text) = step,
                case .thinking(_, let prevText) = joined.last
            {
                let merged = [
                    prevText.trimmingCharacters(in: .whitespacesAndNewlines),
                    text.trimmingCharacters(in: .whitespacesAndNewlines),
                ]
                .filter { !$0.isEmpty }
                .joined(separator: "\n\n")
                joined[joined.count - 1] = .thinking(id: id, text: merged)
            } else {
                joined.append(step)
            }
        }
        var out: [ProcessStep] = []
        var idx = 0
        while idx < joined.count {
            let current = joined[idx]
            if idx + 1 < joined.count,
                case .thinking(_, let thoughtText) = current,
                case .tool(let id, let name, let summary, let isError, let output, let isRunning, let detail) = joined[
                    idx + 1]
            {
                let trimmed = thoughtText.trimmingCharacters(in: .whitespacesAndNewlines)
                let baseDetail =
                    detail ?? ToolStepDetail(label: .unlabeled(name), input: "")
                let mergedDetail = trimmed.isEmpty ? baseDetail : baseDetail.withThought(trimmed)
                out.append(
                    .tool(
                        id: id, name: name, summary: summary, isError: isError, output: output, isRunning: isRunning,
                        detail: mergedDetail))
                idx += 2
                continue
            }
            out.append(current)
            idx += 1
        }
        return out
    }

    /// The line under an open live block: what the turn is thinking or working on.
    /// Matches Desktop `processStatus` (`apps/desktop/src/processStatus.ts`):
    /// - When a trailing thought is actively streaming, waits for its heading or first complete sentence (`whole: true`)
    ///   instead of flashing half-typed fragments; returns `L10n.t("process.thinking")` while waiting.
    /// - While tools run (or just finished before the next message), shows the heading of the thought that led to them.
    public static func statusLine(
        live: Bool, steps: [ProcessStep], shownThoughts: Set<String> = [], indicator: Bool = false, lead: String? = nil
    ) -> String? {
        guard !indicator else { return nil }
        // Live trailing thinking block: shown exclusively on this status line, never as a truncated timeline row.
        if live, case .thinking(_, let text) = steps.last {
            if shownThoughts.contains(text) { return nil }
            let line = thoughtLine(text, max: 80, whole: true)
            return line.isEmpty ? L10n.t("process.thinking") : line
        }
        let isTool: (ProcessStep, Bool?) -> Bool = { step, running in
            if case .tool(_, _, _, _, _, let isRunning, _) = step {
                running == nil || running == isRunning
            } else {
                false
            }
        }
        guard
            let at = steps.lastIndex(where: { isTool($0, true) })
                ?? (live && steps.last.map { isTool($0, nil) } == true ? steps.count - 1 : nil)
        else { return nil }
        for step in steps[...at].reversed() {
            switch step {
            case .tool(_, _, _, _, _, _, let detail):
                if let thought = detail?.thought, !thought.isEmpty {
                    let line = thoughtLine(thought)
                    return line.isEmpty || shownThoughts.contains(thought) ? nil : line
                }
            case .narration:
                return nil
            case .thinking(_, let text):
                let line = thoughtLine(text)
                return line.isEmpty || shownThoughts.contains(text) ? nil : line
            }
        }
        return lead.map { thoughtLine($0) }.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The thought a turn's stored part ends on: its last block's latest thought, with only tools after it.
    public static func leadThought(_ segments: [TurnSegment], expanded: Set<String> = []) -> String? {
        guard case .process(let id, let steps) = segments.last, !expanded.contains("proc:\(id)") else { return nil }
        for step in steps.reversed() {
            switch step {
            case .tool(_, _, _, _, _, _, let detail):
                if let thought = detail?.thought, !thought.isEmpty { return thought }
            case .narration:
                return nil
            case .thinking(_, let text):
                return text
            }
        }
        return nil
    }

    /// Whether the line's slot is laid out under the steps: while the turn is live and its block open, from the first
    /// thought on (`lead`: the one its stored part ends on). All the line says comes from a thought, so steps without
    /// one leave no empty line; once there is one the slot stays, so the conversation grows by it once and never moves
    /// as its words change. Matches Desktop `statusSlot`.
    public static func hasStatusSlot(live: Bool, open: Bool, steps: [ProcessStep], lead: String? = nil) -> Bool {
        guard live, open else { return false }
        return lead != nil
            || steps.contains { step in
                switch step {
                case .thinking: true
                case .tool(_, _, _, _, _, _, let detail): detail?.thought?.isEmpty == false
                case .narration: false
                }
            }
    }

    /// The heading of a thought folded onto its call: "Thought for 5s" once it took a second (Desktop `thoughtLabel`).
    public static func thoughtTitle(_ ms: Int?) -> String {
        guard let ms, ms >= 1000 else { return L10n.t("process.thought") }
        return L10n.t("process.thoughtFor", MessageParser.formatTurnDuration(ms))
    }

    /// Compact single-step duration (`1.4s` under 60s, else `1m 12s` / `1 分 12 秒`), matching Desktop `TurnProcess`.
    public static func formatStepDuration(_ ms: Int) -> String {
        if ms < 60_000 {
            return String(format: "%.1fs", Double(ms) / 1000.0)
        }
        return MessageParser.formatTurnDuration(ms)
    }

    private static let thoughtHeadingRegex = try? NSRegularExpression(
        pattern: #"^\s*\*\*([^*\r\n]+)\*\*[ \t]*\r?(?:\n|$)"#)
    private static let thoughtLinkRegex = try? NSRegularExpression(pattern: #"!?\[([^\]]*)\]\([^)]*\)"#)
    private static let thoughtPrefixRegex = try? NSRegularExpression(
        pattern: #"(?m)^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+"#)
    private static let thoughtMarkupRegex = try? NSRegularExpression(pattern: #"`+|\*\*|~~"#)
    private static let thoughtWhitespaceRegex = try? NSRegularExpression(pattern: #"\s+"#)
    private static let thoughtSentenceEndRegex = try? NSRegularExpression(
        pattern: #"[.?!]["'”’)]?(?=\s)|[。！？]["'”’）」』]?"#)

    /// One line for a thought: its heading when it opens with one (`**Checking the layout**`), else its first sentence,
    /// without Markdown. When `whole` is true (streaming thought), returns empty until the heading or first sentence
    /// completes so half-typed words never flash. Matches Desktop `thoughtLine`.
    public static func thoughtLine(_ text: String, max: Int = 80, whole: Bool = false) -> String {
        func replace(_ regex: NSRegularExpression?, _ template: String, in string: String) -> String {
            guard let regex else { return string }
            return regex.stringByReplacingMatches(
                in: string, range: NSRange(string.startIndex..., in: string), withTemplate: template)
        }
        let wholeRange = NSRange(text.startIndex..., in: text)
        let heading = thoughtHeadingRegex?
            .firstMatch(in: text, range: wholeRange)
            .flatMap { Range($0.range(at: 1), in: text) }
            .map { String(text[$0]) }
        var plain = replace(thoughtLinkRegex, "$1", in: heading ?? text)
        plain = replace(thoughtPrefixRegex, "", in: plain)
        plain = replace(thoughtMarkupRegex, "", in: plain)
        plain = replace(thoughtWhitespaceRegex, " ", in: plain).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !plain.isEmpty else { return "" }
        // CJK sentences end in full-width marks with no space after them.
        let end: Range<String.Index>? =
            heading == nil
            ? thoughtSentenceEndRegex?.firstMatch(in: plain, range: NSRange(plain.startIndex..., in: plain)).flatMap {
                Range($0.range, in: plain)
            }
            : nil
        if whole, heading == nil, end == nil, plain.count < max {
            return ""
        }
        if let end {
            plain = String(plain[..<end.upperBound])
        }
        return plain.count > max ? String(plain.prefix(max - 1)) + "…" : plain
    }
}
