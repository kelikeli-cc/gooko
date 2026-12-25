import CoreText
import ImageIO
import UIKit

// MARK: - Rows

/// One row of the chat list, built on the main thread from the view model (cheap) and laid out off it.
struct ChatRow: Sendable, Equatable {
    enum Kind: Sendable, Equatable {
        case user(
            text: String, files: [FileObject], answers: [AnsweredItem], sender: QueuedSender? = nil,
            quote: MessageQuote? = nil)
        case assistant(
            segments: [TurnSegment],
            toolImages: [AssistantToolImage],
            stop: EntryStop?,
            files: [String: FileObject],
            streaming: Bool,
            durationMs: Int? = nil,
            folded: Bool = false,
            triggers: [SystemTriggerItem] = []
        )
        /// `tag`: after the line, e.g. "Gooko 未读" for notes not read yet.
        case notice(
            title: String, preview: String, body: String, time: String? = nil, count: Int = 1, tag: String? = nil)
        case trigger(SystemTriggerItem)
        case runResultCards(cards: [RunResultCardItem], rest: RunResultCardsRest? = nil, time: String? = nil)
        case compaction(summary: String, time: String? = nil)
        case routineResult(title: String, body: String)
        /// Generating, before the first token (or organizing conversation memory).
        case thinking(label: String = L10n.t("chat.row.thinking"), detail: String? = nil)
    }

    let id: String
    let kind: Kind
    /// Space between this row and the older one above it.
    let gapAbove: CGFloat
    /// Wall-clock timestamp in milliseconds (drives the floating glass date pill while scrolling).
    var timestampMs: Double? = nil

    /// Computed lazily only when opening the context menu instead of on every 55ms streaming tick across all rows.
    var copyableText: String? {
        switch kind {
        case .user(let text, _, let answers, _, _):
            if !answers.isEmpty {
                return ChatMarkdown.copyable(Self.formatCopyableAnswers(answers))
            }
            return text.isEmpty ? nil : ChatMarkdown.copyable(text)
        case .assistant(let segments, _, _, let files, _, _, _, _):
            let texts = segments.compactMap { segment -> String? in
                if case .text(_, let markdown) = segment { return GookoURI.humanize(markdown, files: files) }
                return nil
            }
            if !texts.isEmpty {
                let joined = texts.joined(separator: "\n\n")
                return joined.isEmpty ? nil : ChatMarkdown.copyable(joined)
            }
            // Folded turns without trailing `.text` keep intermediate `.narration` steps copyable.
            let narrations = segments.flatMap { segment -> [String] in
                guard case .process(_, let steps) = segment else { return [] }
                return steps.compactMap {
                    if case .narration(_, let text) = $0 { GookoURI.humanize(text, files: files) } else { nil }
                }
            }
            let joined = narrations.joined(separator: "\n\n")
            if !joined.isEmpty { return ChatMarkdown.copyable(joined) }
            if !decisionAnswers.isEmpty {
                return ChatMarkdown.copyable(Self.formatCopyableAnswers(decisionAnswers))
            }
            return nil
        case .notice(_, _, let body, _, _, _):
            return body
        case .trigger(let trigger):
            return trigger.body.isEmpty ? trigger.title : trigger.body
        case .runResultCards(let cards, let rest, _):
            let parts =
                cards.map { GookoURI.humanize($0.reply, files: $0.files) }.filter { !$0.isEmpty }
                + (rest.map { [$0.body] } ?? [])
            return parts.isEmpty ? nil : parts.joined(separator: "\n\n")
        case .compaction(let summary, _):
            return summary.isEmpty ? nil : summary
        case .routineResult(_, let body):
            return body
        case .thinking(_, let detail):
            return detail
        }
    }
    /// The latest finished turn's "需要你：…" line.
    var ownerTodo: String? = nil
    /// The quick replies the latest finished turn offers under that line (`Dock.next`).
    var quickReplies: DockNext? = nil
    /// Structured `ask_user` answers merged from the user's immediately following card submission.
    var decisionAnswers: [AnsweredItem] = []
    /// DisplayItem IDs absorbed into this row (used to resolve search jumps cleanly).
    var absorbedIds: [String] = []
    /// True on the newest settled assistant turn at the latest tail (drives `TurnEndLine` hints and stopped-turn preview).
    var isLatestTurn = false
    /// False while this row's turn still runs (what it writes now may be the row below): what the turn kept for good is
    /// said once, under its answer, when it has settled.
    var settled = true
    /// An earlier reply: the line of its steps is not over it (`ChatRow+Aside.swift`).
    var stepsAside = false
    /// A result the assistant has replied to: a closed card leaves out its preview.
    var answered = false
    /// A compaction label follows this live turn: its process block leaves out the line under its steps.
    var indicatorBelow = false
    /// The live draft's row: its turn's stored part, whose last thought its running tools are for.
    var stored: [TurnSegment] = []
    /// A message the agent does not have yet: what it waits for, under the bubble (the row is drawn faded).
    var pendingNote: String? = nil

    /// Shows images whose box may depend on sizes learned later (`ChatImageSizes`).
    var showsImages: Bool {
        switch kind {
        case .user(_, let files, _, _, _):
            files.contains { $0.isRenderableInlineImage || $0.isVideo }
        case .assistant(let segments, let toolImages, _, _, _, _, _, _):
            !toolImages.isEmpty
                || segments.contains { segment in
                    switch segment {
                    case .text(_, let markdown):
                        markdown.contains("![")
                    case .process(_, let steps):
                        steps.contains { if case .narration(_, let text) = $0 { text.contains("![") } else { false } }
                    }
                }
        case .runResultCards(let cards, let rest, _):
            cards.contains { !$0.galleryIds.isEmpty || !$0.files.isEmpty || $0.reply.contains("![") }
                || (rest?.body.contains("![") ?? false)
        case .trigger(let trigger):
            trigger.body.contains("![")
        case .routineResult(_, let body), .notice(_, _, let body, _, _, _), .compaction(let body, _):
            body.contains("![")
        case .thinking:
            false
        }
    }

    /// Steps of the turn still being written: the only ones with running tools.
    var liveSteps: [ProcessStep] {
        guard case .assistant(let segments, _, _, _, true, _, _, _) = kind else { return [] }
        return segments.flatMap { segment -> [ProcessStep] in
            if case .process(_, let steps) = segment { steps } else { [] }
        }
    }

