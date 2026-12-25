import Foundation
import Testing
import UIKit

@testable import Gooko

@Suite("Timeline policy, run result cards, and trigger linking")
struct TimelinePolicyTests {
    @Test(
        "Formats server-projected notice headlines for findings, members, and counts while skipping hidden entries"
    )
    func hidesInternalWakeNotesInLongTerm() throws {
        let hidden = ProjectedEntry.hidden(seq: 1, id: "h-1")
        #expect(MessageParser.buildDisplayItems(from: [hidden]).isEmpty)

        let findingNotice = ProjectedEntry.notice(
            ProjectedNoticeEntry(
                seq: 2,
                id: "n-finding",
                notice: .notes(
                    ProjectedNotesNotice(
                        count: 1,
                        preview: "有进展",
                        body: "[Routine: 早报] 有进展",
                        finding: ProjectedNotesFinding(title: "早报", text: "有进展")
                    ))
            ))
        let findingItems = MessageParser.buildDisplayItems(from: [findingNotice])
        #expect(findingItems.count == 1)
        if case .notice(_, let title, _, _, _, let count) = findingItems[0] {
            #expect(title.contains("早报"))
            #expect(title.contains("有进展"))
            #expect(count == 1)
        } else {
            Issue.record("Expected .notice item")
        }

        let memberHeadline = TimelinePolicy.noticeHeadline(
            finding: nil, member: ProjectedNotesMember(person: "O'Brien", assistant: "Helper (Ops)"), count: 2)
        #expect(memberHeadline.contains("O'Brien"))
        #expect(memberHeadline.contains("Helper (Ops)"))
        #expect(memberHeadline.contains("2"))
        let singleMember = TimelinePolicy.noticeHeadline(
            finding: nil, member: ProjectedNotesMember(person: "Alice", assistant: "Pip"), count: 1)
        #expect(singleMember.contains("Alice"))
        #expect(singleMember.contains("Pip"))
        let countOnly = TimelinePolicy.noticeHeadline(finding: nil, member: nil, count: 3)
        #expect(!countOnly.isEmpty)
    }

    @Test("Projects notes cards into compact and expanded RunResultCard items")
    func parsesRunResultCards() throws {
        let projected = ProjectedEntry.notice(
            ProjectedNoticeEntry(
                seq: 1,
                id: "n-cards",
                timestamp: 1_797_211_200_000,
                notice: .notes(
                    ProjectedNotesNotice(
                        count: 2,
                        time: "09:20",
                        preview: "",
                        body: "",
                        cards: [
                            RunResultCard(
                                kind: "assistant",
                                conversationId: "assistant_1",
                                title: "Pip",
                                state: "done",
                                at: 1_797_211_200_000,
                                reply: "改好了。\n- **SOUL.md**：更新规则\n```ts\nconst x = 1;\n```",
                                preview: "改好了。 SOUL.md：更新规则"
                            ),
                            RunResultCard(
                                kind: "session",
                                conversationId: "session_2",
                                title: "Fix login",
                                state: "asking",
                                at: 1_797_211_260_000,
                                reply: "需要你定一下方案",
                                questions: ["选方案 A 还是 B？"],
                                expanded: true
                            ),
                        ]
                    ))
            ))
        let items = MessageParser.buildDisplayItems(from: [projected])
        #expect(items.count == 1)
        guard case .runResultCards(let id, let cards, let rest, _) = items[0] else {
            Issue.record("Expected .runResultCards")
            return
        }
        #expect(id == "n-cards")
        #expect(cards.count == 2)
        #expect(cards[0].title == "Pip")
        #expect(cards[0].isExpanded == false)
        #expect(cards[0].preview == "改好了。 SOUL.md：更新规则")
        #expect(cards[1].isExpanded == true)
        #expect(cards[1].questions == ["选方案 A 还是 B？"])
        #expect(rest == nil)
    }

    private func trigger(
        _ id: String, _ line: TriggerLine, lines: [TriggerLine]? = nil, absorb: Bool = true,
        details: InputDetails? = nil, body: String = "raw"
    ) -> DisplayItem? {
        MessageParser.buildSingleNonAssistantItem(
            from: .trigger(
                ProjectedTriggerEntry(
                    seq: 1, id: id, intent: "job", name: "Background command", absorb: absorb, line: line,
                    lines: lines, details: details, body: body)))
    }

