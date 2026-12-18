import UIKit

/// How the rows changed: the ids both lists share at the start (`prefix`) and at the end (`suffix`); the rows in
/// between were replaced. Rows paired by position in that middle are reconfigured in place (no insert or delete
/// animation, no cell churn: the streaming draft becoming the stored message, a turn growing); the rest are inserted or
/// deleted, at the top when the change is only above (an older page), otherwise at the end.
struct ChatRowChange {
    let old: Int
    let new: Int
    let prefix: Int
    let suffix: Int

    init(_ oldIds: [String], _ newIds: [String]) {
        old = oldIds.count
        new = newIds.count
        var prefix = 0
        while prefix < min(old, new), oldIds[prefix] == newIds[prefix] { prefix += 1 }
        var suffix = 0
        while suffix < min(old, new) - prefix, oldIds[old - 1 - suffix] == newIds[new - 1 - suffix] { suffix += 1 }
        self.prefix = prefix
        self.suffix = suffix
    }

    var same: Bool { prefix == old && old == new }
    /// Only rows above the first old one changed: an older page, or a turn straddling the page boundary merging
    /// into the first row.
    var topOnly: Bool { prefix == 0 && suffix > 0 && suffix >= old - 1 && new >= old }
    /// Nothing in common: a different list, not a change to this one.
    var unrelated: Bool { old == 0 || new == 0 || (prefix == 0 && suffix == 0 && old > 1) }

    private var paired: Int { min(old - prefix - suffix, new - prefix - suffix) }
    private var start: Int { topOnly ? 0 : prefix + paired }
    var deleted: [IndexPath] {
        (start..<(start + old - prefix - suffix - paired)).map { IndexPath(item: $0, section: 0) }
    }
    var inserted: [IndexPath] {
        (start..<(start + new - prefix - suffix - paired)).map { IndexPath(item: $0, section: 0) }
    }
}
