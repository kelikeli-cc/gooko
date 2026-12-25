import Foundation
import Testing
import UIKit
@testable import Gooko

// Scroll lab: the real `ChatHistoryController` in a window, a made-up conversation, turns replayed the way the host
// streams them (deltas, stored messages, tools starting and ending), and what the reader sees checked on every frame:
// following the bottom, the row they read not moving, no on-screen text going blank, no rows overlapping. The desktop
// counterpart is `pnpm test:scroll` (apps/desktop/src/scrollLab).
//
// Time is the lab's: the list's animations run on a clock the lab steps a frame at a time, and each step of a reply
// waits until the list has committed it (`settled()`), so a scenario plays the same way on a busy machine. The screen
// is checked after every commit and every frame.
//
// `TEST_RUNNER_GOOKO_LAB_SHOTS=/tmp/dir` saves a screenshot at the moments a scenario names (`lab.shot(...)`).

// MARK: - Made-up conversation

/// A deterministic conversation: turns of a question, thinking and tools over two rounds, then a Markdown answer.
enum LabFixture {
    static let start: Double = 1_767_603_600_000  // 2026-01-05 09:00 UTC

    struct Turn {
        let user: ProjectedUserEntry
        /// Thinking, a line of text and two tool calls; then thinking and one more tool call.
        let rounds: [(assistant: ProjectedAssistantEntry, results: [ProjectedToolResultEntry])]
        let answer: ProjectedAssistantEntry
        var entries: [ProjectedEntry] {
            [.user(user)] + rounds.flatMap { [.assistant($0.assistant)] + $0.results.map { .toolResult($0) } }
                + [.assistant(answer)]
        }
    }

    static func imagePath(_ n: Int) -> String { "/Users/me/charts/chart-\(n).png" }

    static func answer(_ n: Int, long: Bool) -> String {
        var text = "## 结论 \(n)\n\n这一轮看完了。问题出在滚动位置的计算上：内容在读者上方变高时，偏移量没有跟着补。\n\n"
        text += "- 第一点：流式输出时，折叠的步骤会收起，高度变小。\n- 第二点：消息存下来后替换草稿，行的 id 变了。\n"
        text += "- 第三点：键盘升起时底部留白变大。\n\n"
        // Every fourth turn shows a picture from the host, whose size is known only once it loads.
        if n % 4 == 1 { text += "![图表 \(n)](gooko://fs?kind=file&path=\(imagePath(n)))\n\n" }
        text +=
            "```swift\nfunc keep(_ row: CGRect, in view: UIScrollView) {\n    view.contentOffset.y += row.minY - top\n}\n```\n\n"
        if long {
            text += "| 场景 | 之前 | 之后 |\n| --- | --- | --- |\n| 往上读 | 跳 | 稳 |\n| 折叠 | 闪 | 稳 |\n\n"
            text += (1...6).map { "补充说明 \($0)：这一段只是为了让回答足够长，长到需要滚动才能读完，好看清楚跟随和停住的区别。" }
                .joined(separator: "\n\n")
        }
        return text
    }

    /// Turn `n` with entries from `seq` on; returns the turn and the next free seq.
    static func turn(_ n: Int, seq: Int, long: Bool = true) -> (Turn, Int) {
        var s = seq
        func next() -> (Int, String, Double) {
            defer { s += 1 }
            return (s, "lab-\(s)", start + Double(s) * 4000)
        }
        let (us, uid, ut) = next()
        let user = ProjectedUserEntry(
            seq: us, id: uid, key: "k-\(uid)", timestamp: ut, text: "第 \(n) 个问题：帮我看看这个页面为什么会跳一下？")
        let (a1s, a1id, a1t) = next()
        let c1 = "call-\(n)-1"
        let c2 = "call-\(n)-2"
        let a1 = ProjectedAssistantEntry(
            seq: a1s, id: a1id, timestamp: a1t,
            parts: [
                .thinking(text: "先找到滚动相关的代码，看看提交时怎么保持位置。"),
                .text(text: "我先看看相关代码。"),
                .toolCall(
                    callId: c1, name: "bash", args: .object(["command": .string("rg -n contentOffset apps/ios")]),
                    step: ToolStepLabel(
                        verb: .search, target: "contentOffset · apps/ios", group: .search, activity: .search)),
                .toolCall(
                    callId: c2, name: "read", args: .object(["path": .string("ChatHistoryController.swift")]),
                    step: ToolStepLabel(
                        verb: .read, target: "ChatHistoryController.swift", group: .read, activity: .read)),
            ])
        let (r1s, r1id, r1t) = next()
        let r1 = ProjectedToolResultEntry(
            seq: r1s, id: r1id, timestamp: r1t, callId: c1, toolName: "bash", output: "12 matches")
        let (r2s, r2id, r2t) = next()
        let r2 = ProjectedToolResultEntry(
            seq: r2s, id: r2id, timestamp: r2t, callId: c2, toolName: "read", output: "1369 lines")
        let (a2s, a2id, a2t) = next()
        let c3 = "call-\(n)-3"
        let a2 = ProjectedAssistantEntry(
            seq: a2s, id: a2id, timestamp: a2t,
            parts: [
                .thinking(text: "找到了，改一下锚点的计算。"),
                .toolCall(
                    callId: c3, name: "edit", args: .object(["path": .string("ChatHistoryController.swift")]),
                    step: ToolStepLabel(verb: .edit, target: "ChatHistoryController.swift", activity: .edit)),
            ])
        let (r3s, r3id, r3t) = next()
        let r3 = ProjectedToolResultEntry(
            seq: r3s, id: r3id, timestamp: r3t, callId: c3, toolName: "edit", output: "ok")
        let (fs, fid, ft) = next()
        let final = ProjectedAssistantEntry(
            seq: fs, id: fid, timestamp: ft, parts: [.text(text: answer(n, long: long))])
        return (Turn(user: user, rounds: [(a1, [r1, r2]), (a2, [r3])], answer: final), s)
    }