    /// Keys of the parts of this row that can be expanded (see `ChatHistoryController.expanded`).
    var expansionKeys: [String] {
        switch kind {
        case .user: return ["user:\(id)"]
        case .notice: return ["notice:\(id)"]
        case .trigger: return ["notice:\(id)"]
        case .runResultCards(let cards, let rest, _):
            var keys = cards.indices.map { "card:\(id):\($0)" }
            if rest != nil { keys.append("notice:\(id):rest") }
            return keys
        case .compaction: return ["compaction:\(id)"]
        case .routineResult: return []
        case .thinking: return []
        case .assistant(let segments, _, let stop, _, _, _, _, let triggers):
            let hasError: Bool = if case .error = stop { true } else { false }
            var keys: [String] = (hasError ? ["err:\(id)"] : []) + [asideKey]
            if !triggers.isEmpty, !segments.contains(where: { if case .process = $0 { true } else { false } }) {
                keys.append("proc:triggers:\(id)")
            }
            for segment in segments {
                if case .process(let segmentId, let steps) = segment {
                    keys.append("proc:\(segmentId)")
                    for step in steps {
                        switch step {
                        case .tool(let toolId, _, _, _, _, _, _): keys += ["tool:\(toolId)", "tool:in:\(toolId)"]
                        case .thinking(let thinkId, _): keys.append("thought:\(thinkId)")
                        case .narration: break
                        }
                    }
                }
            }
            return keys
        }
    }

    static func rows(
        items: [DisplayItem],
        draft: [TurnSegment],
        isGenerating: Bool,
        isCompacting: Bool = false,
        compactionReason: String? = nil,
        retry: RetryStatus? = nil,
        atLatest: Bool = true,
        pendingNotes: [PendingNoteSummary] = [],
        assistantName: String? = "Gooko",
        sending: [SendingMessage] = [],
        next: DockNext? = nil,
        /// A reply of `next` was tapped: its buttons go, and the to-do line does not come back in their place.
        replySent: Bool = false,
        /// The running turn waits on its `ask_user` card: its steps rest, and the live line says it waits on the person.
        waitingForAnswer: Bool = false
    ) -> [ChatRow] {
        var rows: [ChatRow] = []
        let includeSending =
            !sending.isEmpty && atLatest
            && (draft.isEmpty
                || Self.hasInFlightDecisionAnswer(sending, atLatest: atLatest, isCompacting: isCompacting))
        let items = includeSending ? items + sending.map(\.item) : items
        // The draft continues the turn the list ends on: its steps join that turn's timeline, which stays open while
        // it runs (Desktop draws the stored turn and its draft as one). What follows those steps stays the draft's row.
        var liveStored: [TurnSegment]?
        var draft = draft
        if isGenerating, sending.isEmpty, case .assistant(_, let segments, _, _, _, _, _, _, _) = items.last {
            let live = liveTurn(segments, draft: draft)
            liveStored = live.stored
            draft = live.draft
        }
        // The owner's to-do shows under the newest turn only: the last item that is not a notice, when nothing newer is
        // beyond this window and nothing runs.
        let todoIndex =
            atLatest && !isGenerating
            ? items.lastIndex {
                switch $0 {
                case .notice, .compaction, .trigger, .runResultCards: return false
                default: return true
                }
            } : nil
        let linked = Self.linkDecisionAnswers(items)
        let hasLiveTurn = !draft.isEmpty || (isGenerating && sending.isEmpty && (!isCompacting || retry != nil))
        let triggerLinks = Self.linkSystemTriggers(items, hasLiveDraft: hasLiveTurn)
        var previousRendered: DisplayItem?
        var previousHadDecisionReceipt = false
        for (index, item) in items.enumerated() {
            if linked.absorbedUserIndices.contains(index) || triggerLinks.absorbedIndices.contains(index) { continue }
            let mergedAnswers = linked.answersByAssistantIndex[index] ?? []
            let mergedTriggers = triggerLinks.triggersByAssistantIndex[index] ?? []
            if Self.isHiddenPendingAskTurn(item, hasMergedAnswers: !mergedAnswers.isEmpty) { continue }
            let gap =
                previousRendered.map {
                    previousHadDecisionReceipt && { if case .assistant = item { true } else { false } }()
                        ? 16 : gapAbove(item, previous: $0)
                } ?? 0
            previousRendered = item
            previousHadDecisionReceipt = !mergedAnswers.isEmpty
            switch item {
            case .user(let id, let text, let files, let answers, let sender, let timestampMs, let quote):
                rows.append(
                    ChatRow(
                        id: id,
                        kind: .user(text: text, files: files, answers: answers, sender: sender, quote: quote),
                        gapAbove: gap, timestampMs: timestampMs))
            case .assistant(
                let id, let segments, let toolImages, let stop, let files, let durationMs, let todo,
                let timestampMs, _):
                let isLiveTrailingTurn = isGenerating && sending.isEmpty && index == items.count - 1
                let foldedResult =
                    isLiveTrailingTurn
                    ? (segments: liveStored ?? segments, folded: false) : MessageParser.foldFinishedSegments(segments)
                let absorbed = (linked.absorbedIdsByAssistantIndex[index] ?? []) + mergedTriggers.map(\.id)
                rows.append(
                    ChatRow(
                        id: id,
                        kind: .assistant(
                            segments: foldedResult.segments,
                            toolImages: toolImages,
                            stop: stop,
                            files: files,
                            streaming: isLiveTrailingTurn && draft.isEmpty && retry == nil && !waitingForAnswer,
                            durationMs: isLiveTrailingTurn ? nil : durationMs,
                            folded: foldedResult.folded,
                            triggers: mergedTriggers
                        ),
                        gapAbove: gap,
                        timestampMs: timestampMs,
                        // Replies stand in for the to-do line, also once one was tapped and the turn moves on.
                        ownerTodo: index == todoIndex && next == nil ? todo : nil,
                        quickReplies: index == todoIndex && !replySent ? next : nil,
                        decisionAnswers: mergedAnswers,
                        absorbedIds: absorbed,
                        isLatestTurn: index == todoIndex,
                        settled: !isLiveTrailingTurn
                    ))
            case .notice(let id, let title, let preview, let body, let time, let count):
                rows.append(
                    ChatRow(
                        id: id, kind: .notice(title: title, preview: preview, body: body, time: time, count: count),
                        gapAbove: gap))
            case .trigger(let id, let trigger):
                rows.append(ChatRow(id: id, kind: .trigger(trigger), gapAbove: gap))
            case .runResultCards(let id, let cards, let rest, let time):
                rows.append(
                    ChatRow(id: id, kind: .runResultCards(cards: cards, rest: rest, time: time), gapAbove: gap))
            case .compaction(let id, let summary, let time):
                rows.append(ChatRow(id: id, kind: .compaction(summary: summary, time: time), gapAbove: gap))
            case .routineResult(let id, let title, let body):
                rows.append(ChatRow(id: id, kind: .routineResult(title: title, body: body), gapAbove: gap))
            }
        }
        let draftGap: CGFloat =
            previousHadDecisionReceipt ? 16 : Self.draftGap(after: previousRendered, draft: draft)
        if !draft.isEmpty {
            rows.append(
                ChatRow(
                    id: "live-draft",
                    kind: .assistant(
                        segments: draft, toolImages: [], stop: nil, files: [:], streaming: true,
                        durationMs: nil, folded: false, triggers: triggerLinks.liveTriggers),
                    gapAbove: draftGap
                ))
            if isGenerating, sending.isEmpty, case .assistant(_, let stored, _, _, _, _, _, _, _) = items.last {
                rows[rows.count - 1].stored = stored.suffix(1)
            }
        } else if isCompacting && retry == nil {
            let label =
                compactionReason == "overflow" ? L10n.t("chat.row.compactingOverflow") : L10n.t("chat.row.compacting")
            if !rows.isEmpty { rows[rows.count - 1].indicatorBelow = true }
            rows.append(ChatRow(id: "live-compacting", kind: .thinking(label: label), gapAbove: draftGap))
        } else if isGenerating && retry == nil {
            let trailingAlreadyStreaming: Bool = {
                guard case .assistant(let segments, _, _, _, true, _, _, _) = rows.last?.kind,
                    case .process = segments.last
                else { return false }
                return true
            }()
            if !trailingAlreadyStreaming {
                let liveLabel: String =
                    waitingForAnswer
                    ? L10n.t("chat.row.waitingForAnswer")
                    : triggerLinks.liveTriggers.last.map { "\($0.turnNamed) · \(L10n.t("chat.row.thinking"))" }
                        ?? L10n.t("chat.row.thinking")
                rows.append(ChatRow(id: "live-thinking", kind: .thinking(label: liveLabel), gapAbove: draftGap))
            }
        }
        if atLatest, let retry {
            let delay = max(1, Int((retry.delayMs / 1000).rounded()))
            let label = L10n.t("chat.row.retrying", retry.attempt, retry.maxAttempts, delay)
            rows.append(
                ChatRow(
                    id: "live-retrying", kind: .thinking(label: label, detail: retry.errorMessage),
                    gapAbove: draft.isEmpty ? draftGap : 6))
        }
        if atLatest, let notes = PendingNotesRow.row(pendingNotes, assistantName: assistantName) { rows.append(notes) }
        Self.putAside(&rows)
        return rows
    }
}

