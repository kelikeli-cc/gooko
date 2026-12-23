import Foundation

extension Error {
    /// What to show the person when a load fails: nothing when it was cancelled (the screen went away, or a newer load
    /// took its place), which is not a failure.
    var textUnlessCancelled: String? {
        if self is CancellationError || (self as? URLError)?.code == .cancelled { return nil }
        return localizedDescription
    }
}
