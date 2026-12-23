import Foundation
import Testing
@testable import Gooko

@Suite("MessageParser")
struct MessageParserTests {
    private func decodeEntry(_ raw: String) throws -> ProjectedEntry {
        try JSONDecoder().decode(ProjectedEntry.self, from: Data(raw.utf8))
    }

    @Test("Decodes v12 user entry with server-projected clean text and FileObjects")
    func parsesUserFilesTrailer() throws {
        let sha = String(repeating: "a", count: 64)
        let entry = try decodeEntry(
            """
            {
              "seq": 1,
              "id": "u-files",
              "kind": "user",
              "text": "帮我看看这张截图",
              "files": [
                {"id":"\(sha)","name":"shot.png","mediaType":"image/png","size":1234}
              ]
            }
            """)
        let items = MessageParser.buildDisplayItems(from: [entry])
        #expect(items.count == 1)
        guard case .user(_, let text, let files, _, _, _, _) = items[0] else {
            Issue.record("Expected user item")
            return
        }
        #expect(text == "帮我看看这张截图")
        #expect(files.count == 1)
        #expect(files[0].id == sha)
        #expect(files[0].isRenderableInlineImage == true)
    }

    @Test("An attachment-only user entry renders without text, while an empty user entry is hidden")
    func hidesAttachmentOnlyLine() {
        let sha = String(repeating: "b", count: 64)
        let attachmentOnly = ProjectedEntry.user(
            ProjectedUserEntry(
                seq: 1,
                id: "u-img",
                text: "",
                files: [
                    FileObject(id: sha, name: "shot.png", mediaType: "image/png", size: 1)
                ]
            ))
        let items = MessageParser.buildDisplayItems(from: [attachmentOnly])
        #expect(items.count == 1)
        if case .user(_, let text, let files, _, _, _, _) = items[0] {
            #expect(text.isEmpty)
            #expect(files.count == 1)
        } else {
            Issue.record("Expected attachment-only user item")
        }

        let empty = ProjectedEntry.user(ProjectedUserEntry(seq: 2, id: "u-empty", text: ""))
        #expect(MessageParser.buildDisplayItems(from: [empty]).isEmpty)
    }

    @Test("A user entry keeps its clean text and its files, and an unknown field on it is ignored")
    func keepsUserTextAndFiles() throws {
        let sha = String(repeating: "c", count: 64)
        let entry = try decodeEntry(
            """
            {
              "seq": 1,
              "id": "u-clean",
              "kind": "user",
              "text": "你好你好",
              "files": [
                {"id":"\(sha)","name":"photo.jpg","mediaType":"image/jpeg","size":6,"width":1500,"height":2000}
              ],
              "missingFiles": [
                {"name":"gone.pdf","mediaType":"application/pdf","size":0,"missing":true}
              ]
            }
            """)
        let items = MessageParser.buildDisplayItems(from: [entry])
        guard case .user(_, let text, let files, _, _, _, _) = items.first else {
            Issue.record("Expected user item")
            return
        }
        #expect(text == "你好你好")
        #expect(files.map(\.name) == ["photo.jpg"])
    }

    @Test("Decodes partial FileObject fields cleanly from v12 user entries")
    func parsesPartialAttachmentRef() throws {
        let sha = String(repeating: "d", count: 64)
        let entry = try decodeEntry(
            """
            {
              "seq": 1,
              "id": "u-partial",
              "kind": "user",
              "text": "看这个",
              "files": [
                {"id":"\(sha)","name":"photo.PNG","mediaType":"image/png","size":0}
              ]
            }
            """)
        let items = MessageParser.buildDisplayItems(from: [entry])
        guard case .user(_, let text, let files, _, _, _, _) = items.first else {
            Issue.record("Expected user item")
            return
        }
        #expect(text == "看这个")
        #expect(files.count == 1)
        #expect(files[0].isRenderableInlineImage == true)
        #expect(files[0].size == 0)
    }