// MARK: - Nodes

/// What a tap on a node does.
enum ChatAction: Sendable, Hashable {
    case toggle(String)
    case continueAfterError
    case copy(String)
    case openImage(ChatImageSource)
    case openFile(HostFile)
    case openConversation(String)
    /// A quick reply under the latest turn (`Dock.next`): sends `label` as the owner's message naming `callId`.
    case quickReply(callId: String, label: String)
    /// Goes back to the passage a message replies to.
    case openQuote(seq: Int)
}

struct ChatImageNode: Sendable {
    let source: ChatImageSource
    let alt: String
    let maxPixelSize: CGFloat
    /// Fill the frame (square thumbnails) or fit inside it.
    let fill: Bool
    /// A video's poster: a tap plays the video, and it stays out of the image gallery.
    var video: ChatVideoInfo? = nil
}

struct ChatCodeNode: @unchecked Sendable {
    let language: String
    let code: String
    let text: ChatTextLayout
    let headerHeight: CGFloat
    static let padding: CGFloat = 12

    static func headerHeight(for palette: ChatPalette) -> CGFloat {
        max(30, ceil(palette.typography.captionMedium.lineHeight) + 14)
    }
}

/// A laid-out table; immutable (and a class, so its bitmap can be cached by identity).
final class ChatTableNode: ChatDrawable, @unchecked Sendable {
    let cells: [[ChatTextLayout]]
    let columnWidths: [CGFloat]
    let rowHeights: [CGFloat]
    let palette: ChatPalette
    let size: CGSize
    let overflow: CGFloat = 0
    static let cellPadding = CGSize(width: 10, height: 8)

    init(cells: [[ChatTextLayout]], columnWidths: [CGFloat], rowHeights: [CGFloat], palette: ChatPalette) {
        self.cells = cells
        self.columnWidths = columnWidths
        self.rowHeights = rowHeights
        self.palette = palette
        self.size = CGSize(width: columnWidths.reduce(0, +), height: rowHeights.reduce(0, +))
    }

    /// Background, header, stripes, cell text and hairlines, in UIKit coordinates. Any thread. With `clip` (a tile),
    /// only the rows and columns that intersect it are drawn.
    func draw(in ctx: CGContext, clip: CGRect?) {
        let area = clip ?? CGRect(origin: .zero, size: size)
        ctx.setFillColor(palette.background)
        ctx.fill(area.intersection(CGRect(origin: .zero, size: size)))
        var y: CGFloat = 0
        for (row, height) in rowHeights.enumerated() {
            defer { y += height }
            guard y + height >= area.minY else { continue }
            if y > area.maxY { break }
            if row == 0 || row.isMultiple(of: 2) {
                ctx.setFillColor(row == 0 ? palette.tableHeader : palette.tableStripe)
                ctx.fill(CGRect(x: area.minX, y: y, width: area.width, height: height))
            }
            var x: CGFloat = 0
            for (column, width) in columnWidths.enumerated() {
                defer { x += width }
                guard x + width >= area.minX, x <= area.maxX else { continue }
                ctx.saveGState()
                ctx.translateBy(x: x + Self.cellPadding.width, y: y + Self.cellPadding.height)
                cells[row][column].draw(in: ctx)
                ctx.restoreGState()
            }
        }
        ctx.setFillColor(palette.separator)
        y = 0
        for height in rowHeights.dropLast() {
            y += height
            if y >= area.minY - 1, y <= area.maxY + 1 {
                ctx.fill(CGRect(x: area.minX, y: y - 0.25, width: area.width, height: 0.5))
            }
        }
        var x: CGFloat = 0
        for width in columnWidths.dropLast() {
            x += width
            if x >= area.minX - 1, x <= area.maxX + 1 {
                ctx.fill(CGRect(x: x - 0.25, y: area.minY, width: 0.5, height: area.height))
            }
        }
    }

    /// Hit-tests a point in table coordinates against every cell's link rects and returns highlight rects in table coordinates.
    func linkHit(at point: CGPoint) -> (url: URL, highlightRects: [CGRect])? {
        var y: CGFloat = 0
        for (row, height) in rowHeights.enumerated() {
            defer { y += height }
            guard point.y >= y - 4, point.y <= y + height + 4 else { continue }
            var x: CGFloat = 0
            for (column, width) in columnWidths.enumerated() {
                defer { x += width }
                guard point.x >= x - 4, point.x <= x + width + 4 else { continue }
                guard row < cells.count, column < cells[row].count else { continue }
                let origin = CGPoint(x: x + Self.cellPadding.width, y: y + Self.cellPadding.height)
                let local = CGPoint(x: point.x - origin.x, y: point.y - origin.y)
                if let hit = cells[row][column].linkHit(at: local) {
                    let translated = hit.highlightRects.map { $0.offsetBy(dx: origin.x, dy: origin.y) }
                    return (hit.url, translated)
                }
            }
        }
        return nil
    }
}

enum ChatLabelStyle: Sendable {
    case footnoteMediumSecondary
    case footnoteSecondary
    case footnoteItalicSecondary
    case footnoteTertiary
    case footnotePrimary
    case captionSecondary
    case captionTertiary
    case thinkingPlaceholder
    case expandToggle
    case expandToggleOnAssistant
}

