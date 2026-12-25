/// The key of a send whose answer never came: the same message again goes with the same key, so the host runs it at
/// most once. `seq` is the newest entry it was sent after, for words that are sent again and again ("继续"): once the
/// conversation has moved on, the same words are a new message.
struct RetryKey {
    private var lost: (message: String, seq: Int?, key: String)?

    /// The key `message` may already have arrived under.
    func key(for message: @autoclosure () -> String, after seq: Int? = nil) -> String? {
        guard let lost, lost.seq == seq, lost.message == message() else { return nil }
        return lost.key
    }

    /// What became of `message`, sent under `key`.
    mutating func settle(_ message: String, after seq: Int? = nil, key: String, _ result: CommandAckResult) {
        switch result {
        case .accepted, .duplicate, .failed: lost = nil
        // Nothing new reached the host; an earlier attempt may have.
        case .notSent: break
        case .unknown: lost = (message, seq, key)
        }
    }
}
