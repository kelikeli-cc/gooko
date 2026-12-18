import UIKit
import Testing

@testable import Gooko

/// How a change to the rows becomes collection view updates (`ChatRowChange`).
struct ChatRowChangeTests {
    private func items(_ paths: [IndexPath]) -> [Int] { paths.map(\.item) }

    @Test("Same ids: everything reconfigured in place")
    func same() {
        let c = ChatRowChange(["a", "b"], ["a", "b"])
        #expect(c.same)
        #expect(!c.topOnly && !c.unrelated)
        #expect(c.deleted.isEmpty && c.inserted.isEmpty)
    }

    @Test("Rows added at the end are inserted there")
    func append() {
        let c = ChatRowChange(["a", "b"], ["a", "b", "c", "d"])
        #expect(items(c.inserted) == [2, 3])
        #expect(c.deleted.isEmpty && !c.topOnly)
    }

    @Test("The streaming draft becoming the stored message is reconfigured in place, not replaced")
    func draftStored() {
        let c = ChatRowChange(["a", "u", "live-draft"], ["a", "u", "e9"])
        #expect(c.deleted.isEmpty && c.inserted.isEmpty)
        #expect(!c.same && !c.unrelated)
    }

    @Test("A draft merging into the turn before it: only the tail goes")
    func tailShrinks() {
        let c = ChatRowChange(["a", "e8", "live-draft"], ["a", "e8"])
        #expect(items(c.deleted) == [2])
        #expect(c.inserted.isEmpty)
    }

    @Test("A draft becoming two stored rows: one paired in place, one inserted after it")
    func tailGrows() {
        let c = ChatRowChange(["a", "u", "live-draft"], ["a", "u", "e8", "e9"])
        #expect(items(c.inserted) == [3])
        #expect(c.deleted.isEmpty)
    }

    @Test("A row inserted in the middle (a notice) pairs what it can and inserts the rest there")
    func middle() {
        let c = ChatRowChange(["a", "b", "c"], ["a", "n", "b", "c"])
        #expect(items(c.inserted) == [1])
        #expect(c.deleted.isEmpty && !c.topOnly)
    }

    @Test("An older page goes in at the top")
    func olderPage() {
        let c = ChatRowChange(["c", "d"], ["a", "b", "c", "d"])
        #expect(c.topOnly)
        #expect(items(c.inserted) == [0, 1])
        #expect(c.deleted.isEmpty)
    }

    @Test("A turn straddling the page boundary merges into the first row: the change is still only at the top")
    func boundaryMerge() {
        let c = ChatRowChange(["c2", "d", "e"], ["a", "b", "c", "d", "e"])
        #expect(c.topOnly)
        // The old first row pairs with the last new row above `d`; the rest go in above it.
        #expect(items(c.inserted) == [0, 1])
        #expect(c.deleted.isEmpty)
        let same = ChatRowChange(["c", "d"], ["a", "c", "d"])
        #expect(same.topOnly)
        #expect(items(same.inserted) == [0])
    }

    @Test("Compaction folds early rows into a summary: the rest deleted where they were")
    func compaction() {
        let c = ChatRowChange(["a", "b", "c", "d", "e"], ["s", "d", "e"])
        #expect(!c.topOnly)
        #expect(items(c.deleted) == [1, 2])
        #expect(c.inserted.isEmpty)
    }

    @Test("A single row replaced or grown is not an older page: the excess goes at the end")
    func singleRow() {
        let grown = ChatRowChange(["sending-1"], ["e1", "live-draft"])
        #expect(!grown.topOnly && !grown.unrelated)
        #expect(items(grown.inserted) == [1])
        let swapped = ChatRowChange(["live-draft"], ["e1"])
        #expect(!swapped.topOnly)
        #expect(swapped.deleted.isEmpty && swapped.inserted.isEmpty)
        // One row with an older page above it still is.
        #expect(ChatRowChange(["c"], ["a", "b", "c"]).topOnly)
    }

    @Test("Nothing in common, or a first load: reload")
    func unrelated() {
        #expect(ChatRowChange([], ["a"]).unrelated)
        #expect(ChatRowChange(["a"], []).unrelated)
        #expect(ChatRowChange(["a", "b"], ["c", "d"]).unrelated)
        // One row swapped for another (a message sent becoming stored) is not.
        #expect(!ChatRowChange(["sending-1"], ["e1"]).unrelated)
    }
}