enum ChatNode: @unchecked Sendable {
    case fill(CGRect, color: UIColor, radius: CGFloat, stroke: UIColor? = nil)
    case text(CGRect, ChatTextLayout)
    case symbol(CGRect, name: String, size: CGFloat, weight: UIImage.SymbolWeight, color: UIColor)
    /// The mark of a file, drawn at its frame's size.
    case fileMark(CGRect, ChatLinkIcon)
    case spinner(CGRect)
    case code(CGRect, ChatCodeNode)
    case table(CGRect, ChatTableNode)
    case image(CGRect, ChatImageNode)
    /// A horizontally scrolling strip of square thumbnails.
    case imageStrip(CGRect, [ChatImageNode], side: CGFloat)
    /// Text in a box that scrolls both ways (tool output).
    case scrollText(CGRect, ChatTextLayout)
    case button(CGRect, title: String, action: ChatAction, style: ChatButtonStyle)
    case tap(CGRect, ChatAction)
    /// A vertical fade from clear to `color` (the last lines of a collapsed message, over its bubble).
    case fade(CGRect, color: UIColor)
}

/// A row's laid-out content: its height and positioned nodes, in cell coordinates (y down, visual orientation).
final class ChatRowLayout: @unchecked Sendable {
    /// A part of the row with its own text to copy or select (thinking, tool output, a notice), found by long press.
    struct Region {
        let rect: CGRect
        let title: String
        let text: String
    }

    let height: CGFloat
    let nodes: [ChatNode]
    let regions: [Region]
    /// Where the steps opened under an earlier reply start.
    let asideTop: CGFloat?

    init(height: CGFloat, nodes: [ChatNode], regions: [Region] = [], asideTop: CGFloat? = nil) {
        self.asideTop = asideTop
        self.height = height
        self.nodes = nodes
        self.regions = regions
    }
}

// MARK: - Layout engine

/// Everything a row's layout depends on besides the row itself. Rows are laid out again when any of it changes.
struct ChatLayoutContext: Sendable, Equatable {
    let width: CGFloat
    let palette: ChatPalette
    /// Expansion keys that are open, restricted to the row's own keys when used as a cache key.
    let expanded: Set<String>
    /// Live auto-expanded process keys explicitly collapsed by the user.
    let collapsed: Set<String>
    /// Ids of the running tools that show their last output line under their row (`ProcessLive.tailIds`).
    let tails: Set<String>
    /// The names tool rows say for the ids they were given.
    let names: StepNames
    /// Assistants whose `@Name` shows as a chip.
    let mentions: [MentionTarget]
    /// Whole elapsed seconds for an actively working row (`nil` for settled rows).
    let elapsedSec: Int?

    init(
        width: CGFloat, palette: ChatPalette, expanded: Set<String>, collapsed: Set<String> = [],
        tails: Set<String> = [], names: StepNames = StepNames(), mentions: [MentionTarget] = [], elapsedSec: Int? = nil
    ) {
        self.width = width; self.palette = palette; self.expanded = expanded; self.collapsed = collapsed;
        self.tails = tails; self.names = names; self.mentions = mentions; self.elapsedSec = elapsedSec
    }
}

/// Pixel sizes of images seen so far, so a row reserves the right box on its next layout.
final class ChatImageSizes: @unchecked Sendable {
    static let shared = ChatImageSizes()
    private let lock = NSLock()
    private var sizes: [String: CGSize] = [:]
    private var counter = 0

    /// Bumped whenever a new size is learned.
    var version: Int {
        lock.lock()
        defer { lock.unlock() }
        return counter
    }

    func size(for key: String) -> CGSize? {
        lock.lock()
        defer { lock.unlock() }
        return sizes[key]
    }

    /// Returns true when the size was new (rows showing it should be laid out again).
    @discardableResult
    func record(_ size: CGSize, for key: String) -> Bool {
        guard size.width > 0, size.height > 0 else { return false }
        lock.lock()
        defer { lock.unlock() }
        if sizes[key] != nil { return false }
        sizes[key] = size
        counter += 1
        return true
    }
}

enum ChatRowLayoutEngine {
    static func layout(_ row: ChatRow, context: ChatLayoutContext) -> ChatRowLayout {
        var builder = Builder(context: context)
        switch row.kind {
        case .user(let text, let files, let answers, let sender, let quote):
            builder.user(rowId: row.id, text: text, files: files, answers: answers, sender: sender, quote: quote)
            if let note = row.pendingNote { builder.pendingNote(note) }
        case .assistant(
            let segments, let toolImages, let stop, let files, let streaming, let durationMs, let folded,
            let triggers):
            let endedIncomplete = builder.assistant(
                rowId: row.id, segments: segments, toolImages: toolImages, stop: stop,
                files: files, streaming: streaming, settled: row.settled, durationMs: durationMs, folded: folded,
                decisionAnswers: row.decisionAnswers, isLatest: row.isLatestTurn, indicator: row.indicatorBelow,
                lead: ProcessLive.leadThought(row.stored, expanded: context.expanded), triggers: triggers,
                asideKey: row.stepsAside ? row.asideKey : nil)
            // What a settled turn kept for good, above the line that says what the owner has to do. Not while it runs:
            // between two rounds the row is not streaming, and the receipts would show above what is written next.
            if row.settled, !streaming { builder.receipts(TurnReceipts.of(segments)) }
            if !endedIncomplete, let todo = row.ownerTodo { builder.ownerTodo(todo) }
            if !endedIncomplete, let next = row.quickReplies { builder.quickReplies(next) }
        case .notice(let title, let preview, let body, _, let count, let tag):
            builder.notice(rowId: row.id, title: title, preview: preview, body: body, count: count, tag: tag)
        case .trigger(let trigger):
            builder.quietLine(
                key: "notice:\(row.id)", label: trigger.title, body: trigger.body, copyTitle: trigger.title,
                dotColor: trigger.failed ? .tertiaryLabel : nil)
        case .runResultCards(let cards, let rest, _):
            builder.runResultCards(rowId: row.id, cards: cards, rest: rest, answered: row.answered)
        case .compaction(let summary, _):
            builder.compaction(rowId: row.id, summary: summary)
        case .routineResult(let title, let body):
            builder.routineResult(title: title, body: body)
        case .thinking(let label, let detail):
            let resolvedLabel: String = {
                if row.id == "live-thinking", let sec = context.elapsedSec, sec >= 1 {
                    return L10n.t("process.workingFor", MessageParser.formatTurnDuration(sec * 1000))
                }
                return label
            }()
            builder.thinkingPlaceholder(label: resolvedLabel, detail: detail)
        }
        return ChatRowLayout(
            height: ceil(builder.y), nodes: builder.nodes, regions: builder.regions, asideTop: builder.asideTop)
    }

