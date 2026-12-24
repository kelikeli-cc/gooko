import Foundation
import Testing

@testable import Gooko

struct ShareInboxTests {
    private let inbox = ShareInbox(
        root: FileManager.default.temporaryDirectory.appending(path: "share-inbox-\(UUID().uuidString)"))

    private func share(_ text: String, files: [String] = [], to id: String = "main_a", at time: TimeInterval) throws {
        let parcel = try inbox.newParcel()
        for (index, name) in files.enumerated() {
            try parcel.place(Data("\(index)".utf8), named: name, at: index)
        }
        try inbox.commit(parcel, to: id, text: text, now: Date(timeIntervalSince1970: time))
    }

    @Test func filesKeepTheirNamesAndOrderEvenWhenTwoShareAName() throws {
        defer { inbox.clear() }
        let names = (0..<11).map { "\($0).txt" } + ["same.png", "same.png"]
        try share("look", files: names, at: 100)

        let item = try #require(inbox.items(now: Date(timeIntervalSince1970: 101)).first)
        #expect(item.conversationId == "main_a")
        #expect(item.text == "look")
        #expect(item.files.map(\.lastPathComponent) == names)
        #expect(try item.files.map { try String(contentsOf: $0, encoding: .utf8) } == names.indices.map(String.init))
    }

    @Test func aNameCannotLeaveItsFolder() throws {
        defer { inbox.clear() }
        try share("", files: ["../../../escaped.txt", ".."], at: 100)

        let item = try #require(inbox.items(now: Date(timeIntervalSince1970: 101)).first)
        #expect(item.files.map(\.lastPathComponent) == ["escaped.txt", "file"])
        #expect(item.files.allSatisfy { $0.path.contains(item.id) })
    }

    @Test func aNameTooLongForTheFileSystemIsCutAndKeepsItsExtension() throws {
        defer { inbox.clear() }
        try share("", files: [String(repeating: "长", count: 200) + ".pdf"], at: 100)

        let file = try #require(inbox.items(now: Date(timeIntervalSince1970: 101)).first?.files.first)
        #expect(file.lastPathComponent.hasPrefix("长长"))
        #expect(file.pathExtension == "pdf")
    }

    @Test func aFileOfTheCallersStaysWhereItIsWhenKept() throws {
        defer { inbox.clear() }
        let source = FileManager.default.temporaryDirectory.appending(path: "kept-\(UUID().uuidString).txt")
        try Data("a".utf8).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }

        try inbox.newParcel().place(source, named: "a.txt", at: 0, keepingSource: true)
        #expect(FileManager.default.fileExists(atPath: source.path))
    }

    @Test func aFileThatArrivesAfterTheShareWasDismissedLeavesNothingBehind() throws {
        defer { inbox.clear() }
        let parcel = try inbox.newParcel()
        parcel.discard()
        #expect(throws: CancellationError.self) { try parcel.place(Data("late".utf8), named: "a.mov", at: 0) }
        let left = try FileManager.default.contentsOfDirectory(
            atPath: inbox.root.appending(path: "unfinished").path)
        #expect(left.isEmpty)
    }

    @Test func oneStillBeingWrittenIsNotTakenAndOldOnesAreDeleted() throws {
        defer { inbox.clear() }
        _ = try inbox.newParcel()
        try share("old", at: 100)
        try share("second", at: 100 + ShareInbox.keepFor)
        try share("first", at: 50 + ShareInbox.keepFor)

        let now = Date(timeIntervalSince1970: 101 + ShareInbox.keepFor)
        #expect(inbox.items(now: now).map(\.text) == ["first", "second"])
        // Deleted, not only left out.
        #expect(inbox.items(now: Date(timeIntervalSince1970: 101)).map(\.text) == ["first", "second"])
    }
}

struct SharedTextTests {
    private func link(_ text: String) -> URL { URL(string: text)! }

    @Test func aPageSharesItsTitleAndItsLink() {
        let text = SharedText.compose(
            caption: "A good read", texts: [], links: [link("https://example.com/a")])
        #expect(text == "A good read\nhttps://example.com/a")
    }

    @Test func whatAnAppRepeatsIsSaidOnce() {
        let text = SharedText.compose(
            caption: "See https://example.com/a", texts: ["See https://example.com/a"],
            links: [link("https://example.com/a")])
        #expect(text == "See https://example.com/a")
    }
}
