import Foundation

/// Where the reader is in the transcript, and so what a change to it must keep still. A value: the controller tells it
/// what the scroll view and the person did, and asks it before every update (`intent`).
///
/// ```text
/// following ──scrolls away──▶ reading ──scrolls back within 24 pt──▶ following
/// any ──bottom button, send──▶ gliding ──lands──▶ following      (a finger on the way: reading or following)
/// any ──search jump──▶ jumping(row) ──row on screen──▶ reading
/// ```
struct ChatReader: Equatable {
    enum Mode: Equatable {
        /// At the bottom: what arrives keeps the bottom in view.
        case following
        /// Scrolled away: what they read stays where it is.
        case reading
        /// On the way back to the bottom (the glide follows the bottom by itself).
        case gliding
        /// A search jump waiting for its row to be laid out.
        case jumping(String)
    }

    /// What an update keeps still.
    enum Intent: Equatable {
        /// The bottom (a following reader, nothing under a finger).
        case followBottom
        /// A row's top: the one given (a disclosure just tapped), else the first row the reader is reading.
        case hold(String?)
        /// Nothing yet: the reader is mid-scroll and the change is below them; it goes in when the scroll ends.
        case wait
    }

    private(set) var mode: Mode = .following
    /// A disclosure tapped: its row keeps its top where it is through the next update, whatever the mode.
    private(set) var heldRow: String?
    /// Then, a long message collapsed from its end: its top comes back on screen.
    private(set) var revealRow: String?
    /// A message has its menu open, or some of its text selected: nothing on screen moves by itself, not even at the
    /// bottom.
    private(set) var holding = false
    /// An update was put off until the scroll ends.
    private(set) var waiting = false

    /// Insets and new content keep the bottom in view (the glide counts: it is heading there).
    var sticksToBottom: Bool { mode == .gliding || (mode == .following && !holding) }
    var jumpTarget: String? {
        if case .jumping(let id) = mode { id } else { nil }
    }

    // MARK: Scroll view and person

    /// The finger moved the list (`byFinger`), or a fling is still moving it. A fling started before a search jump is
    /// not the reader taking over: the jump stays pending.
    mutating func scrolled(nearBottom: Bool, byFinger: Bool = true) {
        if case .jumping = mode, !byFinger { return }
        mode = nearBottom ? .following : .reading
    }

    /// A drag, a fling or a UIKit scroll animation ended (a glide or a pending jump keeps going). True when a put-off
    /// update should go in now.
    mutating func scrollEnded(nearBottom: Bool) -> Bool {
        if mode == .following || mode == .reading { mode = nearBottom ? .following : .reading }
        return takeWaiting()
    }

    /// The bottom button, or a message sent.
    mutating func glideStarted() {
        mode = .gliding
    }

    /// At the bottom at once (the bottom button with Reduce Motion): following, whatever came before. True when a put-off
    /// update should go in now.
    mutating func snappedToBottom() -> Bool {
        mode = .following
        return takeWaiting()
    }

    /// The glide reached the bottom. True when a put-off update should go in now.
    mutating func glideLanded() -> Bool {
        if mode == .gliding { mode = .following }
        return takeWaiting()
    }

    mutating func jump(to id: String) {
        mode = .jumping(id)
    }

    /// The jump's row is on screen.
    mutating func jumpLanded() {
        mode = .reading
    }

    mutating func toggled(row: String, revealTop: Bool) {
        heldRow = row
        if revealTop { revealRow = row }
    }

    mutating func holdBegan() {
        holding = true
    }

    /// The menu was closed (`resume`: a follower goes on to the bottom) or the selection ended, which leaves the reader
    /// where they are. True when the list has to catch up with the bottom.
    mutating func holdEnded(nearBottom: Bool, resume: Bool) -> Bool {
        holding = false
        guard mode == .following, !nearBottom else { return false }
        if !resume { mode = .reading }
        return resume
    }

    // MARK: Updates

    /// What the next update keeps still. `topOnly`: the change is only above the reader (an older page); `fingerDown`:
    /// a finger is on the list; `moving`: a drag or a fling is moving it.
    mutating func intent(topOnly: Bool, fingerDown: Bool, moving: Bool) -> Intent {
        if let row = heldRow {
            heldRow = nil
            return .hold(row)
        }
        switch mode {
        case .following where !fingerDown && !holding:
            return .followBottom
        case .reading where moving && !topOnly:
            waiting = true
            return .wait
        default:
            return .hold(nil)
        }
    }

    /// After an update that held a row: the reader may now be at the bottom, or not anymore.
    mutating func held(nearBottom: Bool) {
        if holding { return }
        if mode == .following || mode == .reading { mode = nearBottom ? .following : .reading }
    }

    /// The update went in: no longer waiting. Returns the row whose top to bring back, if any.
    mutating func committed() -> String? {
        waiting = false
        defer { revealRow = nil }
        return revealRow
    }

    private mutating func takeWaiting() -> Bool {
        defer { waiting = false }
        return waiting
    }
}