    struct Builder {
        let context: ChatLayoutContext
        var nodes: [ChatNode] = []
        var regions: [ChatRowLayout.Region] = []
        var y: CGFloat = 0
        var asideTop: CGFloat?

        static func measureWidth(_ text: String, font: UIFont) -> CGFloat {
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
            return ceil(CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)))
        }

        var width: CGFloat { context.width }
        var palette: ChatPalette { context.palette }
        var contentLeft: CGFloat { ChatMetrics.sideInset }
        var contentRight: CGFloat { width - ChatMetrics.sideInset }

        init(context: ChatLayoutContext) {
            self.context = context
        }

        func isOpen(_ key: String) -> Bool { context.expanded.contains(key) }

        /// A one-line label as a precomputed text layout (drawn off the main thread like all text), cut with an ellipsis.
        func labelNode(
            _ frame: CGRect, _ string: String, _ style: ChatLabelStyle, truncation: NSLineBreakMode = .byTruncatingTail
        ) -> ChatNode {
            let typo = palette.typography
            let (font, color): (UIFont, CGColor) =
                switch style {
                case .footnoteMediumSecondary: (typo.footnoteMedium, palette.secondaryLabel)
                case .footnoteSecondary: (typo.footnote, palette.secondaryLabel)
                case .footnoteItalicSecondary: (typo.footnoteItalic, palette.secondaryLabel)
                case .footnoteTertiary: (typo.footnote, palette.tertiaryLabel)
                case .footnotePrimary: (typo.footnote, palette.label)
                case .captionSecondary: (typo.caption, palette.secondaryLabel)
                case .captionTertiary: (typo.caption, palette.tertiaryLabel)
                case .thinkingPlaceholder: (typo.secondary, palette.secondaryLabel)
                case .expandToggle:
                    (typo.footnoteSemibold, palette.userBubbleText.copy(alpha: 0.85) ?? palette.userBubbleText)
                case .expandToggleOnAssistant: (typo.footnoteSemibold, palette.label.copy(alpha: 0.85) ?? palette.label)
                }
            let attributed = NSAttributedString(string: string, attributes: [.font: font, .ctForegroundColor: color])
            let layout = ChatTextLayout(
                singleLine: attributed, maxWidth: max(1, frame.width),
                truncation: truncation == .byTruncatingMiddle ? .middle : .end)
            let y = frame.minY + max(0, (frame.height - layout.size.height) / 2)
            return .text(CGRect(x: frame.minX, y: y, width: layout.size.width, height: layout.size.height), layout)
        }

        func style(text: CGColor, streaming: Bool = false) -> ChatMarkdown.Style {
            ChatMarkdown.Style(
                textColor: text, secondaryColor: palette.secondaryLabel, linkColor: palette.link, palette: palette,
                baseFont: palette.typography.body, mentions: context.mentions, streaming: streaming)
        }

        // MARK: User

        mutating func user(
            rowId: String, text: String, files: [FileObject], answers: [AnsweredItem], sender: QueuedSender? = nil,
            quote: MessageQuote? = nil
        ) {
            let maxBubble = contentRight - contentLeft - ChatMetrics.userLeadingInset
            var first = true
            func gap(_ value: CGFloat, _ first: inout Bool) -> CGFloat {
                defer { first = false }; return first ? 0 : value
            }

            if let sender {
                y += gap(4, &first)
                let label = L10n.t("queue.fromSender", sender.name)
                let tw = min(maxBubble - 18, Self.measureWidth(label, font: palette.typography.caption))
                let totalW = 14 + 4 + tw
                let startX = contentRight - totalW
                nodes.append(
                    .symbol(
                        CGRect(x: startX, y: y + 1, width: 14, height: 14), name: "sparkles", size: 10.5,
                        weight: .semibold, color: .secondaryLabel))
                nodes.append(
                    labelNode(CGRect(x: startX + 18, y: y, width: tw + 2, height: 16), label, .captionSecondary))
                y += 16
            }

            if let quote {
                quoteLine(quote)
                first = false
            }

            // SVG (`image/svg+xml`) is excluded from `isRenderableInlineImage` and routes to a tappable file chip below.
            let visualFiles = files.filter { $0.isRenderableInlineImage || $0.isVideo }
            let images: [ChatImageNode] = visualFiles.map { file in
                let video: ChatVideoInfo? =
                    file.isVideo
                    ? ChatVideoInfo(file)
                    : nil
                return ChatImageNode(
                    source: .file(file), alt: file.name, maxPixelSize: 960,
                    fill: visualFiles.count > 1, video: video)
            }
            if images.count == 1 {
                y += gap(6, &first)
                let size = fitted(
                    images[0].source, max: CGSize(width: min(240, maxBubble), height: 240),
                    fallback: CGSize(width: 200, height: 150))
                nodes.append(
                    .image(
                        CGRect(x: contentRight - size.width, y: y, width: size.width, height: size.height), images[0]))
                y += size.height
            } else if images.count > 1 {
                y += gap(6, &first)
                nodes.append(
                    .imageStrip(
                        CGRect(x: contentLeft + ChatMetrics.userLeadingInset, y: y, width: maxBubble, height: 150),
                        images, side: 150))
                y += 150
            }

            y = appendUserFileChips(files: files, maxBubble: maxBubble, startY: y, first: &first, into: &nodes)

            let padding = ChatMetrics.userBubblePadding
            let innerMax = maxBubble - padding.left - padding.right
            if !answers.isEmpty {
                decisionReceipt(answers, hasContentAbove: !first, alignTrailing: true)
                first = false
            } else if !text.isEmpty {
                y += gap(6, &first)
                let isFromAssistant = sender != nil
                let textInk = isFromAssistant ? palette.label : palette.userBubbleText
                let bubbleFill = isFromAssistant ? ChatPalette.assistantBubbleFill : palette.bubbleTone.fill
                let bubbleStroke = isFromAssistant ? ChatPalette.assistantBubbleStroke : palette.bubbleTone.stroke
                let attributed = ChatMarkdown.plain(text, style: style(text: textInk))
                let expanded = isOpen("user:\(rowId)")
                // Collapsible only when ten lines really cut it (not by character count, which misjudges both ways).
                let collapsed = ChatTextLayout(attributed, maxWidth: innerMax, maxLines: ChatMetrics.collapsedUserLines)
                let long = collapsed.isTruncated
                let layout = long && expanded ? ChatTextLayout(attributed, maxWidth: innerMax) : collapsed
                let font = palette.typography.footnoteSemibold
                let chipHeight = max(26, ceil(font.lineHeight) + 10)
                let toggleHeight: CGFloat = long ? chipHeight + 10 : 0
                let innerWidth = long ? innerMax : layout.size.width
                let bubble = CGRect(
                    x: contentRight - innerWidth - padding.left - padding.right,
                    y: y,
                    width: innerWidth + padding.left + padding.right,
                    height: layout.size.height + toggleHeight + padding.top + padding.bottom
                )
                nodes.append(.fill(bubble, color: bubbleFill, radius: ChatMetrics.bubbleRadius, stroke: bubbleStroke))
                nodes.append(
                    .text(
                        CGRect(
                            origin: CGPoint(x: bubble.minX + padding.left, y: bubble.minY + padding.top),
                            size: layout.size), layout))
                if long {
                    let textFrame = CGRect(
                        origin: CGPoint(x: bubble.minX + padding.left, y: bubble.minY + padding.top), size: layout.size)
                    if !expanded {
                        // The last lines melt into the bubble instead of stopping at a hard edge.
                        nodes.append(
                            .fade(
                                CGRect(x: textFrame.minX, y: textFrame.maxY - 44, width: innerWidth, height: 46),
                                color: bubbleFill))
                    }
                    let title = expanded ? L10n.t("chat.row.collapse") : L10n.t("chat.row.expandAll")
                    let titleWidth = Self.measureWidth(title, font: font)
                    let chip = CGRect(
                        x: textFrame.minX, y: textFrame.maxY + 8, width: 12 + titleWidth + 4 + 12 + 10,
                        height: chipHeight)
                    // The chip is drawn in the ink of the bubble it sits in: the owner's, or a lighter one from an assistant.
                    let chipInk: UIColor = isFromAssistant ? .label : ChatPalette.userBubbleTextColor
                    nodes.append(
                        .fill(chip, color: chipInk.fading(isFromAssistant ? 0.08 : 0.16), radius: chipHeight / 2))
                    nodes.append(
                        labelNode(
                            CGRect(x: chip.minX + 12, y: chip.minY, width: titleWidth + 2, height: chip.height), title,
                            isFromAssistant ? .expandToggleOnAssistant : .expandToggle))
                    nodes.append(
                        .symbol(
                            CGRect(
                                x: chip.minX + 12 + titleWidth + 4, y: chip.minY + (chip.height - 12) / 2, width: 12,
                                height: 12),
                            name: expanded ? "chevron.up" : "chevron.down", size: 10, weight: .bold,
                            color: chipInk.fading(0.8)
                        ))
                    // The chip, and the faded lines above it, toggle.
                    let target =
                        expanded
                        ? chip.insetBy(dx: -8, dy: -8)
                        : CGRect(
                            x: textFrame.minX, y: textFrame.maxY - 44, width: innerWidth,
                            height: chip.maxY + 8 - (textFrame.maxY - 44))
                    nodes.append(.tap(target, .toggle("user:\(rowId)")))
                }
                y = bubble.maxY
            }
        }

        // MARK: Assistant

        @discardableResult
        mutating func assistant(
            rowId: String,
            segments: [TurnSegment],
            toolImages: [AssistantToolImage],
            stop: EntryStop?,
            files: [String: FileObject],
            streaming: Bool,
            settled: Bool,
            durationMs: Int?,
            folded: Bool,
            decisionAnswers: [AnsweredItem] = [],
            isLatest: Bool = false,
            indicator: Bool = false,
            lead: String? = nil,
            triggers: [SystemTriggerItem] = [],
            asideKey: String? = nil
        ) -> Bool {
            let isAborted: Bool = if case .aborted = stop { true } else { false }
            let isTruncated: Bool = if case .length = stop { true } else { false }
            let isError: Bool = if case .error = stop { true } else { false }
            let isLeaked: Bool = if case .aborted(let leaked, _) = stop, leaked != nil { true } else { false }
            let isCut = MessageParser.isCut(segments: segments, stop: stop, streaming: streaming)
            let processCount = segments.reduce(0) { count, seg in if case .process = seg { count + 1 } else { count } }
            let lastProcessIndex = segments.lastIndex { if case .process = $0 { true } else { false } }
            let stopLabels =
                !streaming && !isError && !isLeaked
                ? Self.turnStopLabels(
                    aborted: isAborted, isCut: isCut, truncated: isTruncated, isLatest: isLatest,
                    hasProcess: processCount > 0 || !triggers.isEmpty)
                : (headerSuffix: nil, endLine: nil)
            // Nothing says how what woke it went but its head.
            let answered: Bool = if case .text = segments.last { stop == nil && !isCut } else { false }
            let unanswered = settled && !streaming && !answered
            let imagesBySegment = Self.placeToolImages(toolImages, in: segments)
            let unplaced = toolImages.filter { image in !imagesBySegment.values.contains { $0.contains(image) } }
            var previousWasProcess: Bool? = nil
            var usedDuration = false
            var attachedTriggers = false
            var aside: AsideSteps?
            if !triggers.isEmpty, processCount == 0 {
                process(
                    key: "proc:triggers:\(rowId)", steps: [], files: files, streaming: false,
                    durationMs: nil, folded: true, autoOpen: false, indicator: false, lead: nil, images: [],
                    stoppedSuffix: stopLabels.headerSuffix, triggers: triggers, unanswered: unanswered)
                attachedTriggers = true
                previousWasProcess = true
            }
            for (segIndex, segment) in segments.enumerated() {
                switch segment {
                case .process(let segmentId, let steps):
                    if asideKey != nil, !isOpen("proc:\(segmentId)") {
                        aside = (steps, imagesBySegment[segmentId] ?? [])
                        continue
                    }
                    if let prev = previousWasProcess {
                        y += ChatRow.intraTurnSegmentGap(previousWasProcess: prev, nextIsProcess: true)
                    }
                    let isLastSeg = segIndex == segments.count - 1
                    let isActiveSeg = streaming && isLastSeg
                    let showDuration = !streaming && !usedDuration && (folded || processCount == 1) ? durationMs : nil
                    usedDuration = true
                    let suffix = segIndex == lastProcessIndex ? stopLabels.headerSuffix : nil
                    let autoOpen = isLastSeg && !steps.isEmpty && (streaming || (isLatest && (isAborted || isCut)))
                    let images = imagesBySegment[segmentId] ?? []
                    let segTriggers = attachedTriggers ? [] : triggers
                    attachedTriggers = true
                    // A folded turn keeps them inside its timeline; a single round shows them under its steps.
                    process(
                        key: "proc:\(segmentId)", steps: steps, files: files, streaming: isActiveSeg,
                        durationMs: showDuration, folded: folded, autoOpen: autoOpen,
                        indicator: indicator || stop != nil || isCut,
                        lead: segIndex == 0 ? lead : nil, images: folded ? images : [], stoppedSuffix: suffix,
                        triggers: segTriggers, unanswered: unanswered)
                    if !folded, !images.isEmpty {
                        y += 6
                        y += toolImageNodes(
                            images, at: CGPoint(x: contentLeft, y: y), width: contentRight - contentLeft, into: &nodes)
                    }
                    previousWasProcess = true
                case .text(_, let markdown):
                    if let prev = previousWasProcess {
                        y += ChatRow.intraTurnSegmentGap(previousWasProcess: prev, nextIsProcess: false)
                    }
                    proseBlock(markdown, files: files, streaming: streaming)
                    previousWasProcess = false
                }
            }

            asideSteps(aside, key: asideKey, files: files, durationMs: durationMs, folded: folded)
            // Pictures go with the steps of the call that returned them; any other (no step shows its call) under the turn.
            if !unplaced.isEmpty {
                y += 8
                y += toolImageNodes(
                    unplaced, at: CGPoint(x: contentLeft, y: y), width: contentRight - contentLeft, into: &nodes)
            }

            if !decisionAnswers.isEmpty {
                decisionReceipt(decisionAnswers, hasContentAbove: y > 0)
            }

            if isLeaked {
                turnEndLine(
                    L10n.t(isLatest ? "chat.row.leakedToolCallResume" : "chat.row.leakedToolCall"),
                    dotColor: Palette.dotWait)
            } else if case .error(let errorKind, let message, let raw) = stop {
                y += 8
                let plain = ModelErrorText.describe(kind: errorKind, message: message)
                let rawTrimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                let hasRawDetails = !rawTrimmed.isEmpty && plain != rawTrimmed
                let copyableError = rawTrimmed.isEmpty ? plain : rawTrimmed
                let errKey = "err:\(rowId)"
                let errOpen = hasRawDetails && isOpen(errKey)
                let buttonTitle = L10n.t("common.continue")
                let buttonFont = palette.typography.footnoteSemibold
                let buttonHeight = max(30, ceil(buttonFont.lineHeight) + 12)
                let buttonWidth = max(56, ceil(Self.measureWidth(buttonTitle, font: buttonFont)) + 24)
                let chevronSpace: CGFloat = hasRawDetails ? 16 : 0
                let labelWidth = max(40, contentRight - contentLeft - 4 - buttonWidth - 8 - 15 - chevronSpace)
                let text = ChatTextLayout(
                    ChatMarkdown.label(plain, font: palette.typography.footnote, color: palette.label),
                    maxWidth: labelWidth)
                let rowHeight = max(buttonHeight, text.size.height)
                nodes.append(
                    .fill(
                        CGRect(x: contentLeft, y: y + (rowHeight - 7) / 2, width: 7, height: 7), color: Palette.dotWait,
                        radius: 3.5))
                let textFrame = CGRect(
                    x: contentLeft + 15, y: y + (rowHeight - text.size.height) / 2, width: text.size.width,
                    height: text.size.height)
                nodes.append(.text(textFrame, text))
                regions.append(.init(rect: textFrame, title: L10n.t("chat.row.errorDetail"), text: copyableError))
                if hasRawDetails {
                    nodes.append(
                        .symbol(
                            CGRect(x: textFrame.maxX + 4, y: y + (rowHeight - 12) / 2, width: 12, height: 12),
                            name: errOpen ? "chevron.down" : "chevron.right", size: 9.5, weight: .medium,
                            color: .tertiaryLabel))
                    nodes.append(
                        .tap(
                            CGRect(
                                x: contentLeft, y: y, width: contentRight - contentLeft - buttonWidth - 8,
                                height: rowHeight), .toggle(errKey)))
                }
                nodes.append(
                    .button(
                        CGRect(
                            x: contentRight - buttonWidth, y: y + (rowHeight - buttonHeight) / 2, width: buttonWidth,
                            height: buttonHeight),
                        title: buttonTitle, action: .continueAfterError, style: .standard))
                y += rowHeight
                if errOpen {
                    y += 4
                    let detailWidth = contentRight - (contentLeft + 15)
                    let rawLayout = ChatTextLayout(
                        ChatMarkdown.label(
                            rawTrimmed, font: palette.typography.captionMono, color: palette.secondaryLabel),
                        maxWidth: detailWidth)
                    let rawFrame = CGRect(x: contentLeft + 15, y: y, width: detailWidth, height: rawLayout.size.height)
                    nodes.append(.text(rawFrame, rawLayout))
                    regions.append(.init(rect: rawFrame, title: L10n.t("chat.row.errorDetail"), text: copyableError))
                    y += rawLayout.size.height + 2
                }
            } else if let endMessage = stopLabels.endLine {
                turnEndLine(endMessage, dotColor: Palette.dotWait)
            }
            return stop != nil || isCut
        }

        /// Desktop `TurnEndLine` parity: 7pt status dot + 13pt primary text that wraps cleanly on narrow screens.
        private mutating func turnEndLine(_ message: String, dotColor: UIColor, quiet: Bool = false) {
            y += 8
            let textX = contentLeft + 15
            let textWidth = contentRight - textX
            let layout = ChatTextLayout(
                ChatMarkdown.label(
                    message, font: palette.typography.footnote, color: quiet ? palette.secondaryLabel : palette.label),
                maxWidth: textWidth)
            let lineHeight = ceil(palette.typography.footnote.lineHeight)
            nodes.append(
                .fill(
                    CGRect(x: contentLeft, y: y + (lineHeight - 7) / 2, width: 7, height: 7), color: dotColor,
                    radius: 3.5))
            nodes.append(.text(CGRect(x: textX, y: y, width: textWidth, height: layout.size.height), layout))
            y += max(lineHeight, layout.size.height)
        }

        /// What the turn kept for good (a project note, a skill…), one quiet line each: the desktop's receipts. Not the
        /// memory notes the assistant keeps as it goes: on the phone a line under nearly every turn is noise.
        mutating func receipts(_ receipts: [ToolReceipt]) {
            for receipt in receipts where receipt.kind != .memory {
                turnEndLine(receipt.words(context.names), dotColor: .systemGray3, quiet: true)
            }
        }

        /// What the owner has to do next, under the latest turn (matching Desktop `TurnEndLine`).
        mutating func ownerTodo(_ todo: String) {
            turnEndLine(L10n.t("chat.row.needsYou", todo), dotColor: Palette.dotWait)
        }

        func appendMarkdownBlocks(
            _ blocks: [ChatMarkdownBlock], at origin: CGPoint, width: CGFloat, spacing: CGFloat, rulePad: CGFloat,
            files: [String: FileObject], streaming: Bool = false, imageMaxPixelSize: CGFloat, imageMaxSize: CGSize,
            imageFallbackSize: CGSize,
            showUnknownImageFallback: Bool, into target: inout [ChatNode]
        ) -> CGFloat {
            var cy = origin.y
            for block in blocks {
                let prevY = cy
                if prevY > origin.y { cy += spacing }
                let startY = cy
                switch block {
                case .text(let attributed):
                    let layout = ChatTextLayout(attributed, maxWidth: width, palette: palette)
                    target.append(.text(CGRect(x: origin.x, y: cy, width: width, height: layout.size.height), layout))
                    cy += layout.size.height
                case .code(let language, let code):
                    let paragraph = NSMutableParagraphStyle()
                    paragraph.lineSpacing = 3
                    let attributed = NSAttributedString(
                        string: code.isEmpty ? " " : code,
                        attributes: [
                            .font: palette.typography.codeBlock,
                            .ctForegroundColor: palette.label,
                            .foregroundColor: UIColor(cgColor: palette.label),
                            .paragraphStyle: paragraph,
                        ])
                    let text = ChatTextLayout(attributed, maxWidth: .greatestFiniteMagnitude)
                    let headerH = ChatCodeNode.headerHeight(for: palette)
                    let node = ChatCodeNode(
                        language: (language?.isEmpty == false ? language! : "code"), code: code, text: text,
                        headerHeight: headerH)
                    let height = headerH + 0.5 + ChatCodeNode.padding * 2 + text.size.height
                    target.append(.code(CGRect(x: origin.x, y: cy, width: width, height: height), node))
                    cy += height
                case .table(let rows):
                    let node = table(rows, available: width)
                    target.append(.table(CGRect(x: origin.x, y: cy, width: width, height: node.size.height), node))
                    cy += node.size.height
                case .rule:
                    target.append(
                        .fill(
                            CGRect(x: origin.x, y: cy + rulePad, width: width, height: 1), color: .separator, radius: 0)
                    )
                    cy += rulePad * 2 + 1
                case .image(let alt, let source):
                    cy = appendMarkdownImage(
                        alt: alt, source: source, at: CGPoint(x: origin.x, y: cy), width: width, files: files,
                        streaming: streaming,
                        imageMaxPixelSize: imageMaxPixelSize, imageMaxSize: imageMaxSize,
                        imageFallbackSize: imageFallbackSize,
                        showUnknownImageFallback: showUnknownImageFallback, into: &target
                    )
                case .imageStrip(let items):
                    cy = appendTableImageStrip(
                        items, at: CGPoint(x: origin.x, y: cy), width: width, files: files, streaming: streaming,
                        imageMaxPixelSize: imageMaxPixelSize, into: &target)
                }
                if cy == startY { cy = prevY }
            }
            return cy
        }

        func table(_ rows: [[NSAttributedString]], available: CGFloat) -> ChatTableNode {
            let columns = rows.map(\.count).max() ?? 0
            let pad = ChatTableNode.cellPadding
            var layouts: [[ChatTextLayout]] = []
            var widths = [CGFloat](repeating: 0, count: columns)
            for row in rows {
                var line: [ChatTextLayout] = []
                for column in 0..<columns {
                    let cell = column < row.count ? row[column] : NSAttributedString(string: "")
                    let layout = ChatTextLayout(cell, maxWidth: 220, palette: palette)
                    line.append(layout)
                    widths[column] = max(widths[column], layout.size.width + pad.width * 2)
                }
                layouts.append(line)
            }
            widths = widths.map { max($0, 44) }
            let total = widths.reduce(0, +)
            if total < available, let last = widths.indices.last {
                widths[last] += available - total
            }
            let heights = layouts.map { line in (line.map(\.size.height).max() ?? 0) + pad.height * 2 }
            return ChatTableNode(cells: layouts, columnWidths: widths, rowHeights: heights, palette: palette)
        }

        // MARK: Disclosures (notice; the process timeline is in ChatRowLayout+Process.swift)

        /// Background notes, extension errors, or dream notices: headline already computed from server fields.
        mutating func notice(rowId: String, title: String, preview: String, body: String, count: Int, tag: String?) {
            let parts: [String?] = tag != nil ? [title, tag] : [title, preview]
            let label = parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: L10n.t("tool.pairSeparator"))
            quietLine(key: "notice:\(rowId)", label: label, body: body, copyTitle: title)
        }

        /// Where earlier context was organized into memory, its summary one tap away.
        mutating func compaction(rowId: String, summary: String) {
            let label = L10n.t("chat.row.compacted")
            quietLine(key: "compaction:\(rowId)", label: label, body: summary, copyTitle: label)
        }

        /// What happened around the conversation rather than in it: one quiet line on the left, the details under a thin
        /// rule when opened, out of the way of the replies around it (as on desktop).
        mutating func quietLine(
            key: String, label: String, body: String, copyTitle: String, dotColor: UIColor? = nil
        ) {
            let expandable = !body.isEmpty
            let open = expandable && isOpen(key)
            // The same header as a turn's "已处理 8 秒 ›": the words on the left edge, the chevron after them.
            if expandable {
                disclosureHeader(key: key, icon: nil, title: label, preview: nil, open: open, dotColor: dotColor)
            } else {
                let font = palette.typography.footnoteMedium
                let lineH = ceil(font.lineHeight)
                let height = max(22, lineH + 4)
                var x = contentLeft
                if let dotColor {
                    nodes.append(
                        .fill(CGRect(x: x, y: y + (height - 6) / 2, width: 6, height: 6), color: dotColor, radius: 3))
                    x += 12
                }
                nodes.append(
                    labelNode(
                        CGRect(x: x, y: y + (height - lineH) / 2, width: contentRight - x, height: lineH), label,
                        .footnoteMediumSecondary))
                y += height
            }
            guard open else { return }
            // Markdown as the desktop shows it (pictures and videos included), in the line's small gray type.
            let textX = contentLeft + 14
            let width = contentRight - textX
            let top = y + 6
            var markdown = style(text: palette.secondaryLabel)
            markdown.baseFont = palette.typography.footnote
            let bottom = appendMarkdownBlocks(
                ChatMarkdown.blocks(body, style: markdown), at: CGPoint(x: textX, y: top), width: width, spacing: 8,
                rulePad: 4, files: [:],
                imageMaxPixelSize: 960, imageMaxSize: CGSize(width: min(width, 240), height: 240),
                imageFallbackSize: CGSize(width: min(width, 200), height: 150),
                showUnknownImageFallback: true, into: &nodes
            )
            nodes.append(
                .fill(
                    CGRect(x: contentLeft + 4, y: top, width: 1, height: bottom - top), color: UIColor.separator,
                    radius: 0))
            regions.append(
                .init(rect: CGRect(x: textX, y: top, width: width, height: bottom - top), title: copyTitle, text: body))
            y = bottom + 4
        }

        /// A routine's report: under a thin rule on the left, its name and time as a small heading, the report as written.
        mutating func routineResult(title: String, body: String) {
            let top = y
            let x = contentLeft + 14
            let inner = contentRight - x
            nodes.append(labelNode(CGRect(x: x, y: y, width: inner, height: 18), title, .footnoteSecondary))
            y += 24
            let blocks = ChatMarkdown.blocks(body, style: style(text: palette.label))
            let gap = ChatMetrics.blockGap(for: palette.typography.body)
            y = appendMarkdownBlocks(
                blocks, at: CGPoint(x: x, y: y), width: inner, spacing: gap, rulePad: 6, files: [:],
                imageMaxPixelSize: 1200, imageMaxSize: CGSize(width: inner, height: 320),
                imageFallbackSize: CGSize(width: inner, height: 200),
                showUnknownImageFallback: true, into: &nodes
            )
            nodes.append(
                .fill(CGRect(x: contentLeft, y: top, width: 2, height: y - top), color: UIColor.separator, radius: 1))
        }
    }
}
