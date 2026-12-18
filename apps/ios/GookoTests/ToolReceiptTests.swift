import Foundation
import Testing

@testable import Gooko

/// A turn's receipts: what the server says each maintenance call changed (`tool_result.receipt`), joined and worded
/// here. The joining rules are pinned with the desktop app by test/fixtures/turn-assembly.json (`TurnAssemblyTests`).
@Suite("Tool receipts")
struct ToolReceiptTests {
    private static let all: [ToolReceipt] = [
        ToolReceipt(key: "profile:USER.md", kind: .profile, target: "USER.md"),
        ToolReceipt(key: "memory:memory/notes.md", kind: .memory, target: "memory/notes.md"),
        ToolReceipt(key: "project:acme-app", kind: .project, target: "acme-app", project: "acme-app"),
        ToolReceipt(key: "action:acme-app:review", kind: .action, target: "/review", project: "acme-app"),
        ToolReceipt(key: "action-delete:acme-app:review", kind: .actionDelete, target: "/review", project: "acme-app"),
        ToolReceipt(key: "skill:weekly-digest", kind: .skill, target: "weekly-digest"),
        ToolReceipt(key: "skill-delete:weekly-digest", kind: .skillDelete, target: "weekly-digest"),
        ToolReceipt(key: "schedule:daily", kind: .schedule, target: "Daily PR check"),
        ToolReceipt(key: "schedule-delete:daily", kind: .scheduleDelete, target: "daily"),
    ]

    @Test("Says each kind of receipt in the reader's language, a project by the name the app knows")
    func words() {
        let names = StepNames(project: ["acme-app": "Acme App"])
        L10n.withLanguage(.en) {
            #expect(
                Self.all.map { $0.words(names) } == [
                    "Updated profile", "Remembered memory/notes.md", "Updated project Acme App", "Saved action /review",
                    "Deleted action /review", "Saved skill weekly-digest", "Deleted skill weekly-digest",
                    "Saved scheduled task Daily PR check", "Deleted scheduled task daily",
                ])
            // Until the app knows the project's name, its id stands in.
            #expect(Self.all[2].words() == "Updated project acme-app")
        }
        L10n.withLanguage(.zhHans) {
            #expect(
                Self.all.map { $0.words(names) } == [
                    "已更新个人说明", "已记住 memory/notes.md", "已更新项目 Acme App", "已保存快捷指令 /review", "已删除快捷指令 /review",
                    "已保存技能 weekly-digest", "已删除技能 weekly-digest", "已保存定时任务 Daily PR check", "已删除定时任务 daily",
                ])
        }
        // Only a changed project is said by a name the app looks up: a row is laid out again when that name arrives.
        #expect(Self.all.compactMap { $0.shownProject(names) } == ["Acme App"])
        #expect(Self.all[2].shownProject(StepNames()) == "acme-app")
    }

    @Test("A receipt comes off the wire with every kind, and a turn's are read from its tool steps")
    func wireAndSteps() throws {
        for receipt in Self.all {
            #expect(try JSONDecoder().decode(ToolReceipt.self, from: JSONEncoder().encode(receipt)) == receipt)
        }
        let kinds = try JSONDecoder().decode(
            [ToolReceipt.Kind].self,
            from: Data(
                #"["profile","memory","project","action","action-delete","skill","skill-delete","schedule","schedule-delete"]"#
                    .utf8))
        #expect(kinds == Self.all.map(\.kind))

        func step(_ id: String, _ receipt: ToolReceipt?) -> ProcessStep {
            .tool(
                id: id, name: "edit", summary: "", isError: false, output: nil, isRunning: false,
                detail: ToolStepDetail(label: .unlabeled("edit"), input: "", receipt: receipt))
        }
        let detailed = ToolReceipt(
            key: "project:acme-app", kind: .project, target: "acme-app", project: "acme-app", detail: "env: +API_URL")
        let segments: [TurnSegment] = [
            .process(id: "p1", steps: [step("c1", Self.all[1]), step("c2", nil), step("c3", Self.all[2])]),
            .text(id: "t1", markdown: "Noted."),
            .process(id: "p2", steps: [step("c4", detailed), .thinking(id: "th", text: "Done.")]),
        ]
        // The second save of the project joins the first, at its place, with the detail it gave.
        #expect(TurnReceipts.of(segments) == [Self.all[1], detailed])
        // A thought folded onto a step, or a stop that broke it off, keeps what the step carries.
        let kept = ToolStepDetail(label: .unlabeled("edit"), input: "", thoughtMs: 2400, receipt: Self.all[1])
        #expect(kept.withThought("Why.").receipt == Self.all[1])
        #expect(kept.withThought("Why.").thoughtMs == 2400)
        #expect(kept.withInterrupted().receipt == Self.all[1])
    }

    @Test("A folded thought's heading says how long it took once that is a second")
    func thoughtTitle() {
        L10n.withLanguage(.en) {
            #expect(ProcessLive.thoughtTitle(nil) == "Thought")
            #expect(ProcessLive.thoughtTitle(999) == "Thought")
            #expect(ProcessLive.thoughtTitle(2400) == "Thought for 2s")
            #expect(ProcessLive.thoughtTitle(75_000) == "Thought for 1m 15s")
        }
        L10n.withLanguage(.zhHans) {
            #expect(ProcessLive.thoughtTitle(2400) == "思考 2 秒")
        }
    }
}