    /// `turns` finished turns, then two more to replay (`next`, `after`).
    static func conversation(turns: Int = 14) -> (history: [ProjectedEntry], next: Turn, after: Turn) {
        var seq = 1
        var history: [ProjectedEntry] = []
        for n in 1...turns {
            let (t, s) = turn(n, seq: seq, long: n % 3 != 0)
            history += t.entries
            seq = s
        }
        let (next, s2) = turn(turns + 1, seq: seq)
        let (after, _) = turn(turns + 2, seq: s2)
        return (history, next, after)
    }
}

// MARK: - Lab

/// A clock the lab steps by hand: `advance()` is one 60 Hz frame for every animation running on it.
@MainActor
final class LabClock: ChatFrameClock {
    private(set) var now: CFTimeInterval = 1_000
    private var ticks: [Int: (CFTimeInterval) -> Void] = [:]
    private var nextId = 0

    func frames(_ tick: @escaping (CFTimeInterval) -> Void) -> () -> Void {
        let id = nextId
        nextId += 1
        ticks[id] = tick
        return { [weak self] in self?.ticks[id] = nil }
    }

    func scroll(_ view: UIScrollView, toY y: CGFloat) {
        view.setContentOffset(CGPoint(x: 0, y: y), animated: false)
    }

    func advance() {
        now += 1.0 / 60
        for (_, tick) in ticks.sorted(by: { $0.key < $1.key }) { tick(now) }
    }
}

/// One frame as the reader saw it.
struct LabFrame {
    let offset: CGFloat
    /// Distance from the bottom (0: at the bottom).
    let dist: CGFloat
    let gliding: Bool
    /// Rows with text on screen that showed none (a blank flash).
    let blank: [String]
    /// Rows drawn over one another.
    let overlaps: [String]
    /// Where tracked rows' tops were on screen.
    let tops: [String: CGFloat]
}

@MainActor
final class ChatLab {
    let appState = AppState()
    let vm: ConversationViewModel
    let window: UIWindow
    let controller: ChatHistoryController
    let cv: UICollectionView
    let layout: ChatListLayout
    let clock = LabClock()
    private(set) var frames: [LabFrame] = []
    private var recording = false
    /// Rows whose on-screen top every frame records.
    var tracked: [String] = []
    private let name: String
    private var bottomInset: CGFloat = 90
    /// Steps of turns replayed part way, by the turn's user message id: the next `replay` goes on from there.
    private var remaining: [String: [Step]] = [:]

    /// `load: false` leaves the conversation unloaded (a scenario loads it from the cache, then the host).
    init(_ name: String, history: [ProjectedEntry], total: Int? = nil, load: Bool = true) throws {
        self.name = name
        vm = ConversationViewModel(id: "lab-\(name)")
        if load { vm.applySnapshot(Self.snapshot(name, history, total: total)) }
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.backgroundColor = .systemBackground
        controller = ChatHistoryController(appState: appState, viewModel: vm, clock: clock)
        window.rootViewController = controller
        window.makeKeyAndVisible()
        controller.view.frame = window.bounds
        controller.view.layoutIfNeeded()
        controller.setInsets(top: 100, bottom: bottomInset)
        cv = try #require(controller.view.subviews.compactMap { $0 as? UICollectionView }.first)
        layout = try #require(cv.collectionViewLayout as? ChatListLayout)
        controller.onCommit = { [weak self] in self?.sampleIfRecording() }
    }

    static func snapshot(_ name: String, _ entries: [ProjectedEntry], total: Int? = nil, epoch: Int = 1)
        -> SnapshotPayload
    {
        SnapshotPayload(
            conversation: "lab-\(name)", epoch: epoch, seq: entries.last?.seq ?? 0, entries: entries,
            total: total ?? entries.count, state: .idle, draft: .empty, unsent: [])
    }

    /// The device turned: the window takes `size` and the bars their new heights.
    func resize(_ size: CGSize, top: CGFloat) {
        window.frame = CGRect(origin: .zero, size: size)
        controller.view.frame = window.bounds
        controller.view.layoutIfNeeded()
        controller.setInsets(top: top, bottom: bottomInset)
        sampleIfRecording()
    }

    func close() {
        controller.onCommit = nil
        window.isHidden = true
        window.rootViewController = nil
    }

    // MARK: Reading the screen

    var maxY: CGFloat {
        max(-cv.contentInset.top, layout.collectionViewContentSize.height + cv.contentInset.bottom - cv.bounds.height)
    }
    var dist: CGFloat { maxY - cv.contentOffset.y }

    func top(of id: String) -> CGFloat? {
        guard let index = controller.rows.firstIndex(where: { $0.id == id }), let frame = layout.frame(at: index) else {
            return nil
        }
        return frame.minY - cv.contentOffset.y
    }

    /// The first row showing below the top bar (the first owner's message with `userOnly`), and where its top is.
    func firstVisible(userOnly: Bool = false) throws -> (id: String, top: CGFloat) {
        let barBottom = cv.contentOffset.y + cv.contentInset.top
        for (index, row) in controller.rows.enumerated() {
            if userOnly, case .user = row.kind {} else if userOnly { continue }
            guard let frame = layout.frame(at: index), frame.maxY > barBottom + 1 else { continue }
            return (row.id, frame.minY - cv.contentOffset.y)
        }
        throw LabError.nothingOnScreen
    }

    /// One physical pixel: the most anything kept still or at the bottom may be off by.
    static let pixel: CGFloat = 1 / 3 + 0.001

    enum LabError: Error { case nothingOnScreen, noSuchStep(String) }

    /// Bitmap bytes held by every text view in the list (cells kept for reuse included).
    var heldBitmapBytes: Int {
        func walk(_ view: UIView) -> Int {
            view.subviews.reduce((view as? ChatBitmapView)?.heldBytes ?? 0) { $0 + walk($1) }
        }
        return walk(cv)
    }

    func rowFrame(_ id: String) -> CGRect? {
        controller.rows.firstIndex(where: { $0.id == id }).flatMap { layout.frame(at: $0) }
    }

