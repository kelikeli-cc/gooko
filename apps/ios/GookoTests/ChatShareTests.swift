import CoreImage
import Foundation
import ImageIO
import Testing
import UIKit

@testable import Gooko

@Suite("Messages shared as an image")
struct ChatShareTests {
    private func user(_ id: String, _ text: String = "问题") -> ChatRow {
        ChatRow(id: id, kind: .user(text: text, files: [], answers: []), gapAbove: 0)
    }

    private func reply(
        _ id: String, _ segments: [TurnSegment], streaming: Bool = false, triggers: [SystemTriggerItem] = []
    ) -> ChatRow {
        ChatRow(
            id: id,
            kind: .assistant(
                segments: segments, toolImages: [], stop: nil, files: [:], streaming: streaming, triggers: triggers),
            gapAbove: 0, settled: !streaming)
    }

    private func text(_ words: String) -> TurnSegment { .text(id: "t-\(words.hashValue)", markdown: words) }

    private func steps(_ narration: String) -> TurnSegment {
        .process(
            id: "p-\(narration.hashValue)",
            steps: [
                .thinking(id: "th", text: "想法"), .narration(id: "n", text: narration),
                .tool(id: "c", name: "bash", summary: "运行 ls", isError: false, output: "输出", isRunning: false),
            ])
    }

    // MARK: What is chosen

