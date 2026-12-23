import Foundation

extension ConversationViewModel {
    /// Where a quote of this shown message goes back to: a stored message, and of a turn its last words, not the steps
    /// before them. None for a message still being written or sent.
    func quotedSeq(itemId: String) -> Int? {
        let entries = rawState.entries
        guard
            let start = entries.firstIndex(where: { [$0.entryId, "seq-\($0.seq)", "turn-\($0.seq)"].contains(itemId) })
        else { return nil }
        var seq = entries[start].seq
        guard case .assistant = entries[start] else { return seq }
        for entry in entries[(start + 1)...] {
            switch entry {
            case .toolResult, .hidden: continue
            case .assistant(let turn):
                if turn.parts.contains(where: { if case .text(let text) = $0 { !text.isEmpty } else { false } }) {
                    seq = turn.seq
                }
            default: return seq
            }
        }
        return seq
    }
}
