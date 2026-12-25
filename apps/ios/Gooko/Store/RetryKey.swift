/// The key of a send whose answer never came: the same message again goes with the same key, so the host runs it at
/// most once.
struct RetryKey {
    private var lost: (message: String, key: String)?

    /// The key `message` may already have arrived under.
    func key(for message: @autoclosure () -> String) -> String? {
        guard let lost, lost.message == message() else { return nil }
        return lost.key
    }

    /// What became of `message`, sent under `key`.
    mutating func settle(_ message: String, key: String, _ result: CommandAckResult) {
        switch result {
        case .accepted, .duplicate, .failed: lost = nil
        // Nothing new reached the host; an earlier attempt may have.
        case .notSent: break
        case .unknown: lost = (message, key)
        }
    }
}
