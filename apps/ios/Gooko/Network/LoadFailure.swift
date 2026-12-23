import Foundation

extension Error {
    /// A load that was stopped (the screen went away, or a newer load took its place), not one that failed.
    var isCancellation: Bool {
        self is CancellationError || (self as? URLError)?.code == .cancelled
    }

    /// What to show the person when a load ends without a result: nothing when it was cancelled.
    var textUnlessCancelled: String? {
        isCancellation ? nil : localizedDescription
    }
}