    private func sample() -> LabFrame {
        let viewport = cv.bounds
        var blank: [String] = []
        var cells: [(id: String, frame: CGRect)] = []
        for case let cell as ChatRowCell in cv.visibleCells where !cell.isHidden {
            cells.append((cell.rowView.currentRowId, cell.frame))
            guard cell.frame.intersects(viewport) else { continue }
            for text in cell.rowView.visibleTextViews where text.bounds.height > 1 && text.bounds.width > 1 {
                let rect = text.convert(text.bounds, to: cv)
                if rect.intersects(viewport), !text.hasRenderedContent {
                    blank.append(cell.rowView.currentRowId)
                    break
                }
            }
        }
        cells.sort { $0.frame.minY < $1.frame.minY }
        var overlaps: [String] = []
        for i in cells.indices.dropFirst() where cells[i].frame.minY < cells[i - 1].frame.maxY - 0.5 {
            overlaps.append("\(cells[i - 1].id)/\(cells[i].id)")
        }
        var tops: [String: CGFloat] = [:]
        for id in tracked { tops[id] = top(of: id) }
        return LabFrame(
            offset: cv.contentOffset.y, dist: dist, gliding: controller.isGliding, blank: blank, overlaps: overlaps,
            tops: tops)
    }

    /// Records the screen after every commit and frame from now on (`frames` is reset).
    func record() {
        frames = []
        recording = true
    }

    func stopRecording() {
        recording = false
    }

    private func sampleIfRecording() {
        guard recording else { return }
        cv.layoutIfNeeded()
        frames.append(sample())
    }

    /// Waits until the list has committed every change made so far (a streamed draft included), and every bitmap asked
    /// for meanwhile is drawn and shown. Off the lab's clock, drawing takes real time, a busy machine's much more: had
    /// the lab's frames gone on without them, a text drawn ahead of the screen in time would show blank there. A text
    /// asked for only once on screen still shows blank until the next settle: the lab's frames do not wait for it.
    func settle() async {
        vm.flushPendingDraft()
        let renderer = ChatTextRenderer.shared
        let deadline = ContinuousClock.now + .seconds(10)
        while true {
            await controller.settled()
            // Done when no render is under way and their completions have run (they may ask for more, or commit).
            guard renderer.isRendering else { break }
            guard ContinuousClock.now < deadline else {
                Issue.record("settle: bitmaps still rendering after 10 s; blank frames from here on may be the wait's")
                break
            }
            try? await Task.sleep(for: .milliseconds(2))
        }
    }

    /// Lets `ms` of the lab's time pass: settles, then steps the list's animations a frame at a time.
    func pass(_ ms: Int) async {
        await settle()
        for _ in 0..<max(1, ms * 60 / 1000) {
            clock.advance()
            sampleIfRecording()
        }
        await settle()
    }

    /// Real time, for what runs on its own clock: UIKit's animated scrolls and the view model's own delays.
    func waitReal(_ ms: Int) async {
        try? await Task.sleep(for: .milliseconds(ms))
        await settle()
    }

    // MARK: Acting as the reader

    /// Scrolls by `dy` (negative: up) the way a drag does: it starts (stopping a glide), moves, and ends without a fling.
    func scroll(by dy: CGFloat) async {
        await scroll(toTop: cv.contentOffset.y + dy)
    }

    func scroll(toTop topY: CGFloat) async {
        controller.scrollViewWillBeginDragging(cv)
        cv.contentOffset.y = min(max(topY, -cv.contentInset.top), maxY)
        controller.scrollViewDidEndDragging(cv, willDecelerate: false)
        sampleIfRecording()
        await pass(60)
    }

    /// The composer area (composer, queue, keyboard) grows or shrinks to `bottom`.
    func setBottomInset(_ bottom: CGFloat) {
        bottomInset = bottom
        controller.setInsets(top: cv.contentInset.top - 16, bottom: bottom)
        sampleIfRecording()
    }

    /// Sends a message the way the composer does when idle: drawn at once, keyboard down, glide to the bottom.
    func send(_ turn: LabFixture.Turn, keyboardWasUp: Bool = false) {
        vm.addSending(key: "k-\(turn.user.id)", text: turn.user.text, files: [])
        if keyboardWasUp { setBottomInset(90) }
        controller.scrollToBottom()
    }

    // MARK: Replaying a turn

    struct Step {
        let tags: [String]
        let run: @MainActor (ChatLab) -> Void
    }

    private func live(_ event: [String: JSONValue]) {
        vm.applyLiveEvent(.object(event))
    }

    private func delta(_ kind: String, _ index: Int, _ text: String) {
        live([
            "type": .string("message_update"),
            "assistantMessageEvent": .object([
                "type": .string("\(kind)_delta"), "contentIndex": .number(Double(index)), "delta": .string(text),
            ]),
        ])
    }

    private static func chunks(_ text: String, _ count: Int) -> [String] {
        let chars = Array(text)
        let size = max(1, Int((Double(chars.count) / Double(count)).rounded(.up)))
        return stride(from: 0, to: chars.count, by: size).map { String(chars[$0..<min(chars.count, $0 + size)]) }
    }

