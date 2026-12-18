import Foundation

/// What a maintenance tool call changed for good (the profile, a memory file, a project, an action, a skill, a
/// scheduled task), as the server sends it with the call's result (`tool_result.receipt`, src/shared/receipts.ts).
public struct ToolReceipt: Sendable, Equatable, Codable {
    public enum Kind: String, Sendable, Codable {
        case profile, memory, project, action, skill, schedule
        case actionDelete = "action-delete"
        case skillDelete = "skill-delete"
        case scheduleDelete = "schedule-delete"
    }

    public struct DiffChunk: Sendable, Equatable, Codable {
        public let removed: String?
        public let added: String?

        public init(removed: String? = nil, added: String? = nil) {
            self.removed = removed
            self.added = added
        }
    }

    public struct Preview: Sendable, Equatable, Codable {
        /// "write" (the whole text, `content`) or "edit" (`changes`).
        public let mode: String
        public let content: String?
        public let changes: [DiffChunk]?

        public init(mode: String, content: String? = nil, changes: [DiffChunk]? = nil) {
            self.mode = mode
            self.content = content
            self.changes = changes
        }
    }

    /// The same for two calls that changed the same thing: a turn shows them as one.
    public let key: String
    public let kind: Kind
    /// What was changed: `USER.md`, a memory file's path, a project's id, an action as `/name`, a skill's or a task's name.
    public let target: String
    /// The id of the project changed, or of the one an action belongs to.
    public let project: String?
    public let detail: String?
    public let preview: Preview?

    public init(
        key: String, kind: Kind, target: String, project: String? = nil, detail: String? = nil, preview: Preview? = nil
    ) {
        self.key = key
        self.kind = kind
        self.target = target
        self.project = project
        self.detail = detail
        self.preview = preview
    }

    /// The receipt's line: "已记住 memory/notes.md" / "Remembered memory/notes.md". A project is said by the name the
    /// app knows for its id.
    public func words(_ names: StepNames = StepNames()) -> String {
        switch kind {
        case .profile: L10n.t("receipt.profile")
        case .memory: L10n.t("receipt.memory", target)
        case .project: L10n.t("receipt.project", shownProject(names) ?? target)
        case .action: L10n.t("receipt.action", target)
        case .actionDelete: L10n.t("receipt.actionDelete", target)
        case .skill: L10n.t("receipt.skill", target)
        case .skillDelete: L10n.t("receipt.skillDelete", target)
        case .schedule: L10n.t("receipt.schedule", target)
        case .scheduleDelete: L10n.t("receipt.scheduleDelete", target)
        }
    }

    /// The name the line says for the changed project (its id until the app knows the name); nil for any other kind.
    public func shownProject(_ names: StepNames) -> String? {
        guard kind == .project else { return nil }
        let id = project ?? target
        return names.project[id] ?? id
    }
}

/// The receipts of one turn as shown (src/shared/receipts.ts `mergeReceipts`, test/fixtures/turn-assembly.json).
public enum TurnReceipts {
    /// How many changes two edits of the same thing show together.
    static let maxChanges = 8

    /// In the order of their calls, calls that changed the same thing (`key`) as one receipt at the place of the first:
    /// its detail is the last one given; two edits show their changes together, and a later whole write, or an edit
    /// after a write, replaces the preview.
    public static func merged(_ receipts: [ToolReceipt]) -> [ToolReceipt] {
        var out: [ToolReceipt] = []
        var indexByKey: [String: Int] = [:]
        for receipt in receipts {
            guard let at = indexByKey[receipt.key] else {
                indexByKey[receipt.key] = out.count
                out.append(receipt)
                continue
            }
            let first = out[at]
            let detail = receipt.detail.flatMap { $0.isEmpty ? nil : $0 } ?? first.detail
            out[at] = ToolReceipt(
                key: first.key, kind: first.kind, target: first.target, project: first.project, detail: detail,
                preview: mergedPreview(first.preview, receipt.preview))
        }
        return out
    }

    /// What a turn's calls kept, from the receipts on its tool steps.
    public static func of(_ segments: [TurnSegment]) -> [ToolReceipt] {
        var receipts: [ToolReceipt] = []
        for case .process(_, let steps) in segments {
            for case .tool(_, _, _, _, _, _, let detail?) in steps {
                if let receipt = detail.receipt { receipts.append(receipt) }
            }
        }
        return receipts.count > 1 ? merged(receipts) : receipts
    }

    private static func mergedPreview(_ prev: ToolReceipt.Preview?, _ next: ToolReceipt.Preview?)
        -> ToolReceipt.Preview?
    {
        guard let next else { return prev }
        guard let prev else { return next }
        if prev.mode == "edit", next.mode == "edit" {
            let changes = (prev.changes ?? []) + (next.changes ?? [])
            return ToolReceipt.Preview(mode: "edit", changes: Array(changes.prefix(maxChanges)))
        }
        return next
    }
}
