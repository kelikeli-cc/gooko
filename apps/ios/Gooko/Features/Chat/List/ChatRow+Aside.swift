import UIKit

// What an earlier reply no longer says at rest. The line of its steps (`Worked 52s ›`) stands over the latest reply
// only: a newer turn takes it away, and the steps open under the reply from its menu. A result card's preview goes once
// the reply to it is there. Desktop does the same (`Conversation.tsx`, `TurnFooter.tsx`).

extension ChatRow {
    /// Its steps open under the reply with this key, apart from the line over it (`proc:…`).
    var asideKey: String { "aside:\(id)" }

    /// Sets `stepsAside` and `answered` once the rows are known.
    static func putAside(_ rows: inout [ChatRow]) {
        var answered = false
        for index in rows.indices.reversed() {
            switch rows[index].kind {
            case .user:
                answered = false
            case .assistant(let segments, _, let stop, _, let streaming, _, _, _):
                rows[index].stepsAside = rows[index].canPutStepsAside
                answered =
                    rows[index].settled && !streaming && stop == nil && segments.last?.isText == true
                    && !MessageParser.isCut(segments: segments, stop: stop, streaming: false)
            case .runResultCards:
                rows[index].answered = answered
            default:
                break
            }
        }
    }

    /// Not the latest reply's, nor one whose line also says how the turn began or ended. A single round shows its
    /// pictures under the line, so there it stays too.
    private var canPutStepsAside: Bool {
        guard
            case .assistant(let segments, let images, let stop, _, let streaming, _, let folded, let triggers) = kind,
            settled, !streaming, !isLatestTurn, stop == nil, triggers.isEmpty, folded || images.isEmpty,
            segments.count > 1, segments.first?.isText == false, segments.dropFirst().allSatisfy(\.isText),
            segments.contains(where: \.saysMore)
        else { return false }
        return !MessageParser.isCut(segments: segments, stop: stop, streaming: false)
    }

    /// The offset that brings what starts at `top` of a row on screen, with the end of the reply above it; `nil`: it is.
    @MainActor
    static func offset(showing row: CGRect, from top: CGFloat, in view: UIScrollView) -> CGFloat? {
        let inset = view.contentInset
        let room = view.bounds.height - inset.top - inset.bottom
        let target = min(row.maxY, row.minY + top + room * 0.6) + inset.bottom - view.bounds.height
        return target > view.contentOffset.y ? target : nil
    }

    /// For its menu, while they are closed: how long the turn took, and the way to its steps.
    @MainActor
    func stepsMenu(expanded: Set<String> = [], _ show: @escaping @MainActor () -> Void) -> UIMenu? {
        let open = expansionKeys.contains { ($0 == asideKey || $0.hasPrefix("proc:")) && expanded.contains($0) }
        guard stepsAside, !open, case .assistant(_, _, _, _, _, let durationMs, _, _) = kind else { return nil }
        let worked = durationMs.flatMap { $0 < 1_000 ? nil : MessageParser.formatTurnDuration($0) }
        let action = UIAction(
            title: L10n.t("chat.context.showSteps"), subtitle: worked.map { L10n.t("process.processed", $0) },
            image: UIImage(systemName: "list.bullet")
        ) { _ in show() }
        return UIMenu(options: .displayInline, children: [action])
    }
}

extension ChatRowLayoutEngine.Builder {
    typealias AsideSteps = (steps: [ProcessStep], images: [AssistantToolImage])

    /// The steps of an earlier reply, opened under it: their line comes back with them, to close them.
    mutating func asideSteps(
        _ aside: AsideSteps?, key: String?, files: [String: FileObject], durationMs: Int?, folded: Bool
    ) {
        guard let aside, let key, isOpen(key) else { return }
        y += 8
        asideTop = y
        process(
            key: key, steps: aside.steps, files: files, streaming: false, durationMs: durationMs, folded: folded,
            images: aside.images)
    }
}

extension TurnSegment {
    fileprivate var isText: Bool { if case .text = self { true } else { false } }
    /// More than pictures and files, whose long press has a menu of their own.
    fileprivate var saysMore: Bool {
        guard case .text(_, let markdown) = self else { return false }
        return !markdown.replacing(/!?\[[^\]]*\]\([^)]*\)/, with: "").allSatisfy(\.isWhitespace)
    }
}

/// The replies whose line stays although a newer turn began: the reader had scrolled up, and nothing moves under them.
struct ChatHeldLines {
    private var latest: String?
    private var held: Set<String> = []

    /// Steps closed over this reply: their line does not leave from under the finger.
    mutating func hold(_ id: String) { held.insert(id) }

    mutating func update(_ rows: inout [ChatRow], reading: Bool) {
        let now = rows.last(where: \.isLatestTurn)?.id
        if now != latest {
            if !reading { held = [] } else if let latest { held.insert(latest) }
            latest = now
        }
        for index in rows.indices where held.contains(rows[index].id) { rows[index].stepsAside = false }
    }
}

extension ChatHistoryController {
    func showSteps(of row: ChatRow) {
        // Its menu is still closing, and held the page: once closed it would go on to the bottom, away from the steps.
        holdStill(false)
        revealAside = row.id
        perform(.toggle(row.asideKey), rowId: row.id)
    }

    /// The steps opened from a reply's menu, when they start under the bottom edge.
    func revealSteps(of id: String, top: CGFloat) {
        guard let index = rows.firstIndex(where: { $0.id == id }), let frame = listLayout.frame(at: index),
            let target = ChatRow.offset(showing: frame, from: top, in: collectionView)
        else { return }
        clock.scroll(collectionView, toY: min(target, maxOffsetY()))
    }
}