    /// The turn as the host streams it. Tags name the moments scenarios act at.
    func steps(_ turn: LabFixture.Turn) -> [Step] {
        var steps: [Step] = []
        steps.append(
            Step(tags: ["user"]) { lab in
                lab.vm.applyEntry(.user(turn.user))
                lab.vm.applyState(ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil))
                lab.controller.isGenerating = true
            })
        var resultCount = 0
        let totalResults = turn.rounds.reduce(0) { $0 + $1.results.count }
        for (roundIndex, round) in turn.rounds.enumerated() {
            steps.append(
                Step(tags: ["round\(roundIndex + 1)"]) { lab in
                    lab.live(["type": .string("message_start"), "message": .object(["role": .string("assistant")])])
                })
            var index = 0
            for part in round.assistant.parts {
                switch part {
                case .thinking(let text):
                    for (i, piece) in Self.chunks(text, 3).enumerated() {
                        let at = index
                        steps.append(Step(tags: ["thinking\(i)"]) { lab in lab.delta("thinking", at, piece) })
                    }
                    index += 1
                case .text(let text):
                    let at = index
                    steps.append(Step(tags: ["text"]) { lab in lab.delta("text", at, text) })
                    index += 1
                case .toolCall:
                    break
                }
            }
            steps.append(Step(tags: ["stored"]) { lab in lab.vm.applyEntry(.assistant(round.assistant)) })
            for part in round.assistant.parts {
                guard case .toolCall(let callId, let name, let args, let step, _) = part else { continue }
                steps.append(
                    Step(tags: ["toolStart"]) { lab in
                        lab.live([
                            "type": .string("tool_execution_start"), "toolCallId": .string(callId),
                            "toolName": .string(name), "args": args, "step": step.wire,
                        ])
                    })
            }
            for result in round.results {
                resultCount += 1
                var tags = ["result\(resultCount)"]
                if resultCount == totalResults { tags.append("lastResult") }
                steps.append(
                    Step(tags: tags) { lab in
                        lab.live(["type": .string("tool_execution_end"), "toolCallId": .string(result.callId)])
                        lab.vm.applyEntry(.toolResult(result))
                    })
            }
        }
        steps.append(
            Step(tags: ["answerStart"]) { lab in
                lab.live(["type": .string("message_start"), "message": .object(["role": .string("assistant")])])
            })
        if case .text(let text) = turn.answer.parts.first {
            let pieces = Self.chunks(text, 6)
            for (i, piece) in pieces.enumerated() {
                steps.append(
                    Step(tags: ["answer\(i)"] + (i == pieces.count - 1 ? ["answerEnd"] : [])) { lab in
                        lab.delta("text", 0, piece)
                    })
            }
        }
        steps.append(Step(tags: ["answerStored"]) { lab in lab.vm.applyEntry(.assistant(turn.answer)) })
        steps.append(
            Step(tags: ["settle"]) { lab in
                lab.vm.applyState(.idle)
                lab.controller.isGenerating = false
            })
        return steps
    }

    /// Replays `turn` (stopping after the step tagged `until`), running `at[tag]` after the step with that tag. Each step
    /// is committed before `stepMs` of animation passes; `hurried` sends the steps without waiting for the list, the way
    /// tokens arrive faster than it lays them out.
    func replay(
        _ turn: LabFixture.Turn, until: String? = nil, stepMs: Int = 90, hurried: Bool = false,
        at: [String: @MainActor (ChatLab) async -> Void] = [:]
    ) async throws {
        var left = remaining.removeValue(forKey: turn.user.id) ?? steps(turn)
        for tag in at.keys where !left.contains(where: { $0.tags.contains(tag) }) { throw LabError.noSuchStep(tag) }
        while !left.isEmpty {
            let step = left.removeFirst()
            step.run(self)
            if hurried {
                vm.flushPendingDraft()
                await Task.yield()
                clock.advance()
                sampleIfRecording()
            } else {
                await pass(stepMs)
            }
            for tag in step.tags { await at[tag]?(self) }
            if let until, step.tags.contains(until) {
                remaining[turn.user.id] = left
                return
            }
        }
        await pass(300)
    }

    // MARK: Screenshots

    func shot(_ moment: String) {
        guard let dir = ProcessInfo.processInfo.environment["GOOKO_LAB_SHOTS"], !dir.isEmpty else { return }
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
        let image = renderer.image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: false) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: "\(dir)/\(name)-\(moment).png"))
    }
}

// MARK: - Checks

extension ChatLab {
    /// No blank text and no overlapping rows on any recorded frame.
    func expectCleanFrames(_ what: String, sourceLocation: SourceLocation = #_sourceLocation) {
        let blanks = frames.enumerated().filter { !$0.element.blank.isEmpty }
        #expect(
            blanks.isEmpty,
            "\(what): text blank on \(blanks.count)/\(frames.count) frames, first at frame \(blanks.first?.offset ?? -1): \(blanks.first?.element.blank ?? [])",
            sourceLocation: sourceLocation)
        let overlaps = frames.enumerated().filter { !$0.element.overlaps.isEmpty }
        #expect(
            overlaps.isEmpty,
            "\(what): rows overlapping on \(overlaps.count) frames: \(overlaps.first?.element.overlaps ?? [])",
            sourceLocation: sourceLocation)
    }

    /// At the bottom on every recorded frame that is not part of a glide.
    func expectFollowed(
        _ what: String, limit: CGFloat = ChatLab.pixel, sourceLocation: SourceLocation = #_sourceLocation
    ) {
        let off = frames.enumerated().filter { !$0.element.gliding && abs($0.element.dist) > limit }
        let worst = off.map(\.element.dist).max() ?? 0
        #expect(
            off.isEmpty,
            "\(what): off the bottom on \(off.count)/\(frames.count) frames (worst \(worst)pt, first at frame \(off.first?.offset ?? -1))",
            sourceLocation: sourceLocation)
    }

    /// `id`'s top stayed within `limit` of `top` on every recorded frame.
    func expectHeld(
        _ id: String, at top: CGFloat, _ what: String, limit: CGFloat = ChatLab.pixel,
        sourceLocation: SourceLocation = #_sourceLocation
    ) {
        let moved = frames.enumerated().compactMap { index, frame -> (Int, CGFloat)? in
            guard let now = frame.tops[id] else { return (index, .infinity) }
            return abs(now - top) > limit ? (index, now - top) : nil
        }
        #expect(
            moved.isEmpty,
            "\(what): \(id) moved on \(moved.count)/\(frames.count) frames (first at frame \(moved.first?.0 ?? -1) by \(moved.first?.1 ?? 0)pt, worst \(moved.map { abs($0.1) }.max() ?? 0)pt)",
            sourceLocation: sourceLocation)
    }
}

// MARK: - Scenarios

@Suite("Chat scroll lab", .serialized)
@MainActor
struct ChatScrollLabTests {
    let fixture = LabFixture.conversation()

