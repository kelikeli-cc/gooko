import Foundation
import Testing

@testable import Gooko

@Suite("A file's changed lines")
struct SessionDiffTests {
    @Test(
        "Lines carry their numbers in the new file, removed ones in the old; a line that looks like a header is content"
    )
    func parsesHunks() {
        let patch = """
            diff --git a/notes.md b/notes.md
            index 1111111..2222222 100644
            --- a/notes.md
            +++ b/notes.md
            @@ -1,3 +1,3 @@
             one
            --- two
            +++ two
             three
            @@ -40,2 +40,3 @@ func later() {
             forty
            +new
             forty-one
            \\ No newline at end of file

            """
        let lines = DiffLine.parse(patch)
        #expect(lines.map(\.kind) == [.context, .removed, .added, .context, .gap, .context, .added, .context, .note])
        #expect(lines.map(\.number) == [1, 2, 2, 3, nil, 40, 41, 42, nil])
        #expect(lines[1].text == "-- two" && lines[2].text == "++ two" && lines[4].text == "func later() {")
        #expect(Set(lines.map(\.id)).count == lines.count)
    }

    @Test("A rename with no changed lines says so; no patch, nothing")
    func withoutHunks() {
        let lines = DiffLine.parse(
            "diff --git a/a.txt b/b.txt\nsimilarity index 100%\nrename from a.txt\nrename to b.txt\n")
        #expect(lines.map(\.text) == ["rename from a.txt", "rename to b.txt"])
        #expect(DiffLine.parse("").isEmpty)
    }

    @Test("A long line breaks anywhere without a hyphen, and goes on under its own indent")
    func wrapping() {
        let line = DiffLine(id: 0, kind: .context, number: 1, text: "\t  a-b")
        #expect(line.wrapping.indent == "    ")
        #expect(line.wrapping.text == "a\u{200B}-\u{200B}b")
        #expect(DiffLine(id: 0, kind: .added, number: 1, text: "").wrapping.text == " ")
    }
}
