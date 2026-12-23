import Foundation

/// What asks for the person, wherever it shows (a dot, a mark, a notice): each has one color, the same as on the desktop
/// (`DotTone`, docs/design-system.md §3). What runs or is done asks for nothing and has none.
enum AlertTone {
    /// Something they have not read.
    case new
    /// It waits on them.
    case waiting
    /// It went wrong.
    case failed
}

extension ConnectionStatus {
    /// Only what the person has to put right (pair again): the rest reconnects by itself.
    var alert: AlertTone? { isTerminalError ? .failed : nil }
}

extension TaskInfo {
    /// What its dot says, if it has one.
    var alert: AlertTone? {
        switch attention {
        case .blocked, .yours: reason == .failed ? .failed : .waiting
        case .news: .new
        case .running, .quiet, .parked, .done: nil
        }
    }
}
