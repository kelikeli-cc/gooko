import Foundation
import SwiftUI
import Testing
import UIKit
@testable import Gooko

@Suite("Chat list rows and layout")
struct ChatListTests {
    @Test("A failed turn's classified error kind reads in plain words; unknown errors keep the server message")
    func modelErrorText() {
        L10n.withLanguage(.zhHans) {
            #expect(ModelErrorText.describe(kind: .rateLimit, message: "") == "模型服务请求过于频繁，稍等一会儿再试")
            #expect(ModelErrorText.describe(kind: .overloaded, message: "") == "模型服务正忙，稍后再试")
            #expect(ModelErrorText.describe(kind: .contextLength, message: "") == "对话超出了上下文上限")
            #expect(ModelErrorText.describe(kind: .network, message: "") == "连不上模型服务")
            #expect(ModelErrorText.describe(kind: nil, message: "Something odd") == "Something odd")
            #expect(ModelErrorText.describe(kind: nil, message: "  ") == L10n.t("modelError.requestFailed"))
        }
    }

    private let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))

    @Test("A snapshot carries a retry row and a transcript extension warning")
    func retryAndExtensionWarning() throws {
        let json = """
            {
              "t":"snapshot","conversation":"c1","epoch":1,"seq":2,"total":1,"draft":{"parts":[]},"interrupted":[],
              "state":{"running":true,"streaming":true,"retry":{"attempt":2,"maxAttempts":3,"delayMs":4000,"errorMessage":"Service unavailable"}},
              "entries":[{"seq":1,"id":"ext","kind":"notice","notice":{"kind":"extension_error","extensionPath":"/plugins/example.ts","event":"agent_start","body":"Hook failed"}}]
            }
            """
        let message = try JSONDecoder().decode(ServerMessage.self, from: Data(json.utf8))
        guard case .snapshot(let snapshot) = message else {
            Issue.record("Expected a snapshot")
            return
        }
        let entry = try #require(snapshot.entries.first)
        try L10n.withLanguage(.zhHans) {
            let item = try #require(MessageParser.buildSingleNonAssistantItem(from: entry))
            let rows = ChatRow.rows(items: [item], draft: [], isGenerating: true, retry: snapshot.state.retry)
            #expect(rows.map(\.id) == ["ext", "live-retrying"])
            #expect(
                rows.first?.kind
                    == .notice(
                        title: "扩展出错", preview: "Hook failed", body: "/plugins/example.ts / agent_start\n\nHook failed")
            )
            #expect(rows.last?.kind == .thinking(label: "第 2/3 次重试，4 秒后继续", detail: "Service unavailable"))
            #expect(
                !ChatRow.rows(
                    items: [item], draft: [], isGenerating: true, retry: snapshot.state.retry, atLatest: false
                ).contains { $0.id == "live-retrying" })
        }
        try L10n.withLanguage(.en) {
            let item = try #require(MessageParser.buildSingleNonAssistantItem(from: entry))
            let rows = ChatRow.rows(items: [item], draft: [], isGenerating: true, retry: snapshot.state.retry)
            #expect(
                rows.first?.kind
                    == .notice(
                        title: "Extension error", preview: "Hook failed",
                        body: "/plugins/example.ts / agent_start\n\nHook failed"))
            #expect(rows.last?.kind == .thinking(label: "Retrying (2/3) in 4s", detail: "Service unavailable"))
        }
    }

    private func context(expanded: Set<String> = [], collapsed: Set<String> = []) -> ChatLayoutContext {
        ChatLayoutContext(width: 393, palette: palette, expanded: expanded, collapsed: collapsed)
    }

    @MainActor
    private func makeTestWindow(frame: CGRect = CGRect(x: 0, y: 0, width: 393, height: 852)) throws -> UIWindow {
        let scene = try #require(
            UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first,
            "Expected an active UIWindowScene in the hosted iOS test environment"
        )
        let window = UIWindow(windowScene: scene)
        window.frame = frame
        return window
    }

    @Test("Rows keep message order, turn-aware gaps, and add the live draft or thinking row last")
    func rows() {
        let items: [DisplayItem] = [
            .user(id: "u1", text: "hi", files: [], answers: []),
            .assistant(
                id: "a1", segments: [.text(id: "t1", markdown: "hello")], toolImages: [], stop: nil, files: [:]),
            .user(id: "u2", text: "again", files: [], answers: []),
        ]
        let rows = ChatRow.rows(items: items, draft: [], isGenerating: true)
        #expect(rows.map(\.id) == ["u1", "a1", "u2", "live-thinking"])
        #expect(rows.map(\.gapAbove) == [0, 18, 28, 18])
        let streaming = ChatRow.rows(
            items: items, draft: [.text(id: "draft-text-0", markdown: "par")], isGenerating: true)
        #expect(streaming.last?.id == "live-draft")
        #expect(streaming.last?.copyableText == "par")

        // The draft's steps continue the stored turn's timeline (one block, as on Desktop); text after them is the draft's
        // row, with tight intra-turn spacing instead of inter-turn 18pt.
        let trailingProcessTurn: [DisplayItem] = [
            .user(id: "u1", text: "check", files: [], answers: []),
            .assistant(
                id: "a1",
                segments: [
                    .text(id: "t1", markdown: "先检查一下："),
                    .process(
                        id: "p1",
                        steps: [
                            .tool(
                                id: "c1", name: "bash", summary: "git status", isError: false, output: "ok",
                                isRunning: false)
                        ]),
                ],
                toolImages: [],
                stop: nil,
                files: [:]
            ),
        ]
        let continued = ChatRow.rows(
            items: trailingProcessTurn,
            draft: [
                .process(
                    id: "draft-proc-0",
                    steps: [
                        .tool(id: "c2", name: "bash", summary: "rg foo", isError: false, output: nil, isRunning: true)
                    ])
            ],
            isGenerating: true
        )
        #expect(continued.map(\.id) == ["u1", "a1"])
        guard case .assistant(let merged, _, _, _, let live, _, _, _) = continued[1].kind,
            case .process("p1", let steps) = merged.last
        else {
            Issue.record("the running tool did not join the stored timeline")
            return
        }
        #expect(live)
        #expect(steps.map(\.id) == ["c1", "c2"])
        let answering = ChatRow.rows(
            items: trailingProcessTurn,
            draft: [
                .process(id: "draft-proc-0", steps: [.thinking(id: "th1", text: "想好了")]),
                .text(id: "draft-text-1", markdown: "结果是"),
            ],
            isGenerating: true
        )
        #expect(answering.map(\.id) == ["u1", "a1", "live-draft"])
        #expect(answering.last?.gapAbove == 10)

        let trailingTextTurn: [DisplayItem] = [
            .assistant(
                id: "a1", segments: [.text(id: "t1", markdown: "继续看：")], toolImages: [], stop: nil, files: [:])
        ]
        let continuedAfterText = ChatRow.rows(
            items: trailingTextTurn,
            draft: [.process(id: "draft-proc-0", steps: [.thinking(id: "th1", text: "想一下")])],
            isGenerating: true
        )
        #expect(continuedAfterText.last?.gapAbove == 8)
    }

    /// Which activity a call has is the server's to say (`classifyRunningToolActivity`, test/tool-summary.test.ts);
    /// here: every activity it can name has words, and a call of no known kind is said by its name.
    @Test("Running tool labels replace raw technical names like bash with human-friendly actions")
    func runningToolLabels() {
        func headline(_ activity: ToolStepLabel.Activity, _ name: String = "bash") -> String {
            ToolStepLabel(verb: .run, activity: activity).runningHeadline(name: name)
        }
        L10n.withLanguage(.zhHans) {
            #expect(headline(.command) == "正在执行命令…")
            #expect(headline(.git) == "正在操作 Git…")
            #expect(headline(.test) == "正在运行测试…")
            #expect(headline(.search) == "正在查找内容…")
            #expect(headline(.read) == "正在查看文件…")
            #expect(headline(.network) == "正在获取网络数据…")
            #expect(headline(.script) == "正在运行脚本…")
            #expect(headline(.read, "read") == "正在查看文件…")
            #expect(headline(.edit, "edit") == "正在修改文件…")
            #expect(headline(.search, "grep") == "正在查找内容…")
            #expect(headline(.browser, "browser_call") == "正在操作浏览器…")
            #expect(headline(.computer, "computer_call") == "正在操作电脑…")
            #expect(headline(.generic, "jira_get_issue") == "正在调用 jira_get_issue…")
            // No activity says another's words, and none falls back to the tool's raw name.
            let named = ToolStepLabel.Activity.allCases.filter { $0 != .generic }.map { headline($0, "raw_tool") }
            #expect(Set(named).count == named.count)
            #expect(named.allSatisfy { !$0.contains("raw_tool") && $0.hasSuffix("…") })
        }
        L10n.withLanguage(.en) {
            #expect(headline(.command) == "Running command…")
            #expect(headline(.test) == "Running tests…")
            #expect(headline(.read, "read") == "Reading files…")
            #expect(headline(.generic, "jira_get_issue") == "Calling jira_get_issue…")
            #expect(headline(.generic, " ") == "Running tool…")
        }
    }

    @Test("An assistant's chat has the server's colors, or without them its own; a session and Gooko never do")
    func bubbleTones() {
        let green = AssistantTint(
            light: AssistantShades(bubble: "#1c5b35", send: "#1c5b35", onSend: "#ffffff"),
            dark: AssistantShades(bubble: "#1a3d26", send: "#89da9b", onSend: "#081d0f"))
        let id = "assistant_u_a1b2c3d4e"
        let tinted = ChatBubbleTone.resolve(conversationId: id, kind: nil, tint: green)
        #expect(tinted == .assistant(green))
        let light = UITraitCollection(userInterfaceStyle: .light)
        let dark = UITraitCollection(userInterfaceStyle: .dark)
        #expect(tinted.fill.resolvedColor(with: light) == AvatarArtRenderer.color("#1c5b35"))
        #expect(tinted.fill.resolvedColor(with: dark) == AvatarArtRenderer.color("#1a3d26"))
        #expect(tinted.send.resolvedColor(with: dark) == AvatarArtRenderer.color("#89da9b"))
        #expect(tinted.onSend.resolvedColor(with: dark) == AvatarArtRenderer.color("#081d0f"))
        #expect(ChatBubbleTone.resolve(conversationId: "main", kind: "main", tint: green) == .main)
        #expect(ChatBubbleTone.resolve(conversationId: "sess-123", kind: "session", tint: green) == .session)

        let own = ChatBubbleTone.resolve(conversationId: id, kind: "assistant")
        #expect(own == ChatBubbleTone.resolve(conversationId: id, kind: nil))
        #expect(own != .session && own != .main)

        let darkTraits = UITraitCollection(userInterfaceStyle: .dark)
        let darkSession = ChatPalette.resolve(darkTraits, bubbleTone: .session)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        darkSession.userBubbleFillColor.getRed(&r, green: &g, blue: &b, alpha: &a)
        #expect(r < 0.3 && g < 0.3 && b < 0.3)
    }

    @Test("Every row kind lays out with content, and expanding a disclosure makes it taller")
    func layouts() {
        let user = ChatRow(id: "u", kind: .user(text: "你好", files: [], answers: []), gapAbove: 0)
        let notice = ChatRow(id: "n", kind: .notice(title: "后台通知", preview: "一行", body: "很多行\n的内容"), gapAbove: 0)
        let steps: [ProcessStep] = [
            .thinking(id: "th", text: "想一想"),
            .tool(id: "c1", name: "bash", summary: "ls", isError: false, output: "a\nb", isRunning: false),
        ]
        let assistant = ChatRow(
            id: "a",
            kind: .assistant(
                segments: [.process(id: "p", steps: steps), .text(id: "t", markdown: "**ok**\n\n```\ncode\n```")],
                toolImages: [], stop: .error(errorKind: nil, message: "失败", raw: "失败"), files: [:], streaming: false),
            gapAbove: 0
        )
        let compaction = ChatRow(id: "c", kind: .compaction(summary: "整理后的对话要点", time: "12:00"), gapAbove: 0)
        for row in [
            user, notice, compaction, assistant, ChatRow(id: "w", kind: .thinking(), gapAbove: 0),
            ChatRow(id: "w2", kind: .thinking(label: "正在整理对话记忆…"), gapAbove: 0),
        ] {
            let layout = ChatRowLayoutEngine.layout(row, context: context())
            #expect(layout.height > 0)
            #expect(!layout.nodes.isEmpty)
        }
        let closed = ChatRowLayoutEngine.layout(assistant, context: context())
        let open = ChatRowLayoutEngine.layout(assistant, context: context(expanded: ["proc:p", "tool:c1"]))
        #expect(open.height > closed.height)
        #expect(
            ChatRowLayoutEngine.layout(notice, context: context(expanded: ["notice:n"])).height
                > ChatRowLayoutEngine.layout(notice, context: context()).height)
        // Opened notes show their Markdown as the desktop does: a picture, not its `![…](…)` source.
        let pictured = ChatRow(
            id: "np",
            kind: .notice(
                title: "后台通知", preview: "剪好了",
                body: "前 5 秒剪好了。\n\n![前 5 秒](gooko://fs?kind=file&path=%2Ftmp%2Fa_first5s.png)"),
            gapAbove: 0)
        let openNodes = ChatRowLayoutEngine.layout(pictured, context: context(expanded: ["notice:np"])).nodes
        #expect(openNodes.contains { if case .image = $0 { true } else { false } })
        let report = ChatRow(id: "r", kind: .routineResult(title: "日报 · 09:45", body: "## 昨天\n\n- 合并了 PR"), gapAbove: 0)
        #expect(ChatRowLayoutEngine.layout(report, context: context()).height > 40)
    }

    @Test("A notes line names a routine finding by its title, otherwise counts the notes")
    func noticeHeadline() {
        L10n.withLanguage(.zhHans) {
            #expect(TimelinePolicy.noticeHeadline(finding: nil, member: nil, count: 3) == "3 条后台通知")
            #expect(
                TimelinePolicy.noticeHeadline(
                    finding: ProjectedNotesFinding(title: "工作日 PR 预审", text: "2 个高风险 PR"),
                    member: nil, count: 1) == "工作日 PR 预审：2 个高风险 PR")
            #expect(
                TimelinePolicy.noticeHeadline(
                    finding: ProjectedNotesFinding(title: "PR 预审", text: "2 个高风险 PR"),
                    member: nil, count: 2) == "PR 预审：2 个高风险 PR（2 条后台通知）")
        }
        L10n.withLanguage(.en) {
            #expect(TimelinePolicy.noticeHeadline(finding: nil, member: nil, count: 1) == "1 background notification")
            #expect(TimelinePolicy.noticeHeadline(finding: nil, member: nil, count: 3) == "3 background notifications")
            #expect(
                TimelinePolicy.noticeHeadline(
                    finding: ProjectedNotesFinding(title: "PR Review", text: "2 high-risk PRs"),
                    member: nil, count: 2) == "PR Review: 2 high-risk PRs (2 background notifications)")
        }
    }

    @Test(
        "Live streaming trailing process auto-expands during work and auto-collapses once final text streams or turn finishes"
    )
    func liveProcessAutoExpandAndCollapse() {
        let steps: [ProcessStep] = [
            .thinking(id: "th", text: "先查一下代码再修改"),
            .tool(id: "c1", name: "bash", summary: "git status", isError: false, output: nil, isRunning: true),
        ]
        // 1. Actively streaming with trailing process -> auto-expanded by default (taller than collapsed).
        let liveWorking = ChatRow(
            id: "live-draft",
            kind: .assistant(
                segments: [.process(id: "draft-proc-0", steps: steps)], toolImages: [], stop: nil,
                files: [:], streaming: true),
            gapAbove: 0
        )
        let autoExpandedLayout = ChatRowLayoutEngine.layout(liveWorking, context: context())
        let userCollapsedLayout = ChatRowLayoutEngine.layout(
            liveWorking, context: context(collapsed: ["proc:draft-proc-0"]))
        #expect(autoExpandedLayout.height > userCollapsedLayout.height)

        // 2. Final text starts streaming after the process -> process auto-collapses cleanly.
        let streamingAnswer = ChatRow(
            id: "live-draft",
            kind: .assistant(
                segments: [.process(id: "draft-proc-0", steps: steps), .text(id: "draft-text-1", markdown: "已经查完了。")],
                toolImages: [],
                stop: nil,
                files: [:],
                streaming: true
            ),
            gapAbove: 0
        )
        let answerWithCollapsedProc = ChatRowLayoutEngine.layout(streamingAnswer, context: context())
        let answerWithOpenProc = ChatRowLayoutEngine.layout(
            streamingAnswer, context: context(expanded: ["proc:draft-proc-0"]))
        #expect(answerWithOpenProc.height > answerWithCollapsedProc.height)

        // 3. Turn finishes -> stays auto-collapsed by default.
        let finished = ChatRow(
            id: "turn-1",
            kind: .assistant(
                segments: [.process(id: "turn-1-proc-0", steps: steps)], toolImages: [], stop: nil,
                files: [:], streaming: false),
            gapAbove: 0
        )
        let finishedCollapsed = ChatRowLayoutEngine.layout(finished, context: context())
        let finishedExpanded = ChatRowLayoutEngine.layout(finished, context: context(expanded: ["proc:turn-1-proc-0"]))
        #expect(finishedExpanded.height > finishedCollapsed.height)
    }

    @Test("The collapse toggle appears only when ten lines really cut the message")
    func collapseOnlyWhenCut() {
        func hasToggle(_ text: String) -> Bool {
            let row = ChatRow(id: "u", kind: .user(text: text, files: [], answers: []), gapAbove: 0)
            return ChatRowLayoutEngine.layout(row, context: context()).nodes.contains {
                if case .tap = $0 { true } else { false }
            }
        }
        #expect(!hasToggle((1...9).map { "第 \($0) 行" }.joined(separator: "\n")))
        #expect(hasToggle((1...12).map { "第 \($0) 行" }.joined(separator: "\n")))
        // Collapsed: the last lines fade into the bubble; expanded: no fade.
        let long = (1...30).map { "第 \($0) 行" }.joined(separator: "\n")
        let row = ChatRow(id: "u", kind: .user(text: long, files: [], answers: []), gapAbove: 0)
        let fades = { (layout: ChatRowLayout) in
            layout.nodes.filter { if case .fade = $0 { true } else { false } }.count
        }
        #expect(fades(ChatRowLayoutEngine.layout(row, context: context())) == 1)
        #expect(fades(ChatRowLayoutEngine.layout(row, context: context(expanded: ["user:u"]))) == 0)
    }

    @Test("A long user message is cut to ten lines until expanded")
    func collapsedUserMessage() {
        let text = String(repeating: "一段很长的粘贴内容，", count: 120)
        let row = ChatRow(id: "u", kind: .user(text: text, files: [], answers: []), gapAbove: 0)
        let collapsed = ChatRowLayoutEngine.layout(row, context: context())
        let expanded = ChatRowLayoutEngine.layout(row, context: context(expanded: ["user:u"]))
        #expect(expanded.height > collapsed.height * 2)
    }

    @Test(
        "A call's pictures go with its steps: under a single round, inside a folded timeline with a count in its header"
    )
    func toolImagesStayWithSteps() {
        L10n.withLanguage(.zhHans) {
            let steps: [ProcessStep] = [
                .tool(id: "c1", name: "screenshot", summary: "截图", isError: false, output: nil, isRunning: false)
            ]
            let image = AssistantToolImage(
                id: "i1", name: "screenshot",
                file: FileObject(
                    id: String(repeating: "a", count: 64), name: "s.png", mediaType: "image/png", size: 100,
                    sourcePath: "/tmp/s.png"),
                source: "path", callId: "c1")
            func row(folded: Bool, stop: EntryStop? = nil) -> ChatRow {
                ChatRow(
                    id: "a",
                    kind: .assistant(
                        segments: [.process(id: "p", steps: steps), .text(id: "t", markdown: "好了")],
                        toolImages: [image], stop: stop, files: [:], streaming: false,
                        folded: folded),
                    gapAbove: 0
                )
            }
            let images = { (layout: ChatRowLayout) in
                layout.nodes.filter { if case .image = $0 { true } else { false } }.count
            }
            let texts = { (layout: ChatRowLayout) in
                layout.nodes.compactMap { if case .text(_, let text) = $0 { text.attributed.string } else { nil } }
            }
            #expect(images(ChatRowLayoutEngine.layout(row(folded: false), context: context())) == 1)
            let closed = ChatRowLayoutEngine.layout(row(folded: true), context: context())
            #expect(images(closed) == 0)
            #expect(texts(closed).contains { $0.hasSuffix(" · 1 张图片") })
            #expect(images(ChatRowLayoutEngine.layout(row(folded: true), context: context(expanded: ["proc:p"]))) == 1)
            let leaked = ChatRowLayoutEngine.layout(
                row(folded: false, stop: .aborted(leakedToolCall: "ask_user")), context: context())
            #expect(texts(leaked).contains(L10n.t("chat.row.leakedToolCall")))
        }
    }

    @Test("What a turn kept is said once it has settled, not between two rounds while it still runs")
    func receiptsWaitForTheTurnToSettle() {
        L10n.withLanguage(.en) {
            let receipt = ToolReceipt(key: "skill:review", kind: .skill, target: "review")
            let kept: [TurnSegment] = [
                .process(
                    id: "p1",
                    steps: [
                        .tool(
                            id: "c1", name: "write", summary: "write", isError: false, output: nil, isRunning: false,
                            detail: ToolStepDetail(label: .unlabeled("write"), input: "", receipt: receipt))
                    ])
            ]
            let items: [DisplayItem] = [
                .assistant(id: "a1", segments: kept, toolImages: [], stop: nil, files: [:])
            ]
            func says(_ row: ChatRow) -> Bool {
                ChatRowLayoutEngine.layout(row, context: context()).nodes.contains {
                    if case .text(_, let text) = $0 {
                        text.attributed.string.contains("Saved skill review")
                    } else {
                        false
                    }
                }
            }

            // Its answer streams in the row below: the stored row is not streaming, and still says nothing of it yet.
            let live = ChatRow.rows(
                items: items, draft: [.text(id: "draft-text-0", markdown: "Noted.")], isGenerating: true)
            #expect(live.count == 2)
            #expect(!live[0].settled)
            #expect(!live.contains(where: says))

            let settled = ChatRow.rows(items: items, draft: [], isGenerating: false)
            #expect(settled.count == 1)
            #expect(settled[0].settled)
            #expect(says(settled[0]))
        }
    }

    @Test("The phone leaves out the memory notes a turn kept, and still says the rest")
    func memoryReceiptsStayQuiet() {
        L10n.withLanguage(.en) {
            func step(_ id: String, _ receipt: ToolReceipt) -> ProcessStep {
                .tool(
                    id: id, name: "write", summary: "write", isError: false, output: nil, isRunning: false,
                    detail: ToolStepDetail(label: .unlabeled("write"), input: "", receipt: receipt))
            }
            let memory = ToolReceipt(key: "memory:memory/notes.md", kind: .memory, target: "memory/notes.md")
            let skill = ToolReceipt(key: "skill:review", kind: .skill, target: "review")
            let items: [DisplayItem] = [
                .assistant(
                    id: "a1", segments: [.process(id: "p1", steps: [step("c1", memory), step("c2", skill)])],
                    toolImages: [], stop: nil, files: [:])
            ]
            let rows = ChatRow.rows(items: items, draft: [], isGenerating: false)
            let said = ChatRowLayoutEngine.layout(rows[0], context: context()).nodes.compactMap { node -> String? in
                if case .text(_, let text) = node { return text.attributed.string }
                return nil
            }
            #expect(said.contains { $0.contains("Saved skill review") })
            #expect(!said.contains { $0.contains("memory/notes.md") })
        }
    }

    @Test("Structured decision answers merge into the preceding assistant row as a quiet inline receipt")
    func decisionReceiptMergesIntoAssistantRow() {
        L10n.withLanguage(.zhHans) {
            let answered = [
                AnsweredItem(header: "试 Ultra 接 pi", question: "升到 1.9.1？", answer: "升级并试登录"),
                AnsweredItem(header: "今晚清哪些", question: "先清哪件？", answer: "已跳过", skipped: true),
            ]
            let items: [DisplayItem] = [
                .assistant(
                    id: "a1", segments: [.process(id: "p1", steps: [.thinking(id: "t1", text: "想一下")])], toolImages: [],
                    stop: nil, files: [:], durationMs: 3000, asks: TurnAsks(asked: true)),
                .user(id: "u1", text: "", files: [], answers: answered),
            ]
            let rows = ChatRow.rows(items: items, draft: [], isGenerating: false)
            #expect(rows.count == 1)
            #expect(rows[0].id == "a1")
            #expect(rows[0].decisionAnswers == answered)
            #expect(rows[0].absorbedIds == ["u1"])

            // Does not absorb across an unrelated assistant turn (without `asks.asked`) or across a notice.
            let unaskedRows = ChatRow.rows(
                items: [
                    .assistant(
                        id: "a0", segments: [.text(id: "t0", markdown: "前一条")], toolImages: [], stop: nil,
                        files: [:], asks: TurnAsks()),
                    .user(id: "u0", text: "", files: [], answers: answered),
                ],
                draft: [],
                isGenerating: false
            )
            #expect(unaskedRows.count == 2)
            #expect(unaskedRows[0].decisionAnswers.isEmpty)

            let layout = ChatRowLayoutEngine.layout(rows[0], context: context())
            let texts = layout.nodes.compactMap {
                if case .text(_, let text) = $0 { text.attributed.string } else { nil }
            }
            #expect(texts.contains("已确认 2 个问题"))
            #expect(texts.contains("试 Ultra 接 pi"))
            #expect(texts.contains("升级并试登录"))

            // Follow-up assistant turn (both settled and live streaming) sits 16pt below a decision receipt.
            let settledFollowUp = ChatRow.rows(
                items: items + [
                    .assistant(
                        id: "a2", segments: [.text(id: "t2", markdown: "好的")], toolImages: [], stop: nil,
                        files: [:])
                ],
                draft: [],
                isGenerating: false
            )
            #expect(settledFollowUp.count == 2)
            #expect(settledFollowUp[1].gapAbove == 16)
            let streamingFollowUp = ChatRow.rows(
                items: items,
                draft: [.text(id: "draft-0", markdown: "好的")],
                isGenerating: true
            )
            #expect(streamingFollowUp.last?.gapAbove == 16)

            // Single short question receipt hugs content instead of forcing 220pt width.
            let singleRows = ChatRow.rows(
                items: [
                    .assistant(
                        id: "a-single", segments: [], toolImages: [], stop: nil, files: [:],
                        asks: TurnAsks(asked: true)),
                    .user(
                        id: "u-single", text: "", files: [],
                        answers: [AnsweredItem(header: "测试问题", question: "吃什么", answer: "火锅")]),
                ],
                draft: [],
                isGenerating: false
            )
            let singleLayout = ChatRowLayoutEngine.layout(singleRows[0], context: context())
            let singleCardWidth = singleLayout.nodes.compactMap { node -> CGFloat? in
                if case .fill(let rect, _, _, _) = node { return rect.width }
                return nil
            }.first
            #expect((singleCardWidth ?? 999) < 200)

            let allSkipped = [
                AnsweredItem(header: "试 Ultra 接 pi", question: "升到 1.9.1？", answer: "已跳过", skipped: true),
                AnsweredItem(header: "今晚清哪些", question: "先清哪件？", answer: "已跳过", skipped: true),
            ]
            let skippedRows = ChatRow.rows(
                items: [
                    .assistant(
                        id: "a2", segments: [.process(id: "p2", steps: [.thinking(id: "t2", text: "想一下")])],
                        toolImages: [], stop: nil, files: [:], durationMs: 3000,
                        asks: TurnAsks(asked: true)),
                    .user(id: "u2", text: "", files: [], answers: allSkipped),
                ],
                draft: [],
                isGenerating: false
            )
            let skippedLayout = ChatRowLayoutEngine.layout(skippedRows[0], context: context())
            let skippedTexts = skippedLayout.nodes.compactMap {
                if case .text(_, let text) = $0 { text.attributed.string } else { nil }
            }
            #expect(skippedTexts.contains("已跳过 2 个问题"))
            #expect(!skippedTexts.contains("试 Ultra 接 pi"))
        }
    }

    @Test("An image with a known size reserves its box; a FileObject's size wins over the fallback")
    func imageBox() {
        let fid = String(repeating: "a", count: 64)
        let file = FileObject(id: fid, name: "x.png", mediaType: "image/png", size: 500, width: 1280, height: 960)
        let row = ChatRow(
            id: "a",
            kind: .assistant(
                segments: [.text(id: "t", markdown: "![x](gooko://files/\(fid))")], toolImages: [], stop: nil,
                files: [fid: file], streaming: false),
            gapAbove: 0
        )
        let layout = ChatRowLayoutEngine.layout(row, context: context())
        let frame = layout.nodes.compactMap { node -> CGRect? in
            if case .image(let rect, _) = node { return rect }
            return nil
        }.first
        #expect(frame != nil)
        if let frame { #expect(abs(frame.width / frame.height - 1280.0 / 960.0) < 0.02) }
    }

    @Test("A picture on another server is never loaded: it shows as a link to tap, by its alt text or its host")
    func remoteImageIsALink() {
        let row = { (markdown: String) in
            ChatRow(
                id: "a",
                kind: .assistant(
                    segments: [.text(id: "t", markdown: markdown)], toolImages: [], stop: nil,
                    files: [:], streaming: false), gapAbove: 0)
        }
        for (markdown, shown) in [
            ("![chart](https://example.com/c.png?d=secret)", "chart"),
            ("![](https://example.com/c.png)", "example.com"),
        ] {
            let nodes = ChatRowLayoutEngine.layout(row(markdown), context: context()).nodes
            #expect(!nodes.contains { if case .image = $0 { true } else { false } })
            let links = nodes.compactMap { node -> NSAttributedString? in
                if case .text(_, let text) = node, text.attributed.string == shown { return text.attributed }
                return nil
            }
            #expect(links.count == 1)
            #expect((links.first?.attribute(.link, at: 0, effectiveRange: nil) as? URL)?.host == "example.com")
        }
    }

    @MainActor
    @Test("The list layout stacks rows oldest first with gaps above each row and finds the visible range")
    func listLayout() {
        let layout = ChatListLayout()
        let view = UICollectionView(frame: CGRect(x: 0, y: 0, width: 300, height: 500), collectionViewLayout: layout)
        layout.heights = [100, 50, 200]
        layout.gaps = [0, 10, 20]
        layout.prepare()
        _ = view
        #expect(layout.frame(at: 0)?.minY == 0)
        #expect(layout.frame(at: 1)?.minY == 110)
        #expect(layout.frame(at: 2)?.minY == 180)
        #expect(layout.collectionViewContentSize.height == 380)
        let visible = layout.layoutAttributesForElements(in: CGRect(x: 0, y: 120, width: 300, height: 100))?.map(
            \.indexPath.item)
        #expect(visible == [1, 2])
    }

    @MainActor
    @Test("A chat's first measured insets are set at once, not slid in; a keyboard after them still slides")
    func firstInsetsDoNotSlide() async throws {
        let appState = AppState()
        let vm = ConversationViewModel(id: "conv-1")
        // Taller than the screen, so a bottom inset moves the offset.
        let entries: [ProjectedEntry] = (1...12).map { i in
            .assistant(ProjectedAssistantEntry(seq: i, id: "e\(i)", parts: [.text(text: "第 \(i) 条\n第二行\n第三行")]))
        }
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "conv-1", epoch: 1, seq: entries.count, entries: entries, total: entries.count,
                state: .idle, draft: .empty, unsent: []))
        let window = try makeTestWindow()
        let controller = ChatHistoryController(appState: appState, viewModel: vm)
        window.rootViewController = controller
        window.makeKeyAndVisible()
        controller.view.frame = window.bounds
        controller.view.layoutIfNeeded()
        for _ in 0..<20 { try? await Task.sleep(for: .milliseconds(25)) }
        let cv = try #require(controller.view.subviews.compactMap { $0 as? UICollectionView }.first)
        func sliding() -> Bool { !(cv.layer.animationKeys() ?? []).isEmpty }

        // Before anything is measured (the first pass of the SwiftUI host), then the bars and the composer.
        controller.setInsets(top: 0, bottom: 0)
        controller.setInsets(top: 100, bottom: 72)
        #expect(!sliding())
        cv.layer.removeAllAnimations()
        controller.setInsets(top: 100, bottom: 390)
        #expect(sliding())
    }

    @MainActor
    @Test(
        "ChatHistoryController stays pinned to the bottom through send, thinking, streaming, and final assistant message"
    )
    func sticksToBottomThroughTurn() async throws {
        let appState = AppState()
        let vm = ConversationViewModel(id: "conv-1")

        var entries: [ProjectedEntry] = []
        for i in 1...12 {
            let text = "历史消息第 \(i) 条\n第二行\n第三行"
            if i % 2 == 1 {
                entries.append(.user(ProjectedUserEntry(seq: i, id: "e\(i)", text: text)))
            } else {
                entries.append(.assistant(ProjectedAssistantEntry(seq: i, id: "e\(i)", parts: [.text(text: text)])))
            }
        }
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "conv-1",
                epoch: 1,
                seq: entries.count,
                entries: entries,
                total: entries.count,
                state: .idle,
                draft: .empty,
                unsent: []
            ))

        let window = try makeTestWindow()
        let controller = ChatHistoryController(appState: appState, viewModel: vm)
        window.rootViewController = controller
        window.makeKeyAndVisible()
        controller.view.frame = window.bounds
        controller.view.layoutIfNeeded()
        controller.setInsets(top: 100, bottom: 72)

        func waitForSettle() async {
            for _ in 0..<25 {
                try? await Task.sleep(for: .milliseconds(25))
            }
        }

        await waitForSettle()
        let cv = try #require(controller.view.subviews.compactMap { $0 as? UICollectionView }.first)
        func maxY() -> CGFloat {
            max(-cv.contentInset.top, cv.contentSize.height + cv.contentInset.bottom - cv.bounds.height)
        }
        #expect(abs(cv.contentOffset.y - maxY()) < 2, "initial: offset=\(cv.contentOffset.y) maxY=\(maxY())")

        // Open keyboard
        controller.setInsets(top: 100, bottom: 390)
        await waitForSettle()
        #expect(abs(cv.contentOffset.y - maxY()) < 2, "after keyboard: offset=\(cv.contentOffset.y) maxY=\(maxY())")

        // User sends a message
        vm.applyEntry(.user(ProjectedUserEntry(seq: 13, id: "e13", text: "你好 Gooko")))
        controller.scrollToBottom()
        controller.isGenerating = true
        await waitForSettle()
        #expect(
            abs(cv.contentOffset.y - maxY()) < 2, "after user+thinking: offset=\(cv.contentOffset.y) maxY=\(maxY())")

        // Streaming thinking + text
        vm.applyLiveEvent(
            .object([
                "type": .string("message_update"),
                "assistantMessageEvent": .object(["type": .string("thinking_delta"), "delta": .string("思考一下")]),
            ]))
        await waitForSettle()
        #expect(
            abs(cv.contentOffset.y - maxY()) < 2, "after thinking draft: offset=\(cv.contentOffset.y) maxY=\(maxY())")

        vm.applyLiveEvent(
            .object([
                "type": .string("message_update"),
                "assistantMessageEvent": .object(["type": .string("text_delta"), "delta": .string("你好，我在。有什么要我做的？")]),
            ]))
        await waitForSettle()
        #expect(abs(cv.contentOffset.y - maxY()) < 2, "after text draft: offset=\(cv.contentOffset.y) maxY=\(maxY())")

        // Final stored assistant message arrives + streaming ends
        vm.applyEntry(
            .assistant(
                ProjectedAssistantEntry(
                    seq: 14,
                    id: "e14",
                    parts: [.thinking(text: "思考一下"), .text(text: "你好，我在。有什么要我做的？")]
                )))
        vm.applyState(.idle)
        controller.isGenerating = false
        await waitForSettle()
        #expect(
            abs(cv.contentOffset.y - maxY()) < 2, "after final assistant: offset=\(cv.contentOffset.y) maxY=\(maxY())")
    }

    @MainActor
    @Test(
        "Sending a message and receiving an AI reply keeps the bottom visible even when scrollToBottom animates concurrently"
    )
    func sticksToBottomWhenSendOverlapsStreaming() async throws {
        let appState = AppState()
        let vm = ConversationViewModel(id: "conv-2")

        var entries: [ProjectedEntry] = []
        for i in 1...12 {
            let text = "消息 \(i)\n内容行 A\n内容行 B"
            if i % 2 == 1 {
                entries.append(.user(ProjectedUserEntry(seq: i, id: "e\(i)", text: text)))
            } else {
                entries.append(.assistant(ProjectedAssistantEntry(seq: i, id: "e\(i)", parts: [.text(text: text)])))
            }
        }
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "conv-2",
                epoch: 1,
                seq: entries.count,
                entries: entries,
                total: entries.count,
                state: .idle,
                draft: .empty,
                unsent: []
            ))

        let window = try makeTestWindow()
        let controller = ChatHistoryController(appState: appState, viewModel: vm)
        window.rootViewController = controller
        window.makeKeyAndVisible()
        controller.view.frame = window.bounds
        controller.view.layoutIfNeeded()
        controller.setInsets(top: 100, bottom: 390)

        for _ in 0..<20 { try? await Task.sleep(for: .milliseconds(25)) }

        let cv = try #require(controller.view.subviews.compactMap { $0 as? UICollectionView }.first)
        func maxY() -> CGFloat {
            max(-cv.contentInset.top, cv.contentSize.height + cv.contentInset.bottom - cv.bounds.height)
        }

        // A light upward scroll (>24pt, still inside the 80pt button threshold) immediately unpins auto-follow
        // without flickering the floating scroll-to-bottom button.
        var reportedNearBottom = true
        controller.onNearBottomChange = { reportedNearBottom = $0 }
        cv.contentOffset.y = maxY() - 40
        controller.scrollViewDidEndDecelerating(cv)
        #expect(reportedNearBottom, "scroll-to-bottom button should stay quiet for a small 40pt nudge")
        let offsetBeforeBackgroundReply = cv.contentOffset.y
        vm.applyEntry(
            .assistant(
                ProjectedAssistantEntry(
                    seq: 13, id: "e13", parts: [.text(text: "一条新到达的后台回复\n\n第二行\n\n第三行")])))
        for _ in 0..<15 { try? await Task.sleep(for: .milliseconds(25)) }
        #expect(
            abs(cv.contentOffset.y - offsetBeforeBackgroundReply) < 2,
            "must not yank reader away after a light upward scroll")
        #expect(!reportedNearBottom, "once new content pushes reader >80pt from bottom, the button appears")

        // Now reader sends a message (triggering scrollToBottom()) while AI reply streams in concurrently.
        controller.scrollToBottom()
        vm.applyEntry(.user(ProjectedUserEntry(seq: 14, id: "e14", text: "你好 Gooko")))
        controller.isGenerating = true
        try? await Task.sleep(for: .milliseconds(40))

        vm.applyLiveEvent(
            .object([
                "type": .string("message_update"),
                "assistantMessageEvent": .object(["type": .string("thinking_delta"), "delta": .string("思考中")]),
            ]))
        vm.applyLiveEvent(
            .object([
                "type": .string("message_update"),
                "assistantMessageEvent": .object(["type": .string("text_delta"), "delta": .string("你好，我在。有什么要我做的？")]),
            ]))
        try? await Task.sleep(for: .milliseconds(80))

        vm.applyEntry(
            .assistant(
                ProjectedAssistantEntry(
                    seq: 15,
                    id: "e15",
                    parts: [.thinking(text: "思考中"), .text(text: "你好，我在。有什么要我做的？")]
                )))
        vm.applyState(.idle)
        controller.isGenerating = false

        // Wait past UIKit's 0.3s setContentOffset animation duration.
        for _ in 0..<25 { try? await Task.sleep(for: .milliseconds(25)) }

        #expect(
            abs(cv.contentOffset.y - maxY()) < 2,
            "must land at bottom after AI finishes: offset=\(cv.contentOffset.y) maxY=\(maxY())")
    }

    @MainActor
    @Test(
        "Prepending older history off-main preserves exact viewport position and prefetches well ahead of the top edge")
    func seamlessPrependKeepsViewportAnchored() async throws {
        let appState = AppState()
        let vm = ConversationViewModel(id: "conv-prepend")

        func makeEntries(_ range: ClosedRange<Int>) -> [ProjectedEntry] {
            range.map { i in
                let text = "消息 #\(i)\n内容第一行\n内容第二行\n内容第三行"
                if i % 2 == 1 {
                    return .user(ProjectedUserEntry(seq: i, id: "e\(i)", text: text))
                }
                return .assistant(ProjectedAssistantEntry(seq: i, id: "e\(i)", parts: [.text(text: text)]))
            }
        }

        // Initial snapshot: seq 51...80 (older seq 1...50 still on server).
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "conv-prepend",
                epoch: 1,
                seq: 80,
                entries: makeEntries(51...80),
                total: 80,
                state: .idle,
                draft: .empty,
                unsent: []
            ))

        let window = try makeTestWindow()
        let controller = ChatHistoryController(appState: appState, viewModel: vm)
        var needOlderCount = 0
        var atTopEdge = false
        controller.onNeedOlder = { needOlderCount += 1 }
        controller.onNearTopEdgeChange = { atTopEdge = $0 }
        window.rootViewController = controller
        window.makeKeyAndVisible()
        controller.view.frame = window.bounds
        controller.view.layoutIfNeeded()
        controller.setInsets(top: 100, bottom: 72)

        for _ in 0..<25 { try? await Task.sleep(for: .milliseconds(25)) }

        let cv = try #require(controller.view.subviews.compactMap { $0 as? UICollectionView }.first)
        let layout = try #require(cv.collectionViewLayout as? ChatListLayout)
        // Scroll up to ~1200pt from top (well above the 120pt spinner edge, inside the 4-screen prefetch runway).
        let targetOffset = -cv.contentInset.top + 1200
        cv.contentOffset.y = targetOffset
        controller.scrollViewDidEndDecelerating(cv)
        #expect(needOlderCount >= 1, "prefetch should trigger well ahead of the top edge")
        #expect(!atTopEdge, "top loading pill should stay hidden while still 1200pt below the top edge")

        // Remember the visual Y on screen of item 15 (seq 66) before prepending 20 older rows.
        let trackedOldIndex = 15
        let oldFrame = try #require(layout.frame(at: trackedOldIndex))
        let visualTopBefore = oldFrame.minY - cv.contentOffset.y

        await vm.prependHistoryOffMain(makeEntries(31...50))
        for _ in 0..<25 { try? await Task.sleep(for: .milliseconds(25)) }

        let newFrame = try #require(layout.frame(at: trackedOldIndex + 20))
        let visualTopAfter = newFrame.minY - cv.contentOffset.y
        #expect(
            abs(visualTopAfter - visualTopBefore) < 1.5,
            "visible row jumped from \(visualTopBefore) to \(visualTopAfter)")
    }

    @MainActor
    @Test(
        "Tapping scroll-to-bottom through SwiftUI ChatHistoryList updates isNearBottom back to true so the button hides"
    )
    func scrollToBottomViaSwiftUIHidesButton() async throws {
        let appState = AppState()
        let vm = ConversationViewModel(id: "conv-scroll-btn")

        var entries: [ProjectedEntry] = []
        for i in 1...24 {
            let text = "消息第 \(i) 条\n第二行\n第三行\n第四行"
            if i % 2 == 1 {
                entries.append(.user(ProjectedUserEntry(seq: i, id: "e\(i)", text: text)))
            } else {
                entries.append(.assistant(ProjectedAssistantEntry(seq: i, id: "e\(i)", parts: [.text(text: text)])))
            }
        }
        vm.applySnapshot(
            SnapshotPayload(
                conversation: "conv-scroll-btn",
                epoch: 1,
                seq: entries.count,
                entries: entries,
                total: entries.count,
                state: .idle,
                draft: .empty,
                unsent: []
            ))

        final class Probe {
            var renderedNearBottom = true
            var triggerScrollToBottom: (() -> Void)?
        }

        struct HarnessView: View {
            let appState: AppState
            let vm: ConversationViewModel
            let probe: Probe
            @State private var isNearBottom = true
            @State private var scrollToBottomTick = 0

            var body: some View {
                let _ = { probe.renderedNearBottom = isNearBottom }()
                ChatHistoryList(
                    appState: appState,
                    viewModel: vm,
                    bubbleTone: .session,
                    isGenerating: false,
                    scrollToBottomTick: scrollToBottomTick,
                    insets: EdgeInsets(top: 100, leading: 0, bottom: 72, trailing: 0),
                    onNearBottomChange: { value in
                        isNearBottom = value
                    },
                    onNearTopEdgeChange: { _ in },
                    onNeedOlder: {},
                    onContinue: {},
                    onSelectText: { _ in },
                    onOpenQuote: { _ in }
                )
                .overlay(alignment: .bottomTrailing) {
                    if !isNearBottom {
                        Color.clear.frame(width: 1, height: 1)
                    }
                }
                .onAppear {
                    probe.triggerScrollToBottom = {
                        scrollToBottomTick += 1
                    }
                }
            }
        }

        let probe = Probe()
        let window = try makeTestWindow()
        let host = UIHostingController(rootView: HarnessView(appState: appState, vm: vm, probe: probe))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()

        for _ in 0..<25 { try? await Task.sleep(for: .milliseconds(25)) }

        func findCollectionView(in root: UIView) -> UICollectionView? {
            if let cv = root as? UICollectionView { return cv }
            for sub in root.subviews {
                if let found = findCollectionView(in: sub) { return found }
            }
            return nil
        }
        func findHistoryController(in vc: UIViewController) -> ChatHistoryController? {
            if let history = vc as? ChatHistoryController { return history }
            for child in vc.children {
                if let found = findHistoryController(in: child) { return found }
            }
            return nil
        }

        let cv = try #require(findCollectionView(in: host.view))
        let controller = try #require(findHistoryController(in: host))
        let maxY = max(-cv.contentInset.top, cv.contentSize.height + cv.contentInset.bottom - cv.bounds.height)

        // Simulate user scrolling far up from the bottom so the floating scroll-to-bottom button appears.
        cv.contentOffset.y = max(-cv.contentInset.top, maxY - 400)
        controller.scrollViewDidEndDecelerating(cv)
        controller.scrollViewDidScroll(cv)
        try? await Task.sleep(for: .milliseconds(50))
        #expect(!probe.renderedNearBottom, "scrolling up 400pt should show the scroll-to-bottom button")

        // Tap the SwiftUI scroll-to-bottom button (increments scrollToBottomTick -> updateUIViewController -> scrollToBottom()).
        probe.triggerScrollToBottom?()
        for _ in 0..<25 { try? await Task.sleep(for: .milliseconds(25)) }

        #expect(probe.renderedNearBottom, "tapping scroll-to-bottom must sync isNearBottom back to true in SwiftUI")
        #expect(abs(cv.contentOffset.y - maxY) < 2, "must reach the bottom: offset=\(cv.contentOffset.y) maxY=\(maxY)")
    }

    @MainActor
    @Test(
        "markAllRead clears unread when connected, suppresses stale broadcasts, preserves newer replies, and ignores background/offline"
    )
    func markAllReadClearsLocalUnreadImmediately() async {
        func makeSession(_ id: String, unread: Bool, updatedAt: Double) -> ConversationInfo {
            ConversationInfo(
                id: id, kind: "session", title: id, cwd: "/tmp", project: "p1", branch: nil,
                origin: "owner", setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 1,
                extraDirs: [], workspaces: nil, model: nil, unread: unread, unsentMessage: nil, updatedAt: updatedAt,
                preview: nil, lastClientDeviceId: nil, pr: nil
            )
        }
        let appState = AppState()
        let initial = [
            makeSession("s1", unread: true, updatedAt: 100), makeSession("s2", unread: true, updatedAt: 200),
            makeSession("s3", unread: true, updatedAt: 300),
        ]
        await appState.handleTransportEvent(.message(.conversations(initial)))

        // Offline: must not desync local unread state.
        appState.markAllRead(conversations: ["s1"])
        #expect(appState.conversations.map(\.unread) == [true, true, true])

        // Connected + backgrounded: must be a no-op so deferred pushes are not cancelled.
        await appState.handleTransportEvent(.statusChanged(.connected))
        appState.backgroundedAt = Date()
        appState.markAllRead(conversations: ["s1"])
        #expect(appState.conversations.map(\.unread) == [true, true, true])
        appState.backgroundedAt = nil

        // Connected + foreground: clears s1 & s2 immediately.
        appState.markAllRead(conversations: ["s1", "s2", "s1"])
        #expect(appState.conversations.map(\.unread) == [false, false, true])

        // Intermediate broadcast with stale updatedAt stays suppressed for s1, while a newer reply on s2 (updatedAt > 200) surfaces unread!
        await appState.handleTransportEvent(
            .message(
                .conversations([
                    makeSession("s1", unread: true, updatedAt: 100),
                    makeSession("s2", unread: true, updatedAt: 250),
                    makeSession("s3", unread: true, updatedAt: 300),
                ])
            )
        )
        #expect(appState.conversations.map(\.unread) == [false, true, true])
    }

    @MainActor
    @Test("A mark-read that fails makes only what was unread before unread again")
    func failedMarkReadRestoresOnlyUnread() async throws {
        func session(_ id: String, unread: Bool) -> ConversationInfo {
            ConversationInfo(
                id: id, kind: "session", title: id, cwd: "/tmp", project: nil, branch: nil,
                origin: "owner", setup: "ready", setupStage: nil, error: nil, running: false, createdAt: 1,
                extraDirs: [], workspaces: nil, model: nil, unread: unread, unsentMessage: nil, updatedAt: 100,
                preview: nil, lastClientDeviceId: nil, pr: nil
            )
        }
        let appState = AppState(historyCache: HistoryCacheStore(databaseURL: nil))
        await appState.handleTransportEvent(
            .message(.conversations([session("read", unread: false), session("new", unread: true)])))
        await appState.handleTransportEvent(.statusChanged(.connected))
        // There is no socket: both requests fail.
        appState.markAllRead(conversations: ["read", "new"])
        #expect(appState.conversations.map(\.unread) == [false, false])
        for _ in 0..<100 where !appState.pendingMarkReads.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        #expect(appState.pendingMarkReads.isEmpty)
        #expect(appState.conversations.map(\.unread) == [false, true])
    }

    @MainActor
    @Test("The mark of a working turn moves again when its row comes back on screen")
    func workingMarkSurvivesReuse() throws {
        let host = ChatHistoryController(
            appState: AppState(historyCache: HistoryCacheStore(databaseURL: nil)),
            viewModel: ConversationViewModel(id: "conv-mark"))
        let layout = ChatRowLayout(height: 22, nodes: [.spinner(CGRect(x: 16, y: 3, width: 16, height: 16))])
        let cell = ChatRowCell(frame: CGRect(x: 0, y: 0, width: 393, height: 22))
        func marks(in view: UIView) -> [ChatThinkingMarkView] {
            view.subviews.flatMap { ($0 as? ChatThinkingMarkView).map { [$0] } ?? marks(in: $0) }
        }
        cell.apply(layout, rowId: "live", host: host)
        let mark = try #require(marks(in: cell).first)
        #expect(mark.isAnimating)
        cell.prepareForReuse()
        cell.apply(layout, rowId: "live", host: host)
        #expect(mark.isAnimating)
    }

    @Test(
        "Search shows the recent sessions before anything is typed: newest first, of the picked project, none archived")
    func recentSessionsForSearch() {
        func session(_ id: String, project: String, setup: String = "ready", updatedAt: Double) -> ConversationInfo {
            ConversationInfo(
                id: id, kind: "session", title: id, cwd: "/tmp", project: project, branch: nil,
                origin: "owner", setup: setup, setupStage: nil, error: nil, running: false, createdAt: 0,
                extraDirs: [], workspaces: nil, model: nil, unread: false, unsentMessage: nil, updatedAt: updatedAt,
                preview: nil, lastClientDeviceId: nil, pr: nil
            )
        }
        let all = [
            session("a", project: "p1", updatedAt: 100), session("b", project: "p2", updatedAt: 300),
            session("c", project: "p1", updatedAt: 200), session("d", project: "p1", setup: "archived", updatedAt: 400),
        ]
        #expect(HomeSearchResults.recentSessions(all, project: nil).map(\.id) == ["b", "c", "a"])
        #expect(HomeSearchResults.recentSessions(all, project: "p1").map(\.id) == ["c", "a"])
    }

    @MainActor
    @Test("Streaming Markdown transitions pre-render bitmaps without blanking or triggering reloadData")
    func streamingMarkdownNeverBlanksOrFullReloads() async throws {
        let appState = AppState()
        let vm = ConversationViewModel(id: "conv-stream-stability")

        vm.applySnapshot(
            SnapshotPayload(
                conversation: "conv-stream-stability",
                epoch: 1,
                seq: 2,
                entries: [
                    .user(ProjectedUserEntry(seq: 1, id: "e1", text: "帮我写段示例")),
                    .assistant(ProjectedAssistantEntry(seq: 2, id: "e2", parts: [.text(text: "好的，马上。")])),
                ],
                total: 2,
                state: .idle,
                draft: .empty,
                unsent: []
            ))

        let window = try makeTestWindow()
        let controller = ChatHistoryController(appState: appState, viewModel: vm)
        window.rootViewController = controller
        window.makeKeyAndVisible()
        controller.view.frame = window.bounds
        controller.view.layoutIfNeeded()
        controller.setInsets(top: 100, bottom: 72)

        func waitForSettle() async {
            for _ in 0..<12 {
                try? await Task.sleep(for: .milliseconds(25))
            }
        }

        await waitForSettle()
        let cv = try #require(controller.view.subviews.compactMap { $0 as? UICollectionView }.first)
        let baselineReloads = controller.fullReloadCount

        // Turn starts: user prompt -> thinking placeholder -> streaming Markdown tokens that close syntax tokens.
        vm.applyEntry(.user(ProjectedUserEntry(seq: 3, id: "e3", text: "展示 Markdown")))
        vm.applyState(ConversationState(running: true, streaming: true, model: nil, thinkingLevel: nil))
        controller.isGenerating = true
        await waitForSettle()
        #expect(controller.fullReloadCount == baselineReloads, "appending user + thinking must stay incremental")

        let deltas = [
            "先看 **加",
            "粗** 和 `co",
            "de` 语法\n\n## 小节\n\n- 列表",
            "项一\n\n```swift\nlet answer = 42\n```",
        ]
        for delta in deltas {
            vm.applyLiveEvent(
                .object([
                    "type": .string("message_update"),
                    "assistantMessageEvent": .object([
                        "type": .string("text_delta"),
                        "contentIndex": .number(0),
                        "delta": .string(delta),
                    ]),
                ]))
            await waitForSettle()
            let draftCell = cv.visibleCells
                .compactMap { $0 as? ChatRowCell }
                .first { $0.rowView.currentRowId == "live-draft" }
            let cell = try #require(draftCell, "live-draft cell should be visible after streaming delta")
            let textViews = cell.rowView.visibleTextViews
            #expect(!textViews.isEmpty)
            #expect(
                textViews.allSatisfy { $0.hasRenderedContent },
                "streaming Markdown token must stay rendered without blanking")
            #expect(
                controller.fullReloadCount == baselineReloads, "streaming transitions must never trigger reloadData")
        }

        // Stored assistant message replaces live-draft in place.
        let fullText = deltas.joined()
        vm.applyEntry(.assistant(ProjectedAssistantEntry(seq: 4, id: "e4", parts: [.text(text: fullText)])))
        vm.applyState(.idle)
        controller.isGenerating = false
        await waitForSettle()

        let storedCell = cv.visibleCells
            .compactMap { $0 as? ChatRowCell }
            .first { $0.rowView.currentRowId == "e4" }
        let finalCell = try #require(storedCell, "stored assistant row should replace live-draft")
        #expect(finalCell.rowView.visibleTextViews.allSatisfy { $0.hasRenderedContent })
        #expect(controller.fullReloadCount == baselineReloads, "live-draft -> stored turn must not trigger reloadData")
    }

    @MainActor
    @Test("Oversized striped streaming text keeps rendered strips visible across updates")
    func streamingStripedLongTextKeepsRenderedContent() throws {
        let style = ChatMarkdown.Style(
            textColor: palette.label,
            secondaryColor: palette.secondaryLabel,
            linkColor: palette.link,
            palette: palette
        )
        let shortLines = (1...20).map { "第 \($0) 行：流式输出短内容测试。" }.joined(separator: "\n\n")
        let longLines1 = (1...90).map { "第 \($0) 行：流式输出超长内容分段测试，确保超过单张位图像素上限。" }.joined(separator: "\n\n")
        let longLines2 = longLines1 + "\n\n第 91 行：**新增粗体结尾**，验证不会整块闪白。"

        let shortLayout = ChatTextLayout(ChatMarkdown.plain(shortLines, style: style), maxWidth: 361, palette: palette)
        let longLayout1 = ChatTextLayout(ChatMarkdown.plain(longLines1, style: style), maxWidth: 361, palette: palette)
        let longLayout2 = ChatTextLayout(ChatMarkdown.plain(longLines2, style: style), maxWidth: 361, palette: palette)

        let scale: CGFloat = 3
        #expect(ChatTextRenderer.fitsBitmap(shortLayout, scale: scale))
        #expect(!ChatTextRenderer.fitsBitmap(longLayout1, scale: scale))
        #expect(!ChatTextRenderer.fitsBitmap(longLayout2, scale: scale))

        _ = ChatTextRenderer.shared.renderNow(shortLayout, scale: scale)

        let window = try makeTestWindow()
        let view = ChatTextView(frame: CGRect(x: 0, y: 0, width: 361, height: shortLayout.size.height))
        window.addSubview(view)
        view.setLayout(shortLayout, keepStale: false)
        #expect(view.hasRenderedContent)

        // Transition from single bitmap to uncached strips while streaming: stale content stays visible.
        view.frame = CGRect(x: 0, y: 0, width: 361, height: longLayout1.size.height)
        view.setLayout(longLayout1, keepStale: true)
        #expect(view.isStriped)
        #expect(view.hasRenderedContent, "crossing single-bitmap to striped threshold must not flash blank")

        // Pre-render the bottom strips of the next update (matching ChatHistoryController.prerenderSync) and swap.
        for strip in ChatStrip.strips(for: longLayout2).suffix(2) {
            _ = ChatTextRenderer.shared.renderNow(strip, scale: scale)
        }
        view.frame = CGRect(x: 0, y: 0, width: 361, height: longLayout2.size.height)
        view.setLayout(longLayout2, keepStale: true)
        view.updateVisibleRect(CGRect(x: 0, y: max(0, longLayout2.size.height - 852), width: 361, height: 852))
        #expect(view.hasRenderedContent, "striped streaming update with pre-rendered strips must stay rendered")
    }

    @MainActor
    @Test(
        "ConversationViewModel ignores no-op live events and cancels pending draft flush when assistant entry arrives")
    func viewModelStreamingFlushCoalescing() async {
        let vm = ConversationViewModel(id: "conv-flush")
        let triggerBefore = vm.scrollTrigger

        // Tool-call argument deltas do not mutate `rawState.draft` and must not schedule wasted flushes.
        vm.applyLiveEvent(
            .object([
                "type": .string("message_update"),
                "assistantMessageEvent": .object([
                    "type": .string("toolcall_delta"),
                    "contentIndex": .number(0),
                    "delta": .string("{\"cmd\":\"ls\"}"),
                ]),
            ]))
        try? await Task.sleep(for: .milliseconds(60))
        #expect(vm.scrollTrigger == triggerBefore)
        #expect(vm.draftSegments.isEmpty)

        // Arm a 32ms draft flush, then immediately commit the stored assistant entry before the timer fires.
        vm.applyLiveEvent(
            .object([
                "type": .string("message_update"),
                "assistantMessageEvent": .object([
                    "type": .string("text_delta"),
                    "contentIndex": .number(0),
                    "delta": .string("你好"),
                ]),
            ]))
        vm.applyEntry(.assistant(ProjectedAssistantEntry(seq: 1, id: "e1", parts: [.text(text: "你好")])))
        let triggerAfterEntry = vm.scrollTrigger
        try? await Task.sleep(for: .milliseconds(60))
        #expect(vm.draftSegments.isEmpty)
        #expect(
            vm.scrollTrigger == triggerAfterEntry, "stale pendingDraftFlush must be cancelled by assistant applyEntry")
    }

    @Test("An unread note from the afternoon says 14:05, also in a region with a 12-hour clock")
    func pendingNoteAfternoonTime() throws {
        // Needs a 12-hour region to catch anything, as the simulator's default (en_US) is.
        let afternoon = try #require(
            Calendar.current.date(from: DateComponents(year: 2026, month: 3, day: 4, hour: 14, minute: 5)))
        let note = PendingNoteSummary(
            id: 1, text: "CI failed", priority: "info", createdAt: afternoon.timeIntervalSince1970 * 1000)
        guard case .notice(_, _, let body, _, _, _) = PendingNotesRow.row([note], assistantName: "Biscuit")?.kind else {
            Issue.record("Expected the pending notes notice")
            return
        }
        #expect(body.contains("**14:05**"))
    }

    @Test("Notes the assistant has not read yet end the list as one notice, after the newest turn only")
    func pendingNotesRow() {
        let note = PendingNoteSummary(
            id: 1, subject: "s1", text: "Session「看看。再看」 停下了。最后的回复：好了", priority: "info", createdAt: 0)
        let items: [DisplayItem] = [
            .assistant(
                id: "a1", segments: [.text(id: "t1", markdown: "hi")], toolImages: [], stop: nil, files: [:])
        ]
        L10n.withLanguage(.zhHans) {
            let rows = ChatRow.rows(
                items: items, draft: [], isGenerating: false, pendingNotes: [note], assistantName: "Biscuit")
            #expect(rows.last?.id == "pending-notes")
            if case .notice(_, let preview, _, _, let count, let tag) = rows.last?.kind {
                #expect(preview == "Session「看看。再看」 停下了")
                #expect(tag == "Biscuit 未读")
                #expect(count == 1)
            }
            #expect(
                ChatRow.rows(items: items, draft: [], isGenerating: false, atLatest: false, pendingNotes: [note]).last?
                    .id == "a1")
            // The headline is the first routine note with something to say, under its routine's name.
            let empty = PendingNoteSummary(id: 2, text: " ", priority: "info", createdAt: 0, routine: "早报")
            let found = PendingNoteSummary(id: 3, text: "CI 失败。主分支", priority: "info", createdAt: 0, routine: "夜检")
            let routineRows = ChatRow.rows(
                items: items, draft: [], isGenerating: false, pendingNotes: [empty, found], assistantName: "Biscuit")
            if case .notice(let title, _, _, _, _, _) = routineRows.last?.kind {
                #expect(title.contains("夜检") && title.contains("CI 失败"))
                #expect(!title.contains("早报"))
            } else {
                Issue.record("Expected the pending notes notice")
            }
        }
        L10n.withLanguage(.en) {
            let rows = ChatRow.rows(
                items: items, draft: [], isGenerating: false, pendingNotes: [note], assistantName: "Biscuit")
            if case .notice(_, _, _, _, _, let tag) = rows.last?.kind {
                #expect(tag == "Unread by Biscuit")
            }
            // A coding session (no assistant name) takes them with the next message.
            let session = ChatRow.rows(
                items: items, draft: [], isGenerating: false, pendingNotes: [note], assistantName: nil)
            if case .notice(_, _, _, _, _, let tag) = session.last?.kind {
                #expect(tag == "Read with your next message")
            }
        }
    }

    @Test(
        "ChatUnseenTracker counts appended non-user items accurately and ignores user messages, compactions, and deletions"
    )
    func unseenTrackerCountsAppendedItems() {
        let base: [DisplayItem] = [
            .user(id: "u1", text: "hi", files: [], answers: []),
            .assistant(
                id: "a1", segments: [.text(id: "t1", markdown: "hello")], toolImages: [], stop: nil, files: [:]),
        ]
        #expect(ChatUnseenTracker.countUnseen(in: base, after: "a1") == 0)

        let withNew =
            base + [
                .user(id: "u2", text: "next", files: [], answers: []),
                .compaction(id: "c1", summary: "compact", time: nil),
                .notice(id: "n1", title: "后台通知", preview: "done", body: "body", time: nil),
                .assistant(
                    id: "a2", segments: [.text(id: "t2", markdown: "reply 1")], toolImages: [], stop: nil, files: [:]),
                .routineResult(id: "r1", title: "report", body: "ok"),
            ]
        #expect(ChatUnseenTracker.countUnseen(in: withNew, after: "a1") == 3)
        // Deleting the last item never fabricates an unseen count.
        #expect(ChatUnseenTracker.countUnseen(in: [base[0]], after: "a1") == 0)
        #expect(ChatUnseenTracker.countUnseen(in: withNew, after: nil) == 0)
        let overflow =
            base
            + (0..<120).map { i in
                DisplayItem.notice(id: "n-\(i)", title: "t", preview: "p", body: "b", time: nil)
            }
        #expect(ChatUnseenTracker.countUnseen(in: overflow, after: "a1") == 100)
    }

}
