import Foundation
import Testing
import UIKit
@testable import Gooko

@Suite("Live process block: a running tool's output under its own row")
struct ProcessLiveTests {
    private static let t0: Double = 1_700_000_000_000
    private let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))

    private func tool(
        _ id: String, words: String = "运行 slow.sh", running: Bool = true, startedAt: Double? = ProcessLiveTests.t0,
        tail: String? = nil
    ) -> ProcessStep {
        let label = ToolStepLabel(verb: .run, target: "./\(words.dropFirst(3))", activity: .script)
        return .tool(
            id: id, name: "bash", summary: words, isError: false, output: nil, isRunning: running,
            detail: ToolStepDetail(label: label, input: "", tail: tail, startedAt: startedAt))
    }

    private func layout(
        _ steps: [ProcessStep], streaming: Bool = true, expanded: Set<String> = [], collapsed: Set<String> = [],
        tails: Set<String> = [], elapsedSec: Int? = nil
    ) -> ChatRowLayout {
        let row = ChatRow(
            id: streaming ? "live-draft" : "turn-1",
            kind: .assistant(
                segments: [.process(id: "p", steps: steps)], toolImages: [], stop: nil,
                files: [:], streaming: streaming),
            gapAbove: 0
        )
        return ChatRowLayoutEngine.layout(
            row,
            context: ChatLayoutContext(
                width: 393, palette: palette, expanded: expanded, collapsed: collapsed, tails: tails,
                elapsedSec: elapsedSec))
    }

    private func texts(_ layout: ChatRowLayout) -> [String] {
        layout.nodes.compactMap { if case .text(_, let text) = $0 { text.attributed.string } else { nil } }
    }

    @Test("The line stays hidden during a tool's first second and shows the latest output after it")
    func tailWaitsOneSecond() {
        let t0 = Self.t0
        #expect(ProcessLive.tailLine(now: t0 + 300, startedAt: t0, isRunning: true, tail: "line 1") == nil)
        #expect(ProcessLive.tailLine(now: t0 + 999, startedAt: t0, isRunning: true, tail: "line 1") == nil)
        #expect(ProcessLive.tailLine(now: t0 + 1_000, startedAt: t0, isRunning: true, tail: "line 1") == "line 1")
        #expect(
            ProcessLive.tailLine(now: t0 + 4_200, startedAt: t0, isRunning: true, tail: "line 3\nline 4\n") == "line 4")
    }

    @Test("No output, a finished tool or an unknown start shows no line")
    func tailNeedsOutputAndARunningTool() {
        let t0 = Self.t0
        #expect(ProcessLive.tailLine(now: t0 + 5_000, startedAt: t0, isRunning: true, tail: nil) == nil)
        #expect(ProcessLive.tailLine(now: t0 + 5_000, startedAt: t0, isRunning: true, tail: "  \n") == nil)
        #expect(ProcessLive.tailLine(now: t0 + 5_000, startedAt: t0, isRunning: false, tail: "done") == nil)
        #expect(ProcessLive.tailLine(now: t0 + 5_000, startedAt: nil, isRunning: true, tail: "line") == nil)
    }

    @Test(
        "Two tools running at once each decide for themselves; the next wake-up is the earliest threshold still ahead")
    func twoToolsRunning() {
        let t0 = Self.t0
        let steps: [ProcessStep] = [
            .thinking(id: "th", text: "先跑两个命令"),
            tool("slow", startedAt: t0, tail: "slow 2"),
            tool("late", startedAt: t0 + 1_500, tail: "late 1"),
            tool("done", running: false, startedAt: t0, tail: "x"),
        ]
        #expect(ProcessLive.tailIds(now: t0 + 500, steps: steps) == [])
        #expect(ProcessLive.nextTailAt(now: t0 + 500, steps: steps) == t0 + 1_000)
        #expect(ProcessLive.tailIds(now: t0 + 2_000, steps: steps) == ["slow"])
        #expect(ProcessLive.nextTailAt(now: t0 + 2_000, steps: steps) == t0 + 2_500)
        #expect(ProcessLive.tailIds(now: t0 + 2_600, steps: steps) == ["slow", "late"])
        #expect(ProcessLive.nextTailAt(now: t0 + 2_600, steps: steps) == nil)
    }

    @Test("The line under the steps says what the turn is working on: the heading of the thought before its tools")
    func statusLineThought() {
        let thought = ProcessStep.thinking(id: "th", text: "**Plan the run**\nStart with the build.")
        // One tool after a thought, then two tools after one thought, the first of them already done.
        #expect(ProcessLive.statusLine(live: true, steps: [thought, tool("a", tail: "a 1")]) == "Plan the run")
        #expect(
            ProcessLive.statusLine(live: true, steps: [thought, tool("a", tail: "a 1"), tool("b", tail: "b 3")])
                == "Plan the run")
        #expect(
            ProcessLive.statusLine(live: true, steps: [thought, tool("a", running: false), tool("b", tail: "b 3")])
                == "Plan the run")
        // No thought at all, or narration between: nothing, never the tool's words or output.
        #expect(ProcessLive.statusLine(live: true, steps: [tool("a", tail: "a 1")]) == nil)
        #expect(
            ProcessLive.statusLine(live: true, steps: [tool("a", running: false), tool("b", running: false)]) == nil)
        #expect(
            ProcessLive.statusLine(
                live: true, steps: [thought, .narration(id: "n", text: "先看看"), tool("a", tail: "a 1")]) == nil)
        // A row already showing the thought whole is not repeated.
        #expect(
            ProcessLive.statusLine(
                live: true, steps: [thought, tool("a")], shownThoughts: ["**Plan the run**\nStart with the build."])
                == nil)
        // Between steps (the tool finished, the next message has not started): still the latest thought.
        #expect(ProcessLive.statusLine(live: true, steps: [thought, tool("a", running: false)]) == "Plan the run")
        // A live streaming thought last: shown on the status line (never as a truncated timeline row), waiting for complete heading/sentence.
        #expect(ProcessLive.statusLine(live: true, steps: [thought]) == "Plan the run")
        L10n.withLanguage(.en) {
            #expect(
                ProcessLive.statusLine(live: true, steps: [.thinking(id: "th", text: "Half typed without punctuation")])
                    == "Thinking…")
            #expect(
                ProcessLive.statusLine(live: true, steps: [.thinking(id: "th", text: "First sentence done. More")])
                    == "First sentence done.")
        }
        // Narration last: its row says it.
        #expect(
            ProcessLive.statusLine(
                live: true, steps: [thought, tool("a", running: false), .narration(id: "n", text: "查完了")]) == nil)
        // A finished or history turn: nothing.
        #expect(ProcessLive.statusLine(live: false, steps: [thought, tool("a", running: false)]) == nil)
    }

    @Test("A retry, compaction or stopped note stands alone: no line with it")
    func statusLineYieldsToIndicator() {
        let thought = ProcessStep.thinking(id: "th", text: "**Plan the run**\nStart with the build.")
        #expect(ProcessLive.statusLine(live: true, steps: [thought, tool("a", tail: "a 1")], indicator: true) == nil)
        #expect(
            ProcessLive.statusLine(live: true, steps: [thought, tool("a", running: false)], indicator: true) == nil)
        // A compaction label under the live turn takes the line out of its block.
        let long = "**Plan the run**\n" + String(repeating: "Start with the build and then compare. ", count: 5)
        let item = DisplayItem.assistant(
            id: "t",
            segments: [.process(id: "p", steps: [.thinking(id: "th", text: long), tool("a", running: false)])],
            toolImages: [], stop: nil, files: [:], durationMs: nil)
        let context = ChatLayoutContext(width: 393, palette: palette, expanded: [])
        let working = ChatRow.rows(items: [item], draft: [], isGenerating: true)
        #expect(texts(ChatRowLayoutEngine.layout(working[0], context: context)).contains("Plan the run"))
        let compacting = ChatRow.rows(items: [item], draft: [], isGenerating: true, isCompacting: true)
        #expect(!texts(ChatRowLayoutEngine.layout(compacting[0], context: context)).contains("Plan the run"))
    }

    @Test("A thought's line is its heading, else its first sentence, without Markdown")
    func thoughtLineHeadingOrSentence() {
        #expect(ProcessLive.thoughtLine("**Checking the layout**\nThe rows") == "Checking the layout")
        #expect(ProcessLive.thoughtLine("Run the `tests` next. Then lint.") == "Run the tests next.")
        #expect(ProcessLive.thoughtLine("先跑测试。再看结果") == "先跑测试。")
        #expect(ProcessLive.thoughtLine(String(repeating: "a", count: 100)).count == 80)
        #expect(ProcessLive.thoughtLine("  ") == "")
    }

    @Test(
        "Thoughts before tools fold into those tool rows, keeping the live timeline compact regardless of thought length"
    )
    func expandedThoughtHeadingNotRepeated() {
        let long = "**Plan the run**\n" + String(repeating: "Start with the build and then compare. ", count: 5)
        let withLong = layout([.thinking(id: "th", text: long), tool("a", words: "运行 a.sh", tail: "a 1")])
        #expect(texts(withLong).filter { $0 == "Plan the run" }.count == 1)
        let short = layout([.thinking(id: "th", text: "Plan the run."), tool("a", words: "运行 a.sh", tail: "a 1")])
        #expect(texts(short).filter { $0 == "Plan the run." }.count == 1)
        // Folding thoughts into the following tool keeps both blocks identically compact while live.
        #expect(short.height == withLong.height)
        // Expanding the tool row reveals its folded thought inside the detail card.
        let openedTool = layout(
            [.thinking(id: "th", text: long), tool("a", words: "运行 a.sh", tail: "a 1")], expanded: ["tool:a"])
        #expect(openedTool.height > withLong.height)
        #expect(texts(openedTool).contains { $0.contains("Start with the build") })
    }

    @Test("Expanded, the output sits under its tool's row once, and the row grows by exactly that one line")
    func expandedTailUnderOwnRow() {
        L10n.withLanguage(.zhHans) {
            let steps = [
                tool("slow", words: "运行 slow.sh", tail: "line 3"), tool("other", words: "运行 other.sh", tail: "other 2"),
            ]
            let before = layout(steps)
            let one = layout(steps, tails: ["slow"])
            let both = layout(steps, tails: ["slow", "other"])
            #expect(one.height - before.height == ChatRowLayoutEngine.Builder.tailRowHeight(for: palette))
            #expect(both.height - one.height == ChatRowLayoutEngine.Builder.tailRowHeight(for: palette))
            // No line repeats the tool's words with its output, before or after the threshold.
            #expect(texts(before).filter { $0.contains("slow.sh") } == ["正在运行 ./slow.sh"])
            #expect(!texts(before).contains("line 3"))
            #expect(texts(one).filter { $0.contains("line 3") } == ["line 3"])
            #expect(texts(one).filter { $0.contains("slow.sh") } == ["正在运行 ./slow.sh"])
            #expect(texts(both).filter { $0.contains("other 2") } == ["other 2"])
            // Finishing takes the line away again: back to the height without it.
            let finished = layout(
                [tool("slow", words: "运行 slow.sh", running: false, tail: "line 3"), steps[1]], tails: ["slow"])
            #expect(finished.height == before.height)
        }
    }

    @Test("A new output line keeps the block's height")
    func tailUpdateKeepsHeight() {
        let first = layout([tool("slow", tail: "line 1")], tails: ["slow"])
        let later = layout(
            [tool("slow", tail: "a much longer line " + String(repeating: "x", count: 400))], tails: ["slow"])
        #expect(first.height == later.height)
    }

    @Test("Collapsed, nothing is laid out below the header: no rows, no output line, no status line")
    func collapsedShowsOnlyHeader() {
        let thought = ProcessStep.thinking(
            id: "th", text: "**Plan the run**\n" + String(repeating: "Start with the build. ", count: 8))
        let collapsed = layout(
            [thought, tool("slow", words: "运行 slow.sh", tail: "line 3")], collapsed: ["proc:p"], tails: ["slow"])
        #expect(
            !texts(collapsed).contains {
                $0.contains("line 3") || $0.contains("slow.sh") || $0.contains("Plan the run")
            })
        let idle = layout([tool("slow", words: "运行 slow.sh", running: false)], streaming: false)
        #expect(collapsed.height == idle.height)
    }

    @Test("The status line's slot is there for a live, open block whether or not it has words")
    func statusSlotOnlyNeedsLiveAndOpen() {
        #expect(ProcessLive.hasStatusSlot(live: true, open: true))
        #expect(!ProcessLive.hasStatusSlot(live: true, open: false))
        #expect(!ProcessLive.hasStatusSlot(live: false, open: true))
        let long = "**Plan the run**\n" + String(repeating: "Start with the build and then compare. ", count: 5)
        let thought = ProcessStep.thinking(id: "th", text: long)
        // Same rows, with and without words under them: a tool running, then finished, with a thought or without.
        let said = layout([thought, tool("a", words: "运行 a.sh")])
        let between = layout([thought, tool("a", words: "运行 a.sh", running: false)])
        #expect(texts(said).contains("Plan the run") && texts(between).contains("Plan the run"))
        #expect(said.height == between.height)
        let silent = layout([tool("a", words: "运行 a.sh")])
        let silentDone = layout([tool("a", words: "运行 a.sh", running: false)])
        #expect(silent.height == silentDone.height)
        // Narration last: no words, the slot stays. Ended, the slot goes with the turn.
        let narrated = layout(
            [tool("a", words: "运行 a.sh", running: false), .narration(id: "n", text: "查完了")], expanded: ["proc:p"])
        let ended = layout(
            [tool("a", words: "运行 a.sh", running: false), .narration(id: "n", text: "查完了")], streaming: false,
            expanded: ["proc:p"])
        #expect(narrated.height - ended.height == ChatRowLayoutEngine.Builder.stepRowHeight(for: palette))
    }

    @Test("A running tool in the draft keeps the thought its turn's stored part ends on")
    func storedThoughtLeadsDraftTools() {
        let thought = ProcessStep.thinking(id: "th", text: "**Plan the run**\nStart with the build.")
        #expect(
            ProcessLive.leadThought([.process(id: "p", steps: [thought, tool("done", running: false)])])
                == "**Plan the run**\nStart with the build.")
        #expect(
            ProcessLive.leadThought([.process(id: "p", steps: [thought, .narration(id: "n", text: "先看看")])]) == nil)
        #expect(ProcessLive.leadThought([.process(id: "p", steps: [thought]), .text(id: "t", markdown: "好了")]) == nil)
        #expect(
            ProcessLive.statusLine(live: true, steps: [tool("a", tail: "a 1")], lead: "**Plan the run**\nStart.")
                == "Plan the run")
        #expect(
            ProcessLive.statusLine(
                live: true, steps: [tool("a", tail: "a 1")], indicator: true, lead: "**Plan the run**") == nil)
        // The stored message has the thought, the draft only the tool it started: the tool joins the stored timeline,
        // after the thought that led to it, and the line says that thought.
        let item = DisplayItem.assistant(
            id: "t", segments: [.process(id: "p", steps: [thought])], toolImages: [], stop: nil,
            files: [:], durationMs: nil)
        let draft: [TurnSegment] = [.process(id: "draft-proc-tools", steps: [tool("a", words: "运行 a.sh", tail: "a 1")])]
        let rows = ChatRow.rows(items: [item], draft: draft, isGenerating: true)
        #expect(rows.map(\.id) == ["t"])
        let context = ChatLayoutContext(width: 393, palette: palette, expanded: [])
        #expect(texts(ChatRowLayoutEngine.layout(rows[0], context: context)).contains("Plan the run"))
        #expect(ProcessLive.leadThought([.process(id: "p", steps: [thought])], expanded: ["proc:p"]) == nil)
    }

    @Test(
        "A running turn's stored tool calls are not cut: they run where they were stored, and no interrupted line shows"
    )
    func liveTurnIsNotCut() {
        let label = ToolStepLabel(verb: .run, target: "./a.sh", activity: .script)
        func stored(_ id: String) -> ProcessStep {
            .tool(
                id: id, name: "bash", summary: "运行 \(id).sh", isError: false, output: nil, isRunning: false,
                detail: ToolStepDetail(label: label, input: "", unanswered: true))
        }
        let item = DisplayItem.assistant(
            id: "t", segments: [.process(id: "p", steps: [stored("b"), stored("a")])], toolImages: [],
            stop: nil, files: [:], durationMs: nil)
        let draft: [TurnSegment] = [.process(id: "draft-proc-tools", steps: [tool("draft-tool-a", words: "运行 a.sh")])]
        let context = ChatLayoutContext(width: 393, palette: palette, expanded: ["proc:p"])
        let cut = L10n.t("chat.row.cut")
        let interrupted = L10n.t("process.stepInterrupted")

        let live = ChatRow.rows(items: [item], draft: draft, isGenerating: true)
        let liveTexts = texts(ChatRowLayoutEngine.layout(live[0], context: context))
        #expect(!liveTexts.contains { $0.contains(cut) || $0.contains(interrupted) })
        // The call the draft runs is drawn once, in its stored place; the one not started yet is running too (Desktop).
        #expect(live.map(\.id) == ["t"])
        guard case .assistant(let segments, _, _, _, _, _, _, _) = live[0].kind,
            case .process(_, let steps) = segments.first
        else {
            Issue.record("stored row lost its process")
            return
        }
        #expect(steps.map(\.id) == ["b", "a"])
        #expect(steps.allSatisfy { if case .tool(_, _, _, _, _, true, _) = $0 { true } else { false } })

        // Once the turn has ended, a call still without its result was cut.
        let ended = ChatRow.rows(items: [item], draft: [], isGenerating: false)
        #expect(texts(ChatRowLayoutEngine.layout(ended[0], context: context)).contains { $0.contains(cut) })
    }

    @Test("Multi-segment streaming turn spins and shows elapsed time only on its trailing process segment")
    func multiSegmentStreamingOnlySpinsTail() {
        L10n.withLanguage(.zhHans) {
            let label = ToolStepLabel(verb: .run, target: "echo hi", activity: .command)
            let doneTool = ProcessStep.tool(
                id: "t1", name: "bash", summary: "运行 echo hi", isError: false, output: "hi", isRunning: false,
                detail: ToolStepDetail(label: label, input: "echo hi"))
            let liveTool = ProcessStep.tool(
                id: "t2", name: "bash", summary: "运行 tests", isError: false, output: nil, isRunning: true,
                detail: ToolStepDetail(label: label, input: "pnpm test"))
            let row = ChatRow(
                id: "a-multi",
                kind: .assistant(
                    segments: [
                        .process(id: "p1", steps: [doneTool]),
                        .text(id: "txt1", markdown: "First patch done."),
                        .process(id: "p2", steps: [liveTool]),
                    ],
                    toolImages: [],
                    stop: nil,
                    files: [:],
                    streaming: true
                ),
                gapAbove: 0
            )
            let ctx = ChatLayoutContext(width: 393, palette: palette, expanded: [], elapsedSec: 125)
            let drawn = ChatRowLayoutEngine.layout(row, context: ctx)
            let workingCount = texts(drawn).filter { $0.contains("处理中 2 分 5 秒") }.count
            let spinnerCount = drawn.nodes.filter { if case .spinner = $0 { true } else { false } }.count
            #expect(workingCount == 1)
            #expect(spinnerCount == 1)
            #expect(texts(drawn).contains("使用了 1 个工具"))
        }
    }

    @Test(
        "NestedToolCall preserves unfinished status and incomplete trace flag, and length stop shows truncation notice")
    func nestedTraceAndTruncatedTurn() throws {
        try L10n.withLanguage(.zhHans) {
            let trace = try JSONDecoder().decode(
                ProjectedNestedCalls.self,
                from: Data(
                    """
                    {
                      "complete": false,
                      "calls": [
                        { "id": "n1", "name": "read", "status": "ok", "summary": "a.ts" },
                        { "id": "n2", "name": "bash", "status": "unfinished", "summary": "npm test" }
                      ]
                    }
                    """.utf8))
            let calls = trace.calls.map(NestedToolCall.init(from:))
            #expect(trace.complete == false)
            #expect(calls.count == 2)
            #expect(calls[0].status == .ok)
            #expect(calls[1].status == .unfinished)

            let truncatedEntry = ProjectedEntry.assistant(
                ProjectedAssistantEntry(
                    seq: 1,
                    id: "m-len",
                    parts: [.text(text: "半句话")],
                    stop: .length
                ))
            let built = MessageParser.buildDisplayItems(from: [truncatedEntry])
            let rows = ChatRow.rows(items: built, draft: [], isGenerating: false)
            #expect(rows.count == 1)
            if case .assistant(_, _, let stop, _, _, _, _, _) = rows[0].kind {
                #expect(stop == .length)
            } else {
                Issue.record("Expected assistant row")
            }
            let drawn = ChatRowLayoutEngine.layout(
                rows[0], context: ChatLayoutContext(width: 393, palette: palette, expanded: []))
            #expect(texts(drawn).contains(L10n.t("chat.row.truncatedResume")))

            // A later entry with normal stop clears an earlier length stop in the same turn.
            let recoveredEntries = [
                truncatedEntry,
                ProjectedEntry.assistant(
                    ProjectedAssistantEntry(
                        seq: 2,
                        id: "m-ok",
                        parts: [.text(text: "接上写完了")],
                        stop: nil
                    )),
            ]
            let recovered = ChatRow.rows(
                items: MessageParser.buildDisplayItems(from: recoveredEntries), draft: [], isGenerating: false)
            #expect(recovered.count == 1)
            if case .assistant(_, _, let stop, _, _, _, _, _) = recovered[0].kind {
                #expect(stop == nil)
            } else {
                Issue.record("Expected recovered assistant row")
            }

            // ProjectedNestedCall falls back to "(N B)" when summary is omitted and argumentsBytes is set.
            let fallbackTrace = try JSONDecoder().decode(
                ProjectedNestedCalls.self,
                from: Data(
                    """
                    {
                      "complete": true,
                      "calls": [
                        { "id": "n3", "name": "bash", "status": "ok", "summary": "cmd: ls" },
                        { "id": "n4", "name": "read", "status": "ok", "argumentsBytes": 42 }
                      ]
                    }
                    """.utf8))
            let fallbackCalls = fallbackTrace.calls.map(NestedToolCall.init(from:))
            #expect(fallbackCalls.count == 2)
            #expect(fallbackCalls[0].summary?.contains("ls") == true)
            #expect(fallbackCalls[1].summary == "(42 B)")
        }
    }

    @Test("Auto-open process key covers settled stopped/cut latest turns, and streaming prose does not tick")
    func autoOpenAndLiveWorkingSemantics() {
        let label = ToolStepLabel(verb: .run, target: "echo hi", activity: .command)
        let doneTool = ProcessStep.tool(
            id: "t1", name: "bash", summary: "运行 echo hi", isError: false, output: "hi", isRunning: false,
            detail: ToolStepDetail(label: label, input: "echo hi"))

        // Streaming prose after a process segment should not trigger 1Hz live-working relayouts.
        let streamingProse = ChatRow(
            id: "a-prose",
            kind: .assistant(
                segments: [.process(id: "p1", steps: [doneTool]), .text(id: "txt", markdown: "Writing reply...")],
                toolImages: [],
                stop: nil,
                files: [:],
                streaming: true
            ),
            gapAbove: 0
        )
        #expect(streamingProse.isLiveWorking == false)

        // Settled latest aborted turn exposes autoOpenProcessKey so collapsing persists.
        let stoppedLatest = ChatRow(
            id: "a-stop",
            kind: .assistant(
                segments: [.process(id: "p-stop", steps: [doneTool])],
                toolImages: [],
                stop: .aborted(),
                files: [:],
                streaming: false
            ),
            gapAbove: 0,
            isLatestTurn: true
        )
        #expect(stoppedLatest.autoOpenProcessKey == "proc:p-stop")
        // Once another turn follows (not latest), it no longer auto-opens.
        var stoppedOlder = stoppedLatest
        stoppedOlder.isLatestTurn = false
        #expect(stoppedOlder.autoOpenProcessKey == nil)
    }

    @Test("A failed step says so in a word after it, in the step's usual gray instead of red")
    func failedStepIsQuiet() {
        let label = ToolStepLabel(verb: .run, target: "./x.sh", activity: .script)
        let failed = ProcessStep.tool(
            id: "f", name: "bash", summary: "运行 x.sh", isError: true, output: "timeout", isRunning: false,
            detail: ToolStepDetail(label: label, input: ""))
        let drawn = layout([failed], streaming: false, expanded: ["proc:p"])
        let line = drawn.nodes.compactMap { node -> NSAttributedString? in
            if case .text(_, let text) = node, text.attributed.string.hasSuffix(L10n.t("common.failed")) {
                return text.attributed
            }
            return nil
        }.first
        #expect(line != nil)
        if let line, let color = line.attribute(.ctForegroundColor, at: 0, effectiveRange: nil) {
            #expect((color as! CGColor) == palette.secondaryLabel)
        }
    }

    @Test("A thought row draws its inline Markdown instead of showing the markers")
    func thoughtRowsRenderInlineMarkdown() {
        let font = ChatMetrics.footnote
        let attr = ChatMarkdown.thought(
            "**Inspect disclosure**\nCheck *each* row and `open` it.", font: font, color: palette.secondaryLabel)
        #expect(attr.string == "Inspect disclosure\nCheck each row and open it.")
        func fontAt(_ word: String) -> UIFont? {
            attr.attribute(.font, at: (attr.string as NSString).range(of: word).location, effectiveRange: nil)
                as? UIFont
        }
        #expect(fontAt("Inspect")?.fontDescriptor.symbolicTraits.contains(.traitBold) == true)
        #expect(fontAt("Check")?.fontDescriptor.symbolicTraits.contains(.traitBold) == false)
        #expect(fontAt("each")?.fontDescriptor.symbolicTraits.contains(.traitItalic) == true)
        #expect(fontAt("open")?.fontDescriptor.symbolicTraits.contains(.traitMonoSpace) == true)
        // Half-written while it streams: the marker waiting for its other half is not shown.
        #expect(ChatMarkdown.thought("**Insp", font: font, color: palette.secondaryLabel).string == "Insp")
        #expect(
            ChatMarkdown.thought("**Plan**\nRun `pnpm ver", font: font, color: palette.secondaryLabel).string
                == "Plan\nRun pnpm ver")
        #expect(
            ChatMarkdown.thought("Compute x ** 2 here", font: font, color: palette.secondaryLabel).string
                == "Compute x ** 2 here")
        // A live row's tail is cut from what is drawn, so no half marker is left at the cut.
        let long = "**Plan**\n" + String(repeating: "Read the **build** log. ", count: 8)
        let tail = ChatMarkdown.thought(long, font: font, color: palette.secondaryLabel, tail: 90)
        #expect(
            tail.string.hasPrefix("…") && tail.length == 91 && !tail.string.contains("*") && !tail.string.contains("\n")
        )
        // Stored standalone ThoughtRow shows its 1-line summary until tapped (`thought:th`), then reveals formatted Markdown.
        let collapsedThought = layout(
            [.thinking(id: "th", text: "**Inspect disclosure**\nOpen the `row`.")], streaming: false,
            expanded: ["proc:p"])
        #expect(texts(collapsedThought).contains("Inspect disclosure"))
        #expect(!texts(collapsedThought).contains("Inspect disclosure\nOpen the row."))
        let stored = layout(
            [.thinking(id: "th", text: "**Inspect disclosure**\nOpen the `row`.")], streaming: false,
            expanded: ["proc:p", "thought:th"])
        #expect(texts(stored).contains("Inspect disclosure\nOpen the row."))
        let live = layout([.thinking(id: "th", text: long), tool("a")])
        #expect(!texts(live).contains { $0.contains("*") })
        #expect(ProcessLive.thoughtLine("**Inspect `disclosure`**\nOpen the row.") == "Inspect disclosure")
        #expect(ProcessLive.thoughtLine("Still typing", whole: true) == "")
    }

    @Test("Live working header counts elapsed seconds cleanly and folds adjacent thoughts into the following tool")
    func liveElapsedAndFoldThoughts() {
        let folded = ProcessLive.foldThoughts([
            .thinking(id: "t1", text: "First thought"),
            .thinking(id: "t2", text: "Second thought"),
            tool("a", running: false),
            .thinking(id: "t3", text: "Trailing thought"),
        ])
        #expect(folded.count == 2)
        if case .tool(_, _, _, _, _, _, let detail) = folded[0] {
            #expect(detail?.thought == "First thought\n\nSecond thought")
        } else {
            Issue.record("Expected folded tool step first")
        }
        if case .thinking(_, let text) = folded[1] {
            #expect(text == "Trailing thought")
        } else {
            Issue.record("Expected trailing standalone thought")
        }

        L10n.withLanguage(.zhHans) {
            let live = layout([tool("a", words: "运行 a.sh")], streaming: true, elapsedSec: 12)
            #expect(texts(live).contains("处理中 12 秒"))
        }
        L10n.withLanguage(.en) {
            let live = layout([tool("a", words: "运行 a.sh")], streaming: true, elapsedSec: 12)
            #expect(texts(live).contains("Working 12s"))
        }
    }

    @Test("SessionNextAction mirrors Desktop contextual next steps for ready idle sessions")
    func sessionNextActionParity() throws {
        let conv = ConversationInfo(
            id: "s1", kind: "session", title: "Fix CI", cwd: "/tmp/wt", project: "p1", branch: "feat/x",
            origin: "owner", setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 0,
            extraDirs: [], workspaces: nil, model: nil, unread: false, unsentMessage: nil, updatedAt: 0,
            preview: nil, lastClientDeviceId: nil, pr: nil
        )
        let dirtyInfo: JSONValue = .object([
            "worktree": .bool(true), "base": .string("main"), "git": .object(["dirty": .number(2)]),
        ])
        L10n.withLanguage(.en) {
            if case .sendPrompt(let title, _, let prompt) = SessionNextAction.resolve(
                conversation: conv, info: dirtyInfo)
            {
                #expect(title == "Commit & open PR")
                #expect(prompt.contains("pull request"))
            } else {
                Issue.record("Expected Commit & Create PR action")
            }
            let mergedInfo: JSONValue = .object([
                "git": .object(["pr": .object(["number": .number(9), "state": .string("MERGED")])])
            ])
            #expect(SessionNextAction.resolve(conversation: conv, info: mergedInfo) == .archiveMerged)
            let failedCiInfo: JSONValue = .object([
                "git": .object([
                    "pr": .object([
                        "number": .number(9), "state": .string("OPEN"), "url": .string("https://github.com/a/b/pull/9"),
                        "checks": .object([
                            "failed": .number(1),
                            "items": .array([.object(["name": .string("ci"), "status": .string("fail")])]),
                        ]),
                    ])
                ])
            ])
            if case .sendPrompt(let title, _, let prompt) = SessionNextAction.resolve(
                conversation: conv, info: failedCiInfo)
            {
                #expect(title == "Fix CI")
                #expect(prompt.contains("PR #9"))
            } else {
                Issue.record("Expected Fix Failing CI action")
            }
        }
    }

    @Test("A running tool's row says it is running; finished, it says what was done")
    func toolWordsFollowRunning() {
        L10n.withLanguage(.zhHans) {
            let label = ToolStepLabel(verb: .run, target: "./build-a.sh", activity: .script)
            #expect(label.text(running: true) == "正在运行 ./build-a.sh")
            #expect(label.text(running: false) == "运行 ./build-a.sh")
            #expect(label.text == "运行 ./build-a.sh")
            #expect(ToolStepLabel.text(verb: .read, target: "a.log", running: true) == "正在读取 a.log")
            #expect(ToolStepLabel.text(verb: .say, target: "Build the app", running: true) == "Build the app")
            let draft = LiveDraft(parts: [
                DraftPart(
                    callId: "c1",
                    tool: DraftTool(
                        name: "bash", args: .object(["command": .string("./build-a.sh")]), step: label,
                        startedAt: Self.t0))
            ])
            guard case .process(_, let steps) = MessageParser.buildDraftSegments(from: draft).first,
                case .tool(_, _, let summary, _, _, true, _) = steps.first
            else {
                Issue.record("no running tool step")
                return
            }
            #expect(summary == "正在运行 ./build-a.sh")
        }
    }

    @Test("A draft tool carries its start time into its step")
    func draftToolKeepsStart() throws {
        let draft = LiveDraft(parts: [
            DraftPart(
                callId: "c1",
                tool: DraftTool(
                    name: "bash", args: nil, step: ToolStepLabel(verb: .run, activity: .command), startedAt: Self.t0,
                    tail: "line 1"))
        ])
        let segments = MessageParser.buildDraftSegments(from: draft)
        guard case .process(_, let steps) = try #require(segments.first) else {
            Issue.record("expected a process segment")
            return
        }
        #expect(ProcessLive.tailIds(now: Self.t0 + 400, steps: steps) == [])
        #expect(ProcessLive.tailIds(now: Self.t0 + 1_200, steps: steps) == ["draft-tool-c1"])
    }
}
