import Foundation

extension ConversationViewModel {
    /// The entry each shown message begins with, by the message's id.
    var seqByItemId: [String: Int] {
        var seqs: [String: Int] = [:]
        seqs.reserveCapacity(rawState.entries.count * 2)
        for entry in rawState.entries {
            seqs[entry.entryId.isEmpty ? "seq-\(entry.seq)" : entry.entryId] = entry.seq
            seqs["turn-\(entry.seq)"] = entry.seq
        }
        return seqs
    }

    /// Where a quote of this shown message goes back to: a stored message, and of a turn its last words, not the steps
    /// before them (as `quotedSeq` on the desktop). None for a message still being written or sent.
    func quotedSeq(itemId: String) -> Int? {
        guard let first = seqByItemId[itemId] else { return nil }
        var seq = first
        for entry in rawState.entries.drop(while: { $0.seq < first }) {
            switch entry {
            case .toolResult, .hidden: continue
            case .assistant(let turn):
                let says = turn.parts.contains {
                    if case .text(let text) = $0 { !text.allSatisfy(\.isWhitespace) } else { false }
                }
                if says { seq = turn.seq }
            default: return seq
            }
        }
        return seq
    }
}