    @Test("Opening a conversation lands at the bottom without a blank or a jump")
    func opensAtBottom() async throws {
        let lab = try ChatLab("open", history: fixture.history)
        defer { lab.close() }
        lab.record()
        await lab.pass(900)
        lab.stopRecording()
        lab.shot("opened")
        #expect(abs(lab.dist) <= ChatLab.pixel, "opens at the bottom (dist \(lab.dist))")
        // The first frames may show nothing yet; once rows are there, they are at the bottom and drawn.
        let shown = lab.frames.drop { $0.offset == lab.frames.first?.offset && $0.dist > 2 }
        let off = shown.filter { $0.dist > 2 }
        #expect(
            off.isEmpty, "once shown, never off the bottom: \(off.count) frames, worst \(off.map(\.dist).max() ?? 0)")
        lab.expectCleanFrames("open")
    }

    @Test("Sent and left alone: it follows the reply to its end")
    func sentAndFollowed() async throws {
        let lab = try ChatLab("follow", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.send(fixture.next)
        try await lab.replay(
            fixture.next, at: ["lastResult": { $0.shot("steps") }, "answer3": { $0.shot("answering") }])
        lab.stopRecording()
        lab.shot("settled")
        lab.expectFollowed("follow")
        lab.expectCleanFrames("follow")
        #expect(abs(lab.dist) <= ChatLab.pixel)
    }

    @Test("Sent with the keyboard up: the keyboard going down and the glide land together at the bottom")
    func sentWithKeyboardUp() async throws {
        let lab = try ChatLab("keyboard-send", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.setBottomInset(390)
        await lab.pass(400)
        #expect(abs(lab.dist) <= ChatLab.pixel, "the keyboard coming up keeps the bottom (dist \(lab.dist))")
        lab.record()
        lab.send(fixture.next, keyboardWasUp: true)
        try await lab.replay(fixture.next, until: "round1")
        await lab.pass(400)
        lab.stopRecording()
        lab.expectFollowed("keyboard down while sending")
        lab.expectCleanFrames("keyboard down while sending")
    }

    @Test("Reading earlier messages while the reply streams and folds: the row read never moves")
    func readingEarlierHolds() async throws {
        let lab = try ChatLab("read-earlier", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "thinking1")
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        try await lab.replay(fixture.next, at: [:])
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "reading earlier")
        lab.expectCleanFrames("reading earlier")
        #expect(lab.dist > 400, "still away from the bottom")
    }

    @Test("A little above the bottom, watching the steps, as the answer starts: nothing above moves as they close")
    func watchingStepsClose() async throws {
        let lab = try ChatLab("steps-close", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        var was: (id: String, top: CGFloat)?
        try await lab.replay(fixture.next, until: "lastResult")
        await lab.scroll(by: -120)
        let rows = lab.controller.rows
        // The row above the live turn (the owner's message) is what the reader keeps their eye on.
        if let userIndex = rows.lastIndex(where: { if case .user = $0.kind { true } else { false } }) {
            let id = rows[userIndex].id
            was = (id, lab.top(of: id) ?? 0)
        }
        let watched = try #require(was)
        lab.tracked = [watched.id]
        lab.shot("watching")
        lab.record()
        try await lab.replay(fixture.next, at: ["answer1": { $0.shot("answer-started") }])
        lab.stopRecording()
        lab.shot("folded")
        lab.expectHeld(watched.id, at: watched.top, "steps closing")
        lab.expectCleanFrames("steps closing")
    }

    @Test("Opening and closing a past turn's steps while reading: the tapped row keeps its top")
    func toggleWhileReading() async throws {
        let lab = try ChatLab("toggle", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1800)
        let rows = lab.controller.rows
        let candidates = rows.compactMap { row -> (String, String)? in
            guard row.stepsAside, let top = lab.top(of: row.id), top > 120, top < 700 else { return nil }
            return (row.id, row.asideKey)
        }
        let (rowId, key) = try #require(candidates.first, "a past turn with steps on screen")
        let before = try #require(lab.top(of: rowId))
        lab.tracked = [rowId]
        lab.record()
        lab.controller.perform(.toggle(key), rowId: rowId)
        await lab.pass(500)
        lab.shot("opened")
        lab.controller.perform(.toggle(key), rowId: rowId)
        await lab.pass(500)
        lab.stopRecording()
        lab.expectHeld(rowId, at: before, "toggling steps")
        lab.expectCleanFrames("toggling steps")
    }

    @Test("The steps of an earlier reply, opened from its menu, come on screen under it")
    func stepsFromTheMenu() async throws {
        let lab = try ChatLab("menu-steps", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1800)
        let bottom = lab.controller.collectionView.bounds.height
        // Its end is below the screen: opened there, the steps would not be seen.
        let cut = lab.controller.rows.last { row in
            guard row.stepsAside, let top = lab.top(of: row.id), let layout = lab.controller.displayed[row.id] else {
                return false
            }
            return top < bottom - 60 && top + layout.height > bottom
        }
        let row = try #require(cut, "an earlier reply that ends below the screen")
        lab.controller.showSteps(of: row)
        await lab.settle()
        lab.shot("opened")
        let top = try #require(lab.top(of: row.id)) + (lab.controller.displayed[row.id]?.asideTop ?? .infinity)
        #expect(top > 100 && top < bottom - 100, "the steps start at \(top)")
    }

    @Test("Reading the latest reply when another turn begins: it stays, and so does the line of its steps")
    func newTurnWhileReading() async throws {
        let lab = try ChatLab("line-stays", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -150)
        let latest = lab.controller.rows.last(where: \.isLatestTurn)
        let reply = try #require(latest)
        let before = try #require(lab.top(of: reply.id))
        let height = lab.controller.displayed[reply.id]?.height
        lab.tracked = [reply.id]
        lab.record()
        try await lab.replay(fixture.next, at: [:])
        lab.stopRecording()
        lab.expectHeld(reply.id, at: before, "a newer turn")
        #expect(lab.controller.displayed[reply.id]?.height == height)
    }

    @Test("Reading earlier messages, then sending: it glides down and follows the reply")
    func sendWhileReading() async throws {
        let lab = try ChatLab("send-reading", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -2200)
        #expect(lab.dist > 1500)
        lab.record()
        lab.send(fixture.next)
        await lab.pass(1000)
        #expect(abs(lab.dist) <= ChatLab.pixel, "glided to the bottom (dist \(lab.dist))")
        try await lab.replay(fixture.next)
        lab.stopRecording()
        lab.expectFollowed("send while reading")
        lab.expectCleanFrames("send while reading")
    }

    @Test("Scrolled up during the reply, then the scroll-to-bottom button: back down, following again")
    func upThenBottomButton() async throws {
        let lab = try ChatLab("button", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        try await lab.replay(fixture.next, until: "result1")
        await lab.scroll(by: -900)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        try await lab.replay(fixture.next, until: "result3")
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "up during the reply")
        lab.tracked = []
        lab.controller.scrollToBottom()
        await lab.pass(1000)
        #expect(abs(lab.dist) <= ChatLab.pixel, "the button brings it down (dist \(lab.dist))")
        lab.record()
        try await lab.replay(fixture.next)
        lab.stopRecording()
        lab.expectFollowed("after the button")
        lab.expectCleanFrames("after the button")
    }

    @Test("A message queued during the reply: the dock grows, the bottom stays in view")
    func queuedDuringReply() async throws {
        let lab = try ChatLab("queued", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.send(fixture.next)
        lab.record()
        try await lab.replay(
            fixture.next,
            at: [
                "result2": { lab in
                    lab.vm.applyLiveEvent(
                        .object([
                            "type": .string("gooko_dock"),
                            "dock": .object([
                                "queue": .array([
                                    .object([
                                        "id": .string("q1"), "mode": .string("follow_up"),
                                        "text": .string("顺便看看设置页"), "createdAt": .number(LabFixture.start),
                                    ])
                                ]),
                                "handoff": .array([]), "notes": .array([]), "attention": .array([]),
                                "notices": .array([]),
                            ]),
                        ]))
                    // The queue dock above the composer.
                    lab.setBottomInset(150)
                },
                "answerStored": { $0.shot("queued") },
            ])
        lab.stopRecording()
        lab.expectFollowed("queued during the reply")
        lab.expectCleanFrames("queued during the reply")
    }

    @Test("Stopped mid-reply: at the bottom it stays there; reading above, nothing moves")
    func stoppedMidway() async throws {
        for reading in [false, true] {
            let lab = try ChatLab("stopped-\(reading)", history: fixture.history)
            defer { lab.close() }
            await lab.pass(800)
            lab.send(fixture.next)
            try await lab.replay(fixture.next, until: "result2")
            var was: (id: String, top: CGFloat)?
            if reading {
                await lab.scroll(by: -700)
                was = try lab.firstVisible()
                lab.tracked = [was!.id]
            }
            lab.record()
            // Stopped: streaming ends with the draft still there; it clears after a moment.
            lab.vm.applyState(.idle)
            lab.controller.isGenerating = false
            await lab.waitReal(1400)  // the view model clears a stopped draft after 1.2 s of its own time
            lab.stopRecording()
            lab.shot("stopped")
            if let was {
                lab.expectHeld(was.id, at: was.top, "stopped while reading")
            } else {
                lab.expectFollowed("stopped at the bottom")
            }
            lab.expectCleanFrames("stopped (reading: \(reading))")
        }
    }

    @Test("Two messages in a row at the bottom")
    func twoInARow() async throws {
        let lab = try ChatLab("two", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.send(fixture.next)
        try await lab.replay(fixture.next)
        lab.send(fixture.after)
        try await lab.replay(fixture.after)
        lab.stopRecording()
        lab.expectFollowed("two in a row")
        lab.expectCleanFrames("two in a row")
    }

    @Test("The keyboard coming up and going down while reading keeps the passage read on screen")
    func keyboardWhileReading() async throws {
        let lab = try ChatLab("keyboard-read", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        lab.setBottomInset(390)
        await lab.pass(500)
        lab.setBottomInset(90)
        await lab.pass(500)
        lab.stopRecording()
        let end = try #require(lab.top(of: was.id))
        #expect(
            abs(end - was.top) <= ChatLab.pixel, "back where it was once the keyboard is down (\(was.top) → \(end))")
        lab.expectCleanFrames("keyboard while reading")
    }

    @Test("An older page arriving while reading near the top, and at the very top: the row read stays")
    func olderPageArrives() async throws {
        for atTop in [false, true] {
            let all = fixture.history
            let lab = try ChatLab("older-\(atTop)", history: Array(all.suffix(all.count - 40)), total: all.count)
            defer { lab.close() }
            await lab.pass(900)
            await lab.scroll(toTop: -lab.cv.contentInset.top + (atTop ? 0 : 400))
            // The page ends mid-turn: the turn's first row merges with what arrives (a new id), so watch a message.
            let was = try lab.firstVisible(userOnly: true)
            lab.tracked = [was.id]
            lab.record()
            await lab.vm.prependHistoryOffMain(Array(all.prefix(40)))
            await lab.pass(500)
            lab.stopRecording()
            lab.expectHeld(was.id, at: was.top, atTop ? "older page at the top" : "older page near the top")
            lab.expectCleanFrames("older page (at top: \(atTop))")
        }
    }

    @Test("Jumping to an older message (a search result) lands on it, drawn")
    func jumpToMessage() async throws {
        let lab = try ChatLab("jump", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let target = try #require(
            fixture.history.compactMap { if case .user(let u) = $0 { u.id } else { nil } }.dropFirst(3).first)
        lab.record()
        lab.controller.jumpToRow(id: target)
        await lab.waitReal(500)  // the jump is a UIKit animated scroll
        lab.stopRecording()
        lab.shot("landed")
        let top = try #require(lab.top(of: target))
        let visible = lab.cv.bounds.height - lab.cv.contentInset.top - lab.cv.contentInset.bottom
        #expect(top > lab.cv.contentInset.top && top < lab.cv.contentInset.top + visible, "on screen (top \(top))")
        lab.expectCleanFrames("jump to message")
    }

    @Test(
        "Opened from the cache, then the host's snapshot with what came meanwhile: still at the bottom, nothing blank")
    func cacheThenSnapshot() async throws {
        let all = fixture.history + fixture.next.entries
        let lab = try ChatLab("cache", history: [], load: false)
        defer { lab.close() }
        lab.record()
        await lab.vm.applyCachedSnapshot(
            CachedHistorySlice(epoch: 1, total: fixture.history.count, entries: fixture.history))
        await lab.pass(600)
        lab.shot("cached")
        #expect(abs(lab.dist) <= ChatLab.pixel, "the cached history opens at the bottom (dist \(lab.dist))")
        let cachedFrames = lab.frames.count
        _ = await lab.vm.applySnapshotOffMain(ChatLab.snapshot("cache", all))
        await lab.pass(700)
        lab.stopRecording()
        lab.shot("snapshot")
        #expect(abs(lab.dist) <= ChatLab.pixel, "the snapshot keeps the bottom (dist \(lab.dist))")
        let after = lab.frames.dropFirst(cachedFrames).filter { !$0.gliding && $0.dist > 2 }
        #expect(
            after.isEmpty,
            "off the bottom on \(after.count) frames as the snapshot lands, worst \(after.map(\.dist).max() ?? 0)")
        lab.expectCleanFrames("cache then snapshot")
    }

    @Test(
        "Back online while reading: the host's fresh snapshot (with what came meanwhile) leaves the row read in place")
    func resubscribeWhileReading() async throws {
        let lab = try ChatLab("resubscribe", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        _ = await lab.vm.applySnapshotOffMain(ChatLab.snapshot("resubscribe", fixture.history + fixture.next.entries))
        await lab.pass(700)
        lab.stopRecording()
        lab.expectHeld(was.id, at: was.top, "fresh snapshot while reading")
        lab.expectCleanFrames("fresh snapshot while reading")
    }

    @Test(
        "Turning the device while reading and at the bottom: the row read stays at the top, the bottom stays the bottom"
    )
    func rotate() async throws {
        let lab = try ChatLab("rotate", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.resize(CGSize(width: 852, height: 393), top: 60)
        await lab.pass(700)
        lab.stopRecording()
        lab.shot("landscape-bottom")
        #expect(abs(lab.dist) <= ChatLab.pixel, "landscape keeps the bottom (dist \(lab.dist))")
        lab.expectCleanFrames("turned at the bottom")
        lab.resize(CGSize(width: 393, height: 852), top: 100)
        await lab.pass(700)
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.record()
        lab.resize(CGSize(width: 852, height: 393), top: 60)
        await lab.pass(700)
        lab.stopRecording()
        lab.shot("landscape-reading")
        let now = try lab.firstVisible()
        #expect(now.id == was.id, "the same row at the top after turning (\(was.id) → \(now.id))")
        lab.expectCleanFrames("turned while reading")
    }

    @Test(
        "The window gets shorter or taller with the same bars (split view, Stage Manager): bottom kept, row read kept")
    func heightOnly() async throws {
        let lab = try ChatLab("height", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.resize(CGSize(width: 393, height: 600), top: 100)
        await lab.pass(300)
        #expect(abs(lab.dist) <= ChatLab.pixel, "shorter keeps the bottom (dist \(lab.dist))")
        lab.resize(CGSize(width: 393, height: 852), top: 100)
        await lab.pass(300)
        #expect(abs(lab.dist) <= ChatLab.pixel, "taller keeps the bottom (dist \(lab.dist))")
        lab.stopRecording()
        lab.expectCleanFrames("resized at the bottom")
        await lab.scroll(by: -1500)
        let was = try lab.firstVisible()
        lab.tracked = [was.id]
        lab.record()
        lab.resize(CGSize(width: 393, height: 600), top: 100)
        await lab.pass(300)
        lab.stopRecording()
        let end = try #require(lab.top(of: was.id))
        #expect(abs(end - was.top) <= ChatLab.pixel, "the row read stays (\(was.top) → \(end))")
        lab.expectCleanFrames("resized while reading")
    }

    @Test(
        "Reading a very long stored answer top to bottom twice: never blank, and only what is near the screen is held")
    func longAnswerRead() async throws {
        let (base, seq) = LabFixture.turn(99, seq: 10_000)
        let long = (1...140).map { "第 \($0) 段：很长的回答会分成多条位图来画，往上往下读的时候，离开屏幕的要放掉，回来的要接得上，不能闪白。" }
            .joined(separator: "\n\n")
        let turn = LabFixture.Turn(
            user: base.user, rounds: base.rounds,
            answer: ProjectedAssistantEntry(seq: seq, id: "lab-long", parts: [.text(text: long)]))
        let lab = try ChatLab("long-read", history: fixture.history + turn.entries)
        defer { lab.close() }
        await lab.pass(800)
        await lab.waitReal(150)
        let start = lab.heldBitmapBytes
        let answer = try #require(lab.controller.rows.last?.id)
        let top = try #require(lab.rowFrame(answer)).minY - lab.cv.contentInset.top
        var peak = start
        lab.record()
        for _ in 0..<2 {
            for target in stride(from: lab.cv.contentOffset.y, through: top, by: -500) + [top] {
                await lab.scroll(toTop: target)
                await lab.waitReal(25)
                peak = max(peak, lab.heldBitmapBytes)
            }
            for target in stride(from: top, through: lab.maxY, by: 500) + [lab.maxY] {
                await lab.scroll(toTop: target)
                await lab.waitReal(25)
                peak = max(peak, lab.heldBitmapBytes)
            }
        }
        lab.stopRecording()
        await lab.waitReal(150)
        let end = lab.heldBitmapBytes
        let mb = { (bytes: Int) in String(format: "%.1f MB", Double(bytes) / 1_048_576) }
        print("long-read held: start \(mb(start)), peak \(mb(peak)), end \(mb(end))")
        #expect(peak < 40 * 1_048_576, "held at most \(mb(peak)) while reading")
        #expect(end < start + 4 * 1_048_576, "back near the start once at the bottom again (\(mb(start)) → \(mb(end)))")
        lab.expectCleanFrames("reading a long answer")
    }

    // 140 paragraphs: one row's bitmaps outgrow the text cache, so some on screen are let go before they are shown.
    @Test("A very long answer streaming at the bottom: followed, never blank")
    func longAnswerStreams() async throws {
        let (base, seq) = LabFixture.turn(99, seq: 10_000)
        let long = (1...140).map { "第 \($0) 段：很长的回答会分成多条位图来画，流式输出时每一条都要接得上，不能闪白。" }.joined(separator: "\n\n")
        let turn = LabFixture.Turn(
            user: base.user, rounds: base.rounds,
            answer: ProjectedAssistantEntry(seq: seq, id: "lab-long", parts: [.text(text: long)]))
        let lab = try ChatLab("long", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.send(turn)
        try await lab.replay(turn, at: ["answer3": { $0.shot("streaming") }])
        lab.stopRecording()
        lab.shot("settled")
        lab.expectFollowed("long answer")
        lab.expectCleanFrames("long answer")
    }

    @Test("Tokens faster than layout: the answer keeps up at the bottom without a blank")
    func fastStream() async throws {
        let lab = try ChatLab("fast", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.send(fixture.next)
        try await lab.replay(fixture.next, hurried: true)
        await lab.pass(500)
        lab.stopRecording()
        lab.expectFollowed("fast stream")
        lab.expectCleanFrames("fast stream")
        #expect(abs(lab.dist) <= ChatLab.pixel)
    }

    /// The row holding turn `n`'s answer, and the row after it.
    private func answerRow(_ lab: ChatLab, turn n: Int) throws -> (id: String, next: String) {
        let path = LabFixture.imagePath(n)
        let index = try #require(
            lab.controller.rows.firstIndex { row in
                guard case .assistant(let segments, _, _, _, _, _, _, _) = row.kind else { return false }
                return "\(segments)".contains(path)
            }, "turn \(n)'s answer is a row")
        let rows = lab.controller.rows
        return (rows[index].id, rows[min(index + 1, rows.count - 1)].id)
    }

    @Test("A picture above the reader learns its size: the row read stays put")
    func imageSizeAboveReader() async throws {
        let lab = try ChatLab("image-above", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        let (_, next) = try answerRow(lab, turn: 9)
        let rowIndex = try #require(lab.controller.rows.firstIndex { $0.id == next })
        let frame = try #require(lab.layout.frame(at: rowIndex))
        await lab.scroll(toTop: frame.minY - lab.cv.contentInset.top - 40)
        let was = try #require(lab.top(of: next))
        lab.tracked = [next]
        lab.record()
        lab.controller.imageLoaded(
            CGSize(width: 800, height: 1200), for: .fs(path: LabFixture.imagePath(9)))
        await lab.pass(300)
        lab.stopRecording()
        lab.expectHeld(next, at: was, "picture sized above")
        lab.expectCleanFrames("picture sized above")
    }

    @Test("A picture in the latest answer learns its size at the bottom: still at the bottom")
    func imageSizeAtBottom() async throws {
        let lab = try ChatLab("image-bottom", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        _ = try answerRow(lab, turn: 13)
        lab.record()
        lab.controller.imageLoaded(
            CGSize(width: 800, height: 1200), for: .fs(path: LabFixture.imagePath(13)))
        await lab.pass(600)
        lab.stopRecording()
        lab.expectFollowed("picture sized at the bottom")
        lab.expectCleanFrames("picture sized at the bottom")
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
    }

    @Test("Text size changes while reading: the same row stays at the top")
    func textSizeWhileReading() async throws {
        let lab = try ChatLab("text-size", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        await lab.scroll(by: -1500)
        // Bring an owner's message to just under the bar: with a long answer filling the screen, the first one below
        // the bar can sit off screen, and the list rightly holds what is shown instead.
        let below = try lab.firstVisible(userOnly: true)
        await lab.scroll(by: below.top - lab.cv.contentInset.top - 40)
        let was = try lab.firstVisible(userOnly: true)
        lab.tracked = [was.id]
        lab.record()
        lab.window.traitOverrides.preferredContentSizeCategory = .extraExtraLarge
        await lab.pass(600)
        lab.stopRecording()
        lab.shot("larger")
        lab.expectHeld(was.id, at: was.top, "text size while reading")
        lab.expectCleanFrames("text size while reading")
        lab.window.traitOverrides.remove(UITraitPreferredContentSizeCategory.self)
    }

    @Test("Text size changes at the bottom: still at the bottom")
    func textSizeAtBottom() async throws {
        let lab = try ChatLab("text-size-bottom", history: fixture.history)
        defer { lab.close() }
        await lab.pass(800)
        lab.record()
        lab.window.traitOverrides.preferredContentSizeCategory = .extraExtraLarge
        await lab.pass(600)
        lab.stopRecording()
        #expect(abs(lab.dist) <= ChatLab.pixel, "at the bottom (dist \(lab.dist))")
        lab.expectCleanFrames("text size at the bottom")
        lab.window.traitOverrides.remove(UITraitPreferredContentSizeCategory.self)
    }

    @Test("The context is compacted mid-reply: at the bottom it follows; reading above, nothing moves")
    func compaction() async throws {
        for reading in [false, true] {
            let lab = try ChatLab("compaction-\(reading)", history: fixture.history)
            defer { lab.close() }
            await lab.pass(800)
            lab.send(fixture.next)
            try await lab.replay(fixture.next, until: "result2")
            var was: (id: String, top: CGFloat)?
            if reading {
                await lab.scroll(by: -900)
                was = try lab.firstVisible()
                lab.tracked = [was!.id]
            }
            lab.record()
            lab.vm.applyLiveEvent(.object(["type": .string("compaction_start"), "reason": .string("threshold")]))
            await lab.pass(400)
            lab.shot("compacting")
            lab.vm.applyLiveEvent(.object(["type": .string("compaction_end")]))
            await lab.pass(400)
            try await lab.replay(fixture.next)
            lab.stopRecording()
            if let was {
                lab.expectHeld(was.id, at: was.top, "compaction while reading")
            } else {
                lab.expectFollowed("compaction at the bottom")
            }
            lab.expectCleanFrames("compaction (reading: \(reading))")
        }
    }
}