    @Test("A question and its answer are chosen together, from either of them")
    func pairs() {
        let rows = [user("u1"), reply("a1", [text("答")]), user("u2"), reply("a2", [steps("看看"), text("答")])]
        for id in ["u1", "a1"] { #expect(ChatRow.shareGroup(of: id, in: rows) == ["u1", "a1"]) }
        for id in ["u2", "a2"] { #expect(ChatRow.shareGroup(of: id, in: rows) == ["u2", "a2"]) }
    }

    @Test(
        "Questions sent one after the other share their answer; a line about the conversation between changes nothing")
    func questionsInARow() {
        let line = ChatRow(id: "n", kind: .compaction(summary: "整理"), gapAbove: 0)
        let rows = [user("u1"), user("u2"), line, reply("a", [text("答")])]
        for id in ["u1", "u2", "a"] { #expect(ChatRow.shareGroup(of: id, in: rows) == ["u1", "u2", "a"]) }
        #expect(!line.isShareable)
    }

    @Test("A message nobody asked for is chosen alone, and does not become the answer to what came before it")
    func unasked() throws {
        let entry = try JSONDecoder().decode(
            ProjectedEntry.self,
            from: Data(
                #"{"seq":1,"id":"t","kind":"trigger","intent":"jobs","title":"后台命令完成","body":"ok"}"#.utf8))
        guard case .trigger(_, let trigger)? = MessageParser.buildSingleNonAssistantItem(from: entry) else {
            Issue.record("Expected a trigger")
            return
        }
        let report = ChatRow(id: "r", kind: .routineResult(title: "早报 08:00", body: "今天没有事"), gapAbove: 0)
        let rows = [
            user("u1"), reply("a1", [text("答")]), reply("a2", [text("又及")]), user("u2"),
            reply("woken", [text("跑完了")], triggers: [trigger]), report,
        ]
        for id in ["a2", "woken", "r", "u2"] { #expect(ChatRow.shareGroup(of: id, in: rows) == [id]) }
    }

    @Test("A reply still being written, one that never came and a message on its way cannot be chosen")
    func notShareable() {
        let live = reply("live", [text("写到一")], streaming: true)
        let noAnswer = reply("stopped", [steps("看看")])
        var waiting = user("u3")
        waiting.pendingNote = "排队"
        let rows = [user("u1"), noAnswer, user("u2"), live, waiting, user("sending-1")]
        for row in [live, noAnswer, waiting, rows[5]] { #expect(!row.isShareable, "\(row.id)") }
        #expect(ChatRow.shareGroup(of: "u1", in: rows) == ["u1"])
        #expect(ChatRow.shareGroup(of: "u2", in: rows) == ["u2"])
    }

    // MARK: What is shown

    @Test("Only the final answer goes in: no thinking, steps, tool output or what was said between steps")
    func finalAnswerOnly() throws {
        let content = try #require(ChatShareContent(reply("a", [steps("先看看"), text("结论")])))
        #expect(content == .answer(markdown: "结论", files: [:], answers: []))
        #expect(ChatShareContent(reply("live", [text("写到一")], streaming: true)) == nil)
    }

    @Test(
        "Paths of the computer do not reach the image; addresses and other slashes stay as written",
        arguments: [
            ("改了 /Users/alice/Code/app/src/main.ts:12，再试", "改了 main.ts:12，再试"),
            ("在/home/alice/notes/a.md里", "在a.md里"),
            ("`/Users/alice` 和 file:///Users/alice/b.txt", "`~` 和 b.txt"),
            ("[文档](gooko://fs?kind=file&path=/Users/alice/a.md)", "[文档](gooko://fs?kind=file&path=/Users/alice/a.md)"),
            (
                "https://example.com/home/alice/a 和 src/home/list.ts",
                "https://example.com/home/alice/a 和 src/home/list.ts"
            ),
            ("```sh\ncd /Users/alice/Code/app\n```\n/Users/alice/x.md", "```sh\ncd ~/Code/app\n```\nx.md"),
        ])
    func paths(written: String, shown: String) {
        #expect(ChatSharePaths.hidden(in: written) == shown)
    }

    // MARK: How it is laid out

    private func answer(_ markdown: String, files: [String: FileObject] = [:]) -> ChatShareLayout {
        ChatShareLayout.make([.answer(markdown: markdown, files: files, answers: [])], tone: .main)
    }

    private func frame(_ node: ChatNode) -> CGRect? {
        switch node {
        case .fill(let frame, _, _, _), .text(let frame, _), .table(let frame, _), .image(let frame, _),
            .fileMark(let frame, _), .symbol(let frame, _, _, _, _):
            frame
        default: nil
        }
    }

    private func tables(_ layout: ChatShareLayout) -> [(CGRect, ChatTableNode)] {
        layout.nodes.compactMap { if case .table(let frame, let table) = $0 { (frame, table) } else { nil } }
    }

    private static let wideTable =
        "| 方案 | 适合谁 | 费用 | 备注 |\n|---|---|---|---|\n"
        + "| 自己托管 | 每月五千人以上，而且有人能照看服务器的团队 | 每月约 140 元 | 需要自己备份、升级，出问题也要自己查 |\n"
    private static let manyColumns =
        "| " + (1...12).map { "Column\($0)" }.joined(separator: " | ") + " |\n|" + String(repeating: "---|", count: 12)
        + "\n| " + (1...12).map { "value-number-\($0)" }.joined(separator: " | ") + " |\n"

    @Test("Code, tables and long words all stay inside the image, whole")
    func nothingOverTheEdge() {
        let code = "let names = " + String(repeating: "alpha beta gamma ", count: 20)
        let markdown = """
            # 标题

            \(String(repeating: "很长的一段话，", count: 40)) \(String(repeating: "x", count: 200))

            ```swift
            \(code)
            ```

            \(Self.wideTable)
            \(Self.manyColumns)
            """
        let layout = answer(markdown)
        for node in layout.nodes {
            guard let frame = frame(node) else {
                Issue.record("Something the image cannot draw: \(node)")
                continue
            }
            #expect(frame.minX >= 16 && frame.maxX <= ChatShareLayout.width - 16 + 1, "\(node)")
            #expect(frame.maxY <= layout.size.height)
            if case .text(_, let text) = node { #expect(!text.isTruncated) }
        }
        let drawn = layout.nodes.contains {
            if case .text(_, let text) = $0 {
                text.attributed.string == code.trimmingCharacters(in: .newlines)
            } else {
                false
            }
        }
        #expect(drawn, "the whole line of code, in one text that wraps")
    }

    @Test(
        "A wide table wraps its words at full size; one with too many columns becomes a table a row, nothing left out")
    func tablesFit() throws {
        let wide = tables(answer(Self.wideTable))
        #expect(wide.count == 1)
        #expect(try #require(wide.first).1.size.width <= wide[0].0.width + 1)
        let many = tables(answer(Self.manyColumns))
        let words = many.flatMap { $0.1.cells.joined().map(\.attributed.string) }
        for n in 1...12 {
            #expect(words.contains("Column\(n)"))
            #expect(words.contains("value-number-\(n)"))
        }
        for (frame, table) in many { #expect(frame.width / table.size.width >= 0.6) }
    }

    @Test("A folded long message stands whole, and a long screenshot is not cut to its top")
    func nothingFolded() throws {
        let lines = (1...40).map { "第 \($0) 行" }.joined(separator: "\n")
        let tall = FileObject(
            id: String(repeating: "b", count: 64), name: "long.png", mediaType: "image/png", size: 1, width: 1000,
            height: 5000)
        let layout = ChatShareLayout.make(
            [.question(text: lines, files: [tall], answers: [], quote: nil)], tone: .main)
        #expect(
            layout.nodes.contains {
                if case .text(_, let text) = $0 { text.attributed.string == lines && !text.isTruncated } else { false }
            })
        let picture = try #require(
            layout.nodes.compactMap { if case .image(let frame, _) = $0 { frame } else { nil } }.first)
        #expect(abs(picture.height / picture.width - 5) < 0.05)
    }

    // MARK: How it is drawn

    private func draw(_ layout: ChatShareLayout, _ name: String, pictures: [String: UIImage] = [:]) throws -> CGImage {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appendingPathComponent("a.png")
        try ChatShareImage.write(layout, pictures: pictures, to: file)
        if let shots = ProcessInfo.processInfo.environment["GOOKO_LAB_SHOTS"], !shots.isEmpty {
            try? FileManager.default.createDirectory(atPath: shots, withIntermediateDirectories: true)
            try? Data(contentsOf: file).write(to: URL(fileURLWithPath: "\(shots)/share-\(name).png"))
        }
        // From memory: it is decoded only when it is read, and the file is gone by then.
        let source = try #require(CGImageSourceCreateWithData(try Data(contentsOf: file) as CFData, nil))
        return try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
    }

    /// The colors a picture has at a point, 0 to 255.
    private func pixel(_ image: CGImage, _ x: Int, _ y: Int) -> [UInt8] {
        var bytes = [UInt8](repeating: 0, count: 4)
        bytes.withUnsafeMutableBytes { buffer in
            let ctx = CGContext(
                data: buffer.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
            ctx?.draw(image, in: CGRect(x: -x, y: y - image.height + 1, width: image.width, height: image.height))
        }
        return Array(bytes.prefix(3))
    }

    @Test("The image is light on a phone in dark mode, at three pixels a point")
    func alwaysLight() throws {
        var drawn: CGImage?
        UITraitCollection(userInterfaceStyle: .dark).performAsCurrent {
            drawn = try? draw(answer(Self.wideTable), "table")
        }
        let image = try #require(drawn)
        #expect(image.width == 1170)
        #expect(pixel(image, 5, 5) == [255, 255, 255])
        // On the reply's card, beside the table.
        #expect(pixel(image, 70, 300).allSatisfy { $0 > 235 && $0 < 255 })
    }

    @Test("With a link the code in the image can be scanned; without one there is a box and no code")
    func qrCode() throws {
        func scanned(_ link: String) throws -> [String] {
            let image = try draw(
                ChatShareLayout.make(
                    [.question(text: "你好", files: [], answers: [], quote: nil)], tone: .main, link: link),
                link.isEmpty ? "placeholder" : "qr")
            let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil)
            let found = detector?.features(in: CIImage(cgImage: image)) ?? []
            return found.compactMap { ($0 as? CIQRCodeFeature)?.messageString }
        }
        #expect(try scanned("https://example.com/get") == ["https://example.com/get"])
        #expect(try scanned("") == [])
    }

    @Test("More than one image may hold is refused, not cut")
    func tooLong() {
        let layout = answer(String(repeating: "很长的一段话，写了又写。\n\n", count: 900))
        #expect(!ChatShareImage.fits(layout))
        #expect(throws: ChatShareImage.Failure.self) { try draw(layout, "too-long") }
    }
}

/// Choosing in the real list (`ChatLab`).
@Suite("Choosing messages in the list", .serialized)
@MainActor
struct ChatShareListTests {
    private let fixture = LabFixture.conversation()

    private func begin(_ lab: ChatLab, from id: String) async throws -> ChatShareSession {
        let row = try #require(lab.controller.rows.first { $0.id == id })
        var session: ChatShareSession?
        lab.controller.onShare = { session = $0 }
        let action = try #require(lab.controller.shareAction(for: row))
        action.performWithSender(nil, target: nil)
        lab.controller.sharing = session
        await lab.pass(400)
        return try #require(session)
    }

    private func cell(_ id: String, _ lab: ChatLab) -> ChatRowCell? {
        lab.cv.visibleCells.compactMap { $0 as? ChatRowCell }.first { $0.rowView.currentRowId == id }
    }

    @Test("Each row makes room for its mark, a tap changes the choice, and afterwards the list is as it was")
    func choosing() async throws {
        let lab = try ChatLab("share-choose", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let answer = try #require(lab.controller.rows.last)
        let question = lab.controller.rows[lab.controller.rows.count - 2]
        let heights = lab.layout.heights
        let session = try await begin(lab, from: answer.id)
        #expect(session.chosen == [question.id, answer.id])
        let shown = try #require(cell(answer.id, lab))
        #expect(shown.rowView.frame.minX == ChatShareMark.room)
        #expect(shown.rowView.frame.maxX == lab.cv.bounds.width)
        #expect(shown.shareMark.accessibilityTraits.contains(.selected))
        lab.shot("chosen")

        let index = IndexPath(item: lab.controller.rows.count - 1, section: 0)
        let delegate = try #require(lab.cv.delegate)
        lab.controller.chooseRow(at: CGPoint(x: 300, y: lab.cv.contentOffset.y + 400))
        #expect(session.chosen == [question.id])
        #expect(!shown.shareMark.accessibilityTraits.contains(.selected))
        #expect(session.messages().count == 1)
        #expect(shown.shareMark.accessibilityActivate())
        #expect(session.chosen == [question.id, answer.id])
        #expect(
            delegate.collectionView?(lab.cv, contextMenuConfigurationForItemsAt: [index], point: .zero) == .some(nil),
            "no menu while choosing")

        lab.controller.sharing = nil
        await lab.pass(400)
        #expect(lab.layout.heights == heights)
        #expect(try #require(cell(answer.id, lab)).rowView.frame.minX == 0)
        #expect(!lab.controller.reader.holding)
    }

    @Test("Shared with the keyboard up: once it is gone, the message pressed is still on screen")
    func keyboardWasUp() async throws {
        let short: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 9000, id: "u", text: "周末去哪？")),
            .assistant(
                ProjectedAssistantEntry(
                    seq: 9001, id: "a", parts: [.text(text: (1...6).map { "- 第 \($0) 点" }.joined(separator: "\n"))])),
        ]
        let lab = try ChatLab("share-keyboard", history: fixture.history + short)
        defer { lab.close() }
        lab.controller.setInsets(top: 100, bottom: 420)
        await lab.pass(800)
        let delegate = try #require(lab.cv.delegate)
        let menu = UIContextMenuConfiguration(actionProvider: nil)
        delegate.collectionView?(lab.cv, willDisplayContextMenu: menu, animator: nil)
        lab.controller.setInsets(top: 100, bottom: 90)
        _ = try await begin(lab, from: "a")
        delegate.collectionView?(lab.cv, willEndContextMenuInteraction: menu, animator: nil)
        for _ in 0..<60 where lab.cv.contentOffset.y < lab.maxY - 1 { try await Task.sleep(for: .milliseconds(20)) }
        let frame = try #require(lab.rowFrame("a"))
        #expect(frame.maxY <= lab.cv.contentOffset.y + lab.cv.bounds.height - lab.cv.contentInset.bottom + 1)
    }

    @Test("In the middle of a long reply its mark stays on screen")
    func markFollows() async throws {
        let lab = try ChatLab("share-mark", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let answer = try #require(lab.controller.rows.last)
        _ = try await begin(lab, from: answer.id)
        let shown = try #require(cell(answer.id, lab))
        let top = try #require(lab.top(of: answer.id))
        try #require(top < 0, "the reply starts above the screen")
        let mark = try #require(shown.shareMark.subviews.first)
        let y = mark.convert(mark.bounds, to: lab.window).midY
        #expect(y > lab.cv.contentInset.top - 1 && y < 300, "\(y)")
    }

    @Test("A reply that comes in meanwhile moves nothing and is not chosen; it can be once it is finished")
    func replyComesIn() async throws {
        let lab = try ChatLab("share-live", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let answer = try #require(lab.controller.rows.last)
        let session = try await begin(lab, from: answer.id)
        let chosen = session.chosen
        let was = try #require(lab.top(of: answer.id))
        try await lab.replay(fixture.next, until: "answer3")
        #expect(abs(try #require(lab.top(of: answer.id)) - was) <= ChatLab.pixel)
        let live = try #require(lab.controller.rows.last)
        #expect(!live.isShareable)
        lab.controller.choose(live.id)
        #expect(session.chosen == chosen)
        try await lab.replay(fixture.next)
        #expect(abs(try #require(lab.top(of: answer.id)) - was) <= ChatLab.pixel)
        let finished = try #require(lab.controller.rows.last)
        lab.controller.choose(finished.id)
        #expect(session.chosen == chosen.union([finished.id]))
    }

    @Test("A chosen message that leaves the conversation is no longer counted")
    func messageGone() async throws {
        let lab = try ChatLab("share-gone", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let session = try await begin(lab, from: try #require(lab.controller.rows.last).id)
        lab.vm.applySnapshot(ChatLab.snapshot("share-gone", Array(fixture.history.prefix(8)), epoch: 2))
        await lab.pass(400)
        #expect(session.chosen.isEmpty)
    }

    @Test("Thinking and tool output have a menu without Share; the message has it")
    func menus() async throws {
        let lab = try ChatLab("share-menu", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.controller.onShare = { _ in }
        let row = try #require(lab.controller.rows.last)
        func titles(_ press: ChatPress) -> [String] {
            func walk(_ menu: UIMenu) -> [String] {
                menu.children.flatMap { ($0 as? UIMenu).map(walk) ?? [$0.title] }
            }
            return walk(lab.controller.rowMenu(row, link: nil, press: press))
        }
        #expect(titles(ChatPress(point: .zero)).last == L10n.t("common.share"))
        let thought = ChatRowLayout.Region(rect: .zero, title: "思考", text: "想法")
        #expect(!titles(ChatPress(point: .zero, region: thought)).contains(L10n.t("common.share")))
    }

    @Test("A picture that does not load is said, with nothing saved or sent, and the choice stays")
    func missingPicture() async throws {
        let entries: [ProjectedEntry] = [
            .user(ProjectedUserEntry(seq: 9000, id: "u", text: "看图")),
            .assistant(
                ProjectedAssistantEntry(
                    seq: 9001, id: "a",
                    parts: [.text(text: "![图](gooko://fs?kind=file&path=/Users/me/missing.png)")])),
        ]
        let lab = try ChatLab("share-missing", history: entries)
        defer { lab.close() }
        await lab.pass(800)
        let session = try await begin(lab, from: "a")
        session.run(.share)
        #expect(session.running == .share)
        for _ in 0..<200 where session.running != nil { try await Task.sleep(for: .milliseconds(20)) }
        #expect(session.problem == .missingPictures(1, .share))
        #expect(session.chosen == ["u", "a"])
    }
}
