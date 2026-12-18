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
                                reply: "改好了。\n- **SOUL.md**：更新规则\n```ts\nconst x = 1;\n```"
                            ),
                            RunResultCard(
                                kind: "session",
                                conversationId: "session_2",
                                title: "Fix login",
                                state: "asking",
                                at: 1_797_211_260_000,
                                reply: "需要你定一下方案",
                                questions: ["选方案 A 还是 B？"]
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
        #expect(cards[0].plainSnippet == "改好了。 SOUL.md：更新规则")
        #expect(cards[1].isExpanded == true)
        #expect(cards[1].questions == ["选方案 A 还是 B？"])
        #expect(rest == nil)
    }

    @Test(
        "Builds structured handover/secret/job/pr triggers from server details, degrades cleanly without details (D21), and folds only absorbable triggers"
    )
    func parsesAndLinksActionTriggers() throws {
        let hItem = TimelinePolicy.systemTriggerNotice(
            id: "u1",
            intent: "handover",
            name: "Task handed over",
            details: .handover(taskId: "task_abc123", title: "调研竞品定价", project: "acme-app"),
            body: "任务页：把「调研竞品定价」交给你来做",
            time: nil
        )
        let sItem = TimelinePolicy.systemTriggerNotice(
            id: "u2",
            intent: "secret_resume",
            name: "Secret",
            details: .secretResume(items: [
                SecretOutcomeDetail(name: "JIRA_TOKEN", action: "authorized"),
                SecretOutcomeDetail(name: "NPM_TOKEN", action: "cancelled"),
            ]),
            body: "已授权密钥「JIRA_TOKEN」\n已取消提供密钥 `NPM_TOKEN`",
            time: nil
        )
        guard case .trigger(_, let hTrig) = hItem, case .trigger(_, let sTrig) = sItem else {
            Issue.record("Expected .trigger items")
            return
        }
        #expect(hTrig.kind == .taskHandover)
        #expect(hTrig.title.contains("调研竞品定价"))
        #expect(hTrig.title.contains("acme-app"))
        #expect(hTrig.absorbable == false)
        #expect(sTrig.kind == .secret)
        #expect(sTrig.count == 2)
        #expect(sTrig.absorbable == true)

        // Structured job & pr_follow triggers.
        let jobTrig = TimelinePolicy.buildSystemTrigger(
            id: "u-job",
            intent: "job",
            name: "Background command",
            details: .job(
                jobs: [
                    JobOutcomeDetail(
                        id: "job_1", description: "Run tests", outcome: "exited with code 1", exitCode: 1, failed: true)
                ],
                failed: true
            ),
            body: "fallback",
            time: nil
        )
        #expect(jobTrig.kind == .jobs)
        #expect(jobTrig.failed == true)
        #expect(jobTrig.title.contains("Run tests"))

        let prTrig = TimelinePolicy.buildSystemTrigger(
            id: "u-pr",
            intent: "pr_follow",
            name: "PR follow-up",
            details: .prFollow(
                prNumbers: [42], failedChecks: 1, hasConflict: false, commentCount: 0, summaryBody: "PR #42 CI failed"),
            body: "fallback",
            time: nil
        )
        #expect(prTrig.kind == .prFollow)
        #expect(prTrig.title.contains("42"))
        #expect(prTrig.body == "PR #42 CI failed")

        // D21 fallback when pre-P2 entry has intent but no details.
        let legacyJob = TimelinePolicy.buildSystemTrigger(
            id: "u-legacy-job", intent: "job", name: "Background command", details: nil, body: "Legacy job text",
            time: nil)
        #expect(legacyJob.kind == .jobs)
        #expect(legacyJob.body == "Legacy job text")
        let legacyHandover = TimelinePolicy.buildSystemTrigger(
            id: "u-legacy-ho", intent: "handover", name: "Task handed over", details: nil, body: "Legacy handover",
            time: nil)
        #expect(legacyHandover.kind == .taskHandover)
        #expect(legacyHandover.title == "Task handed over")
        #expect(legacyHandover.body == "Legacy handover")
        #expect(legacyHandover.absorbable == false)

        let reply: DisplayItem = .assistant(
            id: "a1", segments: [.text(id: "t1", markdown: "好的")], toolImages: [], stop: nil, files: [:])

        let linked = ChatRow.linkSystemTriggers([hItem, sItem, reply], hasLiveDraft: false)
        #expect(!linked.absorbedIndices.contains(0))
        #expect(linked.absorbedIndices.contains(1))
        #expect(linked.triggersByAssistantIndex[2]?.count == 1)
        #expect(linked.triggersByAssistantIndex[2]?.first?.kind == .secret)
    }

    @Test("Expanded RunResultCard lays out card.images and plainPreview strips nested-paren links and headings")
    func runResultCardImagesAndPreview() {
        let preview = RunResultCardItem.plainPreview(
            "Done. ### Summary\nSee [Spec](https://example.com/a_(b)) and __bold__.")
        #expect(preview == "Done. Summary See Spec and bold.")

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
            embeddedFileIds: [],
            galleryIds: [imgId]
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
