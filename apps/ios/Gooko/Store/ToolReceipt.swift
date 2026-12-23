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

/// The receipts of one turn as shown (src/shared/receipts.ts `latestReceipts`, test/fixtures/turn-assembly.json).
public enum TurnReceipts {
    /// What a turn's calls kept, from the receipts on its tool steps: one for each thing changed (`key`), at the place
    /// of its first call. The last one given stands for them all: the server joined those before it.
    public static func of(_ segments: [TurnSegment]) -> [ToolReceipt] {
        var out: [ToolReceipt] = []
        for case .process(_, let steps) in segments {
            for case .tool(_, _, _, _, _, _, let detail?) in steps {
                guard let receipt = detail.receipt else { continue }
                if let at = out.firstIndex(where: { $0.key == receipt.key }) {
                    out[at] = receipt
                } else {
                    out.append(receipt)
                }
            }
        }
        return out
    }
}