    @Test("A video FileObject keeps its id, length and dimensions")
    func parsesVideoAttachment() throws {
        let sha = String(repeating: "e", count: 64)
        let entry = try decodeEntry(
            """
            {
              "seq": 1,
              "id": "u-vid",
              "kind": "user",
              "text": "看这段录屏",
              "files": [
                {"id":"\(sha)","name":"clip.mov","mediaType":"video/quicktime","size":3000,"width":442,"height":960,"durationMs":46167,"hasThumb":true}
              ]
            }
            """)
        let items = MessageParser.buildDisplayItems(from: [entry])
        guard case .user(_, let text, let files, _, _, _, _) = items.first else {
            Issue.record("Expected user item")
            return
        }
        #expect(text == "看这段录屏")
        #expect(files.first?.id == sha)
        #expect(files.first?.isVideo == true)
        #expect(files.first?.durationMs == 46167)
        #expect(
            ChatVideoInfo(fileId: sha, mediaType: "video/quicktime", durationMs: 46167, name: "clip.mov").lengthLabel
                == "0:46")
    }

    @Test("The owner to-do is the turn's last line, hidden from the text; a later message without one clears it")
    func parsesOwnerTodo() {
        func turn(_ entries: [(String, String?)]) -> DisplayItem? {
            let projected = entries.enumerated().map { index, pair in
                ProjectedEntry.assistant(
                    ProjectedAssistantEntry(
                        seq: index + 1,
                        id: "a\(index)",
                        parts: [.text(text: pair.0)],
                        todo: pair.1
                    ))
            }
            return MessageParser.buildDisplayItems(from: projected).last
        }
        guard
            case .assistant(_, let segments, _, _, _, _, let todo, _, _) = turn([
                ("好了，PR 已开。", "看看 PR")
            ])
        else {
            Issue.record("Expected an assistant turn")
            return
        }
        #expect(todo == "看看 PR")
        if case .text(_, let markdown) = segments.first { #expect(markdown == "好了，PR 已开。") }
        guard case .assistant(_, _, _, _, _, _, let cleared, _, _) = turn([("", "看看"), ("我继续改了。", nil)]) else {
            Issue.record("Expected a cleared assistant turn")
            return
        }
        #expect(cleared == nil)
    }

    @Test("Renders server-projected background notes with headline, body, time, and count")
    func stripsNoticeBoilerplate() {
        let notice = ProjectedEntry.notice(
            ProjectedNoticeEntry(
                seq: 10,
                id: "n-idle",
                notice: .notes(
                    ProjectedNotesNotice(
                        count: 1,
                        time: "09:15",
                        preview: "Session 「fix1234」 完成了。",
                        body: "**09:15** Session 「fix1234」 完成了。"
                    ))
            ))
        L10n.withLanguage(.zhHans) {
            let items = MessageParser.buildDisplayItems(from: [notice])
            #expect(items.count == 1)
            if case .notice(_, let title, _, let body, let time, let count) = items[0] {
                #expect(title == "1 条后台通知")
                #expect(time == "09:15")
                #expect(count == 1)
                #expect(!body.hasPrefix("[Gooko notes]"))
                #expect(!body.contains("While you were idle"))
            } else {
                Issue.record("Expected notice item")
            }
        }
    }

    @Test("A routine's result is its own item: its name and time, and the report without the model-facing first line")
    func routineResult() {
        let entry = ProjectedEntry.notice(
            ProjectedNoticeEntry(
                seq: 11,
                id: "rr-1",
                timestamp: 1_795_916_700_000,
                notice: .routineResult(name: "日报", conversationId: "run-x", body: "## 昨天\n- 合并了 PR")
            ))
        let items = MessageParser.buildDisplayItems(from: [entry])
        guard case .routineResult(let id, let title, let body) = items.first else {
            Issue.record("Expected a routine result")
            return
        }
        #expect(id == "rr-1")
        #expect(title.hasPrefix("日报  "))
        #expect(!title.contains("·"))
        #expect(body == "## 昨天\n- 合并了 PR")
    }

    @Test("A memory tidy-up's report is the line itself; a long one opens to the whole text")
    func memoryReport() {
        func item(_ content: String) -> DisplayItem? {
            let entry = ProjectedEntry.notice(
                ProjectedNoticeEntry(seq: 12, id: "d-1", notice: .dream(body: content)))
            return MessageParser.buildDisplayItems(from: [entry]).first
        }
        guard case .notice(_, let title, _, let body, _, _) = item("开始整理记忆") else {
            Issue.record("Expected a notice")
            return
        }
        #expect(title == "开始整理记忆")
        #expect(body.isEmpty)
        let long = "记忆整理完了：处理了 4 条笔记，改了 preferences.md、money.md。"
        guard case .notice(_, let longTitle, _, let longBody, _, _) = item(long) else {
            Issue.record("Expected a notice")
            return
        }
        #expect(longTitle == long)
        #expect(longBody == long)
    }

    @Test("Extracts host paths from Markdown image URLs and ignores remote HTTP URLs")
    func extractsHostPathsFromMarkdownImageURLs() throws {
        let abs = try #require(URL(string: "/Users/test/.gooko/sessions/main/evidence/desktop-full-2.png"))
        #expect(MarkdownImagePath.hostPath(from: abs) == "/Users/test/.gooko/sessions/main/evidence/desktop-full-2.png")

        let tilde = try #require(URL(string: "~/.gooko/uploads/main/a%20b.png"))
        #expect(MarkdownImagePath.hostPath(from: tilde) == "~/.gooko/uploads/main/a b.png")

        let fileURL = try #require(URL(string: "file:///Users/test/.gooko/uploads/shot.png"))
        #expect(MarkdownImagePath.hostPath(from: fileURL) == "/Users/test/.gooko/uploads/shot.png")

        let https = try #require(URL(string: "https://example.com/a.png"))
        #expect(MarkdownImagePath.hostPath(from: https) == nil)
    }

    @Test("Extracts tool-result images and deduplicates files already embedded in Markdown")
    func extractsAndDeduplicatesToolImages() {
        let idA = String(repeating: "a", count: 64)
        let idB = String(repeating: "b", count: 64)
        let fileA = FileObject(id: idA, name: "a.png", mediaType: "image/png", size: 100, sourcePath: "/tmp/a.png")
        let fileB = FileObject(id: idB, name: "b.png", mediaType: "image/png", size: 100, sourcePath: "/tmp/b.png")
        let assistant1 = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1,
                id: "a-img-1",
                parts: [
                    .toolCall(
                        callId: "c1", name: "computer_screenshot", args: .object([:]),
                        step: ToolStepLabel(verb: .tool, subject: "computer_screenshot", activity: .computer)),
                    .toolCall(
                        callId: "c2", name: "browser_screenshot", args: .object([:]),
                        step: ToolStepLabel(verb: .tool, subject: "browser_screenshot", activity: .browser)),
                ]
            ))
        let res1 = ProjectedEntry.toolResult(
            ProjectedToolResultEntry(
                seq: 2,
                id: "r1",
                callId: "c1",
                toolName: "computer_screenshot",
                output: "{\"imagePath\": \"/tmp/a.png\"}",
                files: [ToolFileItem(file: fileA, source: "path")]
            ))
        let res2 = ProjectedEntry.toolResult(
            ProjectedToolResultEntry(
                seq: 3,
                id: "r2",
                callId: "c2",
                toolName: "browser_screenshot",
                output: "{\"screenshotPath\": \"/tmp/b.png\"}",
                files: [ToolFileItem(file: fileB, source: "path")]
            ))
        let assistant2 = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 4,
                id: "a-img-2",
                parts: [.text(text: "已截图：![shot](gooko://files/\(idA))")],
                files: [idA: fileA],
                embeddedFileIds: [idA]
            ))
        let items = MessageParser.buildDisplayItems(from: [assistant1, res1, res2, assistant2])
        #expect(items.count == 1)
        if case .assistant(_, _, let toolImages, _, _, _, _, _, _) = items[0] {
            #expect(toolImages.count == 1)
            #expect(toolImages[0].file.id == idB)
        } else {
            Issue.record("Expected assistant item with deduplicated tool image")
        }
    }

    @Test("Carries the host's FileObjects into assistant turns and tool images, and decodes them from JSON")
    func carriesMediaRefs() throws {
        let idA = String(repeating: "a", count: 64)
        let idD = String(repeating: "d", count: 64)
        let projected = try decodeEntry(
            """
            {
              "seq": 7,
              "id": "a1",
              "kind": "assistant",
              "parts": [
                {"type": "tool_call", "callId": "c1", "name": "render", "args": {}, "step": {"verb": "tool", "subject": "render", "activity": "generic"}},
                {"type": "text", "text": "![house](gooko://files/\(idA))"}
              ],
              "files": {"\(idA)": {"id": "\(idA)", "name": "house.png", "mediaType": "image/png", "size": 500, "width": 1600, "height": 900}},
              "embeddedFileIds": ["\(idA)"]
            }
            """)
        if case .assistant(let a) = projected {
            #expect(abs((a.files?[idA]?.aspectRatio ?? 0) - 16.0 / 9.0) < 0.001)
        } else {
            Issue.record("Expected decoded assistant entry")
        }
        let toolFile = FileObject(
            id: idD, name: "shot.png", mediaType: "image/png", size: 200, width: 10, height: 20,
            sourcePath: "/tmp/shot.png")
        let toolResult = ProjectedEntry.toolResult(
            ProjectedToolResultEntry(
                seq: 8,
                id: "r1",
                callId: "c1",
                toolName: "render",
                output: "{\"imagePath\": \"/tmp/shot.png\"}",
                files: [ToolFileItem(file: toolFile, source: "path")]
            ))
        let items = MessageParser.buildDisplayItems(from: [projected, toolResult])
        guard case .assistant(_, _, let toolImages, _, let files, _, _, _, _) = items.first else {
            Issue.record("Expected an assistant turn")
            return
        }
        #expect(files[idA]?.id == idA)
        #expect(toolImages.first?.file.id == idD)
    }

    @Test("A picture `read` opened keeps its call and its sourcePath, so the answer that embeds the file hides it")
    func readImagesCarryCallAndPath() {
        let id1 = String(repeating: "1", count: 64)
        let id2 = String(repeating: "2", count: 64)
        let idAns = String(repeating: "3", count: 64)
        let call = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1,
                id: "a1",
                parts: [
                    .toolCall(
                        callId: "c1", name: "read", args: .object(["path": .string("/tmp/shot.png")]),
                        step: ToolStepLabel(verb: .read, target: "/tmp/shot.png", group: .read, activity: .read)),
                    .toolCall(
                        callId: "c2", name: "read", args: .object(["path": .string("/tmp/other.png")]),
                        step: ToolStepLabel(verb: .read, target: "/tmp/other.png", group: .read, activity: .read)),
                ]
            ))
        let res1 = ProjectedEntry.toolResult(
            ProjectedToolResultEntry(
                seq: 2,
                id: "r1",
                callId: "c1",
                toolName: "read",
                files: [
                    ToolFileItem(
                        file: FileObject(id: id1, name: "shot.png", mediaType: "image/png", size: 50),
                        source: "inline")
                ]
            ))
        let res2 = ProjectedEntry.toolResult(
            ProjectedToolResultEntry(
                seq: 3,
                id: "r2",
                callId: "c2",
                toolName: "read",
                files: [
                    ToolFileItem(
                        file: FileObject(id: id2, name: "other.png", mediaType: "image/png", size: 50),
                        source: "inline")
                ]
            ))
        let answer = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 4,
                id: "a2",
                parts: [.text(text: "![shot](gooko://files/\(idAns))")],
                files: [
                    idAns: FileObject(
                        id: idAns, name: "shot.png", mediaType: "image/png", size: 100, sourcePath: "/tmp/shot.png")
                ],
                embeddedFileIds: [idAns]
            ))
        guard
            case .assistant(_, let segments, let toolImages, _, _, _, _, _, _) = MessageParser.buildDisplayItems(
                from: [call, res1, res2, answer]).first
        else {
            Issue.record("Expected an assistant turn")
            return
        }
        #expect(toolImages.map(\.callId) == ["c2"])
        #expect(toolImages.first?.sourcePath == "/tmp/other.png")
        guard case .process(let processId, _) = segments.first else {
            Issue.record("Expected the process first")
            return
        }
        #expect(ChatRowLayoutEngine.Builder.placeToolImages(toolImages, in: segments)[processId]?.count == 1)
    }

    @Test("A reply stopped for a tool call written as text carries structured EntryStop.aborted(leakedToolCall:)")
    func leakedToolCallStops() {
        let entry = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 1,
                id: "a1",
                parts: [.text(text: "Let me ask.")],
                stop: .aborted(leakedToolCall: "ask_user")
            ))
        guard
            case .assistant(_, _, _, let stop, _, _, _, _, _) = MessageParser.buildDisplayItems(from: [entry]).first
        else {
            Issue.record("Expected an assistant turn")
            return
        }
        #expect(stop == .aborted(leakedToolCall: "ask_user"))
    }

    @Test("A streaming draft's process row keeps its id when the answer text starts after it")
    func draftProcessIdIsStable() {
        var draft = LiveDraft(parts: [DraftPart(type: "thinking", text: "Let me look")])
        let before = MessageParser.buildDraftSegments(from: draft).first?.id
        draft.parts[0].text += " at the file."
        draft.parts.append(DraftPart(type: "text", text: "Here it is"))
        let after = MessageParser.buildDraftSegments(from: draft).first?.id
        #expect(before != nil)
        #expect(before == after)
    }

    @Test("Splits standalone Markdown images outside code fences without breaking code blocks")
    func splitsStandaloneMarkdownImages() {
        let md = """
            刚截了一张原图：

            ![桌面原图](/Users/test/.gooko/sessions/main/evidence/desktop-full-2.png)

            ```md
            ![not-an-image](/tmp/code.png)
            ```

            如果没显示，路径在上面。
            """
        let parts = MarkdownImageSplitter.split(md)
        #expect(parts.count == 3)
        if case .text(_, let before) = parts[0] {
            #expect(before == "刚截了一张原图：")
        } else {
            Issue.record("Expected leading text part")
        }
        if case .image(_, let alt, let src) = parts[1] {
            #expect(alt == "桌面原图")
            #expect(src == "/Users/test/.gooko/sessions/main/evidence/desktop-full-2.png")
        } else {
            Issue.record("Expected standalone image part")
        }
        if case .text(_, let after) = parts[2] {
            #expect(after.contains("![not-an-image](/tmp/code.png)"))
            #expect(after.contains("如果没显示"))
        } else {
            Issue.record("Expected trailing text part with preserved code fence")
        }
    }

    @MainActor
    @Test("Groups consecutive assistant turns, trims thinking, hides ask_user from tools, and collapses notices")
    func buildsDisplayItems() {
        let notice = ProjectedEntry.notice(
            ProjectedNoticeEntry(
                seq: 1,
                id: "n1",
                notice: .notes(
                    ProjectedNotesNotice(
                        count: 1,
                        time: "09:00",
                        preview: "Session 「demo」 停下了。",
                        body: "**09:00** Session 「demo」 停下了。\n详细内容"
                    ))
            ))
        let assistant1 = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 2,
                id: "a1",
                parts: [
                    .thinking(text: "\n先检查代码\n\n"),
                    .toolCall(
                        callId: "t1", name: "bash", args: .object(["command": .string("git status")]),
                        step: ToolStepLabel(verb: .run, target: "git status", activity: .git)),
                ]
            ))
        let toolRes = ProjectedEntry.toolResult(
            ProjectedToolResultEntry(
                seq: 3,
                id: "tr1",
                callId: "t1",
                toolName: "bash",
                isError: false,
                output: "clean"
            ))
        let assistant2 = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 4,
                id: "a2",
                parts: [.text(text: "一切正常。")]
            ))

        L10n.withLanguage(.zhHans) {
            let items = MessageParser.buildDisplayItems(from: [notice, assistant1, toolRes, assistant2])
            #expect(items.count == 2)

            if case .notice(_, let title, _, let body, _, _) = items[0] {
                #expect(title == "1 条后台通知")
                #expect(body.contains("Session 「demo」 停下了。"))
            } else {
                Issue.record("Expected notice as first display item")
            }

            if case .assistant(_, let segments, _, _, _, _, _, _, _) = items[1] {
                #expect(segments.count == 2)
                if case .process(_, let steps) = segments[0] {
                    #expect(steps.count == 2)
                    if case .thinking(_, let text) = steps[0] {
                        #expect(text == "先检查代码")
                    }
                    if case .tool(_, let name, let summary, let isError, let output, _, let detail) = steps[1] {
                        #expect(name == "bash")
                        #expect(summary == "运行 git status")
                        #expect(detail?.input.contains("git status") == true)
                        #expect(isError == false)
                        #expect(output == "clean")
                    }
                }
                if case .text(_, let md) = segments[1] {
                    #expect(md == "一切正常。")
                }
            } else {
                Issue.record("Expected grouped assistant turn as second item")
            }
        }
    }

    @Test("Folds multi-round finished assistant turns and formats elapsed duration")
    func foldsMultiRoundAssistantTurnAndFormatsDuration() {
        let segments: [TurnSegment] = [
            .process(
                id: "p1",
                steps: [.tool(id: "t1", name: "bash", summary: "ls", isError: false, output: "ok", isRunning: false)]),
            .text(id: "m1", markdown: "先检查一下。"),
            .process(
                id: "p2",
                steps: [.tool(id: "t2", name: "read", summary: "a.ts", isError: false, output: "ok", isRunning: false)]),
            .text(id: "m2", markdown: "最终结论。"),
        ]
        let folded = MessageParser.foldFinishedSegments(segments)
        #expect(folded.folded == true)
        #expect(folded.segments.count == 2)
        if case .process(let procId, let steps) = folded.segments[0] {
            #expect(procId == "p1")
            #expect(steps.count == 3)
            if case .narration(_, let text) = steps[1] {
                #expect(text == "先检查一下。")
            } else {
                Issue.record("Expected intermediate narration step inside folded process")
            }
        } else {
            Issue.record("Expected folded leading process segment")
        }
        if case .text(_, let finalMd) = folded.segments[1] {
            #expect(finalMd == "最终结论。")
        } else {
            Issue.record("Expected final answer text segment")
        }
        L10n.withLanguage(.zhHans) {
            #expect(MessageParser.formatTurnDuration(15_000) == "15 秒")
            #expect(MessageParser.formatTurnDuration(348_000) == "5 分 48 秒")
        }
        L10n.withLanguage(.en) {
            #expect(MessageParser.formatTurnDuration(15_000) == "15s")
            #expect(MessageParser.formatTurnDuration(348_000) == "5m 48s")
        }
    }

    @Test("Preserves server-cleaned notice body, finding headline, and code identifiers")
    func cleansNoticeSessionSlugs() {
        let notice = ProjectedEntry.notice(
            ProjectedNoticeEntry(
                seq: 12,
                id: "n-slug",
                notice: .notes(
                    ProjectedNotesNotice(
                        count: 1,
                        time: "21:29",
                        preview: "Session 「Checkout」 停下了。详见 (useAppNavigation)。",
                        body: "**21:29** Session 「Checkout」 停下了。详见 (useAppNavigation)。"
                    ))
            ))
        let items = MessageParser.buildDisplayItems(from: [notice])
        guard case .notice(_, _, _, let body, let time, let count) = items.first else {
            Issue.record("Expected notice item")
            return
        }
        #expect(time == "21:29")
        #expect(count == 1)
        #expect(!body.contains("15c3c4"))
        #expect(body.contains("(useAppNavigation)"))
    }

    @Test("Parses compaction entries into calm collapsible timeline dividers without dropping summary")
    func parsesCompactionEntries() {
        let compaction = ProjectedEntry.compaction(
            ProjectedCompactionEntry(
                seq: 2,
                id: "cmp-1",
                timestamp: 1_795_839_000_000,
                summary: "保留了核心决策与后续计划。"
            ))
        let items = MessageParser.buildDisplayItems(from: [compaction])
        guard case .compaction(let id, let summary, let time) = items.first else {
            Issue.record("Expected compaction item")
            return
        }
        #expect(id == "cmp-1")
        #expect(summary == "保留了核心决策与后续计划。")
        #expect(time != nil)
        #expect(items.first?.copyableText == "保留了核心决策与后续计划。")
    }

    @MainActor
    @Test("v12 FileObject images keep dimensions and inline read tool images deduplicate by sourcePath in answer")
    func parsesExternalizedInlineImagesAndDedupsToolImages() {
        let shaA = String(repeating: "a", count: 64)
        let shaB = String(repeating: "b", count: 64)
        let path = "/Users/me/.gooko/sessions/s/tmp/shot.png"
        let userEntry = ProjectedEntry.user(
            ProjectedUserEntry(
                seq: 1,
                id: "u-ext",
                text: "check this",
                files: [
                    FileObject(id: shaA, name: "shot.png", mediaType: "image/png", size: 512, width: 640, height: 480)
                ]
            ))
        let callEntry = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 2,
                id: "a-call",
                parts: [
                    .toolCall(
                        callId: "tc1", name: "read", args: .object(["path": .string(path)]),
                        step: ToolStepLabel(verb: .read, target: path, group: .read, activity: .read))
                ]
            ))
        let toolEntry = ProjectedEntry.toolResult(
            ProjectedToolResultEntry(
                seq: 3,
                id: "t-res",
                callId: "tc1",
                toolName: "read",
                output: "Read image file [image/png]",
                files: [
                    ToolFileItem(
                        file: FileObject(
                            id: shaA, name: "shot.png", mediaType: "image/png", size: 512, width: 640, height: 480,
                            sourcePath: path),
                        source: "inline"
                    )
                ]
            ))
        let answerEntry = ProjectedEntry.assistant(
            ProjectedAssistantEntry(
                seq: 4,
                id: "a-ans",
                parts: [.text(text: "Done.\n\n![shot](gooko://files/\(shaB))")],
                files: [
                    shaB: FileObject(
                        id: shaB, name: "shot.png", mediaType: "image/png", size: 1024, width: 1280, height: 960,
                        sourcePath: path)
                ],
                embeddedFileIds: [shaB]
            ))
        let items = MessageParser.buildDisplayItems(from: [userEntry, callEntry, toolEntry, answerEntry])
        #expect(items.count == 2)
        guard case .user(_, _, let files, _, _, _, _) = items[0] else {
            Issue.record("Expected user item")
            return
        }
        #expect(files.count == 1)
        #expect(files[0].id == shaA)
        #expect(files[0].width == 640)
        #expect(files[0].height == 480)
        guard case .assistant(_, _, let toolImages, _, _, _, _, _, _) = items[1] else {
            Issue.record("Expected assistant item")
            return
        }
        // Resized read image (shaA) must be hidden because the answer already embeds the same path (shaB).
        #expect(toolImages.isEmpty)
        // Copyable text restores readable paths instead of leaking raw gooko:// URIs.
        #expect(items[1].copyableText?.contains(path) == true)
        #expect(items[1].copyableText?.contains("gooko://") == false)
    }

    @Test("v11 trigger entries parse as absorbable SystemTriggerItems with details and fallback")
    func parsesBackgroundCustomMessageTriggers() {
        let jobEntry = ProjectedEntry.trigger(
            ProjectedTriggerEntry(
                seq: 1,
                id: "bg-job-1",
                intent: "job",
                name: "Background command",
                absorb: true,
                details: .job(
                    jobs: [
                        JobOutcomeDetail(
                            id: "job_1", description: "Build", command: "pnpm build", outcome: "exited with 0",
                            duration: "4s", exitCode: 0, failed: false, logPath: nil, tail: nil)
                    ], failed: false),
                body: "Background command \"Build\" exited with 0."
            ))
        let prFallbackEntry = ProjectedEntry.trigger(
            ProjectedTriggerEntry(
                seq: 2,
                id: "bg-pr-1",
                intent: "pr_follow",
                name: "PR follow-up",
                absorb: true,
                details: nil,
                body: "PR #42 CI failed."
            ))
        let items = MessageParser.buildDisplayItems(from: [jobEntry, prFallbackEntry])
        #expect(items.count == 2)
        guard case .trigger(_, let jobTrigger) = items[0] else {
            Issue.record("Expected job trigger to parse as .trigger")
            return
        }
        #expect(jobTrigger.kind == .jobs)
        #expect(jobTrigger.absorbable)
        #expect(!jobTrigger.failed)
        guard case .trigger(_, let prTrigger) = items[1] else {
            Issue.record("Expected pr_follow trigger to parse as .trigger")
            return
        }
        #expect(prTrigger.kind == .prFollow)
        #expect(prTrigger.absorbable)
    }

    @Test("Decodes server-projected owner to-do and handles omitted todo cleanly")
    func ownerTodoMatchesSharedRules() throws {
        let withTodo = try decodeEntry(
            """
            {"seq":1,"id":"a-todo","kind":"assistant","parts":[{"type":"text","text":"Hi"}],"todo":"Review the PR"}
            """)
        let withTodoItems = MessageParser.buildDisplayItems(from: [withTodo])
        guard case .assistant(_, _, _, _, _, _, let todo, _, _) = withTodoItems.first else {
            Issue.record("Expected assistant item with todo")
            return
        }
        #expect(todo == "Review the PR")

        let noTodo = try decodeEntry(
            """
            {"seq":2,"id":"a-none","kind":"assistant","parts":[{"type":"text","text":"All set."}]}
            """)
        let items = MessageParser.buildDisplayItems(from: [noTodo])
        guard case .assistant(_, let segments, _, _, _, _, let clearedTodo, _, _) = items.first else {
            Issue.record("Expected assistant item")
            return
        }
        #expect(clearedTodo == nil)
        if case .text(_, let md) = segments.first {
            #expect(md == "All set.")
        } else {
            Issue.record("Expected text segment")
        }
    }

    @Test("Server-projected routine-run user messages arrive with clean text and attachments")
    func stripsRoutineRunBlockFromUserMessage() throws {
        let standalone = try decodeEntry(
            """
            {"seq":1,"id":"u-r1","kind":"user","text":"Write the daily report."}
            """)
        guard
            case .user(_, let standaloneText, let standaloneFiles, _, _, _, _) =
                MessageParser.buildDisplayItems(from: [standalone]).first
        else {
            Issue.record("Expected standalone user item")
            return
        }
        #expect(standaloneText == "Write the daily report.")
        #expect(standaloneFiles.isEmpty)

        let sha = String(repeating: "f", count: 64)
        let withAttachment = try decodeEntry(
            """
            {
              "seq": 2,
              "id": "u-r2",
              "kind": "user",
              "text": "Check the screenshot.",
              "files": [
                {"id":"\(sha)","name":"shot.png","mediaType":"image/png","size":100}
              ]
            }
            """)
        guard
            case .user(_, let attachedText, let attachedFiles, _, _, _, _) =
                MessageParser.buildDisplayItems(from: [withAttachment]).first
        else {
            Issue.record("Expected attached user item")
            return
        }
        #expect(attachedText == "Check the screenshot.")
        #expect(attachedFiles.count == 1)
        #expect(attachedFiles.first?.name == "shot.png")
    }
}
