import CoreText
import Foundation

// Timeline rhythm and system-trigger linking for `ChatRow` (mirrors Desktop `rhythm.ts` and `triggerLinking.ts`).
extension ChatRow {
    /// Folds absorbable system triggers (`jobs`, `pr-follow`, `secret`) into the immediately following assistant turn.
    static func linkSystemTriggers(_ items: [DisplayItem], hasLiveDraft: Bool) -> (
        absorbedIndices: Set<Int>,
        triggersByAssistantIndex: [Int: [SystemTriggerItem]],
        liveTriggers: [SystemTriggerItem]
    ) {
        var absorbed = Set<Int>()
        var byAssistant: [Int: [SystemTriggerItem]] = [:]
        var live: [SystemTriggerItem] = []
        var i = 0
        while i < items.count {
            guard case .trigger(_, let trig) = items[i], trig.absorbable else {
                i += 1
                continue
            }
            var run: [(Int, SystemTriggerItem)] = [(i, trig)]
            var j = i + 1
            while j < items.count, case .trigger(_, let nextTrig) = items[j], nextTrig.absorbable {
                run.append((j, nextTrig))
                j += 1
            }
            if j < items.count, case .assistant = items[j] {
                byAssistant[j] = run.map(\.1)
                for (idx, _) in run { absorbed.insert(idx) }
            } else if j == items.count, hasLiveDraft {
                live = run.map(\.1)
                for (idx, _) in run { absorbed.insert(idx) }
            }
            i = j
        }
        return (absorbed, byAssistant, live)
    }

    static func isExpandedRunCardItem(_ item: DisplayItem) -> Bool {
        if case .runResultCards(_, let cards, _, _) = item {
            return cards.contains(where: \.isExpanded)
        }
        return false
    }

    /// Tight intra-turn rhythm when the live draft continues the trailing assistant turn; normal inter-turn gap otherwise.
    static func draftGap(after lastItem: DisplayItem?, draft: [TurnSegment]) -> CGFloat {
        guard let lastItem else { return 0 }
        switch lastItem {
        case .assistant(_, let segments, _, _, _, _, _, _, _):
            let previousWasProcess: Bool =
                switch segments.last {
                case .process: true
                case .text, nil: false
                }
            let nextIsProcess: Bool =
                switch draft.first {
                case .text: false
                case .process, nil: true
                }
            return intraTurnSegmentGap(previousWasProcess: previousWasProcess, nextIsProcess: nextIsProcess)
        case .user:
            return 18
        case .notice, .compaction, .trigger:
            return 6
        case .runResultCards(_, let cards, _, _):
            return cards.contains(where: \.isExpanded) ? 20 : 6
        case .routineResult:
            return 20
        }
    }

    /// Vertical gap between consecutive segments inside a single assistant turn. Prose after a process header gets the
    /// room the desktop gives it (8 pt plus its line's half-leading there; iOS text starts at its first glyph).
    static func intraTurnSegmentGap(previousWasProcess: Bool, nextIsProcess: Bool) -> CGFloat {
        switch (previousWasProcess, nextIsProcess) {
        case (true, true): 4
        case (true, false): 10
        case (false, true): 8
        case (false, false): 10
        }
    }

    /// Turn-aware rhythm (iOS HIG spatial grid): generous separation between turns, comfortable cushion below user bubbles.
    static func gapAbove(_ current: DisplayItem, previous: DisplayItem) -> CGFloat {
        let prevIsLine: Bool = {
            switch previous {
            case .notice, .compaction, .trigger: return true
            case .runResultCards: return !isExpandedRunCardItem(previous)
            default: return false
            }
        }()
        let currIsLine: Bool = {
            switch current {
            case .notice, .compaction, .trigger: return true
            case .runResultCards: return !isExpandedRunCardItem(current)
            default: return false
            }
        }()
        if case .routineResult = previous {
            if case .user = current { return 28 }
            return 20
        }
        if case .routineResult = current { return 20 }
        if prevIsLine && currIsLine { return 4 }
        if prevIsLine {
            if case .user = current { return 28 }
            return 6
        }
        if currIsLine { return 20 }
        switch (previous, current) {
        case (.assistant, .user), (.runResultCards, .user): return 28
        case (.runResultCards, _), (_, .runResultCards): return 20
        case (.user, .assistant): return 18
        case (.user, .user): return 10
        default: return 10
        }
    }
}