    @Test(
        "A turn takes in the wake-ups the server says it absorbs, and its head says what the last one carries for all")
    func foldsAbsorbedTriggers() throws {
        let failed = TriggerLine.job(name: "Run tests", code: 1, failed: true)
        let reply: DisplayItem = .assistant(
            id: "a1", segments: [.text(id: "t1", markdown: "好的")], toolImages: [], stop: nil, files: [:])
        try L10n.withLanguage(.en) {
            let items = try [
                #require(
                    trigger("t1", .handover(name: "Compare prices", project: "acme-app"), absorb: false, body: "")),
                #require(trigger("t2", failed)),
                #require(trigger("t3", .pr(number: 42), lines: [failed, .pr(number: 42)])),
                reply,
            ]
            let linked = ChatRow.linkSystemTriggers(items, hasLiveDraft: false)
            #expect(linked.absorbedIndices == [1, 2])
            let head = try #require(linked.triggersByAssistantIndex[3]?.last)
            #expect(head.turnTitle == "Background command “Run tests” exited with code 1 · PR #42 follow-up")
            // The turn is marked for the failed command, though the last line is the pull request's.
            #expect(head.turnFailed)
            #expect(!head.failed)
        }
    }

    @Test("How the command that woke a turn went is said in its head only once the turn ended without a reply")
    func outcomeWithoutReply() {
        let failed = L10n.withLanguage(.en) {
            SystemTriggerItem(
                id: "t1", line: .job(name: "Run tests", code: 1, failed: true), body: "", absorbable: true)
        }
        let steps: TurnSegment = .process(
            id: "p", steps: [.tool(id: "c", name: "read", summary: "", isError: false, output: nil, isRunning: false)])
        func headSaysOutcome(_ segments: [TurnSegment], stop: EntryStop? = nil, settled: Bool = true) -> Bool {
            let kind = ChatRow.Kind.assistant(
                segments: segments, toolImages: [], stop: stop, files: [:], streaming: false, folded: true,
                triggers: [failed])
            var row = ChatRow(id: "a", kind: kind, gapAbove: 0)
            row.settled = settled
            let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
            let context = ChatLayoutContext(width: 393, palette: palette, expanded: [], collapsed: [])
            return ChatRowLayoutEngine.layout(row, context: context).nodes.contains {
                if case .text(_, let text) = $0 { text.attributed.string.contains("code 1") } else { false }
            }
        }
        L10n.withLanguage(.en) {
            #expect(!headSaysOutcome([steps, .text(id: "t", markdown: "All good")]))
            #expect(headSaysOutcome([steps]))
            // Its reply is being written in the row below.
            #expect(!headSaysOutcome([steps], settled: false))
        }
    }

    @Test("A background command's outcome opens under its line, any other wake-up opens on its body")
    func triggerDetail() {
        let job = JobOutcomeDetail(
            id: "job_1", description: "Run tests", outcome: "exited with code 1", exitCode: 1, failed: true,
            tail: "2 failed")
        let line = TriggerLine.job(name: "Run tests", code: 1, failed: true)
        guard case .trigger(_, let withJob) = trigger("t1", line, details: .job(jobs: [job], failed: true)),
            case .trigger(_, let withBody) = trigger("t2", .pr(number: 42), body: "PR #42 CI failed")
        else {
            Issue.record("Expected .trigger items")
            return
        }
        #expect(withJob.body == "Run tests\nexited with code 1\n```\n2 failed\n```")
        #expect(withBody.body == "PR #42 CI failed")
    }

    @Test("A result card that stands open lays out its screenshots")
    func runResultCardImages() {
        let imgId = String(repeating: "a", count: 64)
        let imgFile = FileObject(
            id: imgId, name: "shot.png", mediaType: "image/png", size: 1024, width: 800, height: 600)
        let card = RunResultCardItem(
            conversationId: "session_img",
            title: "Build report",
            state: .error,
            reply: "Screenshot attached.",
            at: 1_797_211_200_000,
            cut: false,
            questions: [],
            files: [imgId: imgFile],
            galleryIds: [imgId],
            isExpanded: true
        )
        let row = ChatRow(id: "n-img", kind: .runResultCards(cards: [card], rest: nil, time: "10:00"), gapAbove: 0)
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        let ctx = ChatLayoutContext(width: 393, palette: palette, expanded: [], collapsed: [])
        let layout = ChatRowLayoutEngine.layout(row, context: ctx)
        let hasImageNode = layout.nodes.contains { node in
            if case .image(_, let img) = node, case .file(let f) = img.source {
                return f.id == imgId
            }
            return false
        }
        #expect(hasImageNode == true)
    }

    @Test(
        "A closed result card shows the pictures of its report, not the other screenshots, and gives them up once open")
    func closedCardPictures() {
        let shown = String(repeating: "a", count: 64)
        let left = String(repeating: "b", count: 64)
        let files = [shown, left].map {
            FileObject(id: $0, name: "shot.png", mediaType: "image/png", size: 1024, width: 800, height: 600)
        }
        let card = RunResultCardItem(
            conversationId: "session_img", title: "Build report", state: .done, reply: "Built.",
            at: 1_797_211_200_000, files: [shown: files[0], left: files[1]], embeddedFileIds: [shown],
            galleryIds: [left], preview: "Built.")
        let row = ChatRow(id: "n", kind: .runResultCards(cards: [card], rest: nil, time: "10:00"), gapAbove: 0)
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        func strips(expanded: Set<String>) -> [[String]] {
            let context = ChatLayoutContext(width: 393, palette: palette, expanded: expanded, collapsed: [])
            return ChatRowLayoutEngine.layout(row, context: context).nodes.compactMap { node in
                guard case .imageStrip(_, let images, _) = node else { return nil }
                return images.compactMap { if case .file(let file) = $0.source { file.id } else { nil } }
            }
        }
        #expect(strips(expanded: []) == [[shown]])
        #expect(strips(expanded: ["card:n:0"]).isEmpty)
    }

    @Test("Projects server-supplied notes rest section beneath run result cards")
    func keepsNotesRestWhenSuggestionIdsPresent() throws {
        let projected = ProjectedEntry.notice(
            ProjectedNoticeEntry(
                seq: 1,
                id: "n-cards-sugg",
                timestamp: 1_797_211_200_000,
                notice: .notes(
                    ProjectedNotesNotice(
                        count: 1,
                        preview: "",
                        body: "",
                        suggestionIds: ["sug_1"],
                        cards: [
                            RunResultCard(
                                kind: "session",
                                conversationId: "session_1",
                                title: "Fix bug",
                                state: "done",
                                at: 1_797_211_200_000,
                                reply: "Fixed."
                            )
                        ],
                        rest: ProjectedNotesRest(
                            body: "Added a suggestion for review",
                            preview: "Added a suggestion for review",
                            count: 1,
                            time: "10:00"
                        )
                    ))
            ))
        let items = MessageParser.buildDisplayItems(from: [projected])
        guard case .runResultCards(_, _, let rest, _) = items.first else {
            Issue.record("Expected .runResultCards")
            return
        }
        #expect(rest?.body == "Added a suggestion for review")
    }
}
