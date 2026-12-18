import Foundation

/// A structured system wake-up or action event (`jobs`, `pr-follow`, `task-handover`, `secret`, or generic `system`).
public struct SystemTriggerItem: Sendable, Equatable {
    public enum Kind: String, Sendable, Equatable {
        case jobs
        case prFollow = "pr-follow"
        case taskHandover = "task-handover"
        case secret
        case system
    }

    public let id: String
    public let kind: Kind
    public let title: String
    public let body: String
    public let failed: Bool
    public let absorbable: Bool
    public let time: String?
    public let count: Int

    public init(
        id: String,
        kind: Kind,
        title: String,
        body: String,
        failed: Bool = false,
        absorbable: Bool = true,
        time: String? = nil,
        count: Int = 1
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.body = body
        self.failed = failed
        self.absorbable = absorbable
        self.time = time
        self.count = count
    }
}

/// Formats server-projected v11 system triggers and notice headlines for iOS timeline rendering.
public enum TimelinePolicy {
    private static let triggerIntents: Set<String> = [
        "job",
        "pr_follow",
        "handover",
        "secret_resume",
    ]

    public static func isTriggerIntent(_ intent: String?) -> Bool {
        guard let intent else { return false }
        return triggerIntents.contains(intent)
    }

    /// Formats a background-notes headline from server-projected `finding` / `member` fields (zero client regexes).
    public static func noticeHeadline(
        finding: ProjectedNotesFinding?,
        member: ProjectedNotesMember?,
        count: Int
    ) -> String {
        let counted = L10n.plural("chat.row.noticeCount", count: count)
        if let finding {
            let sep = L10n.currentLanguage == .en ? ": " : "："
            let text = "\(finding.title)\(sep)\(finding.text)"
            return count > 1 ? L10n.t("chat.row.noticeWithFinding", text, counted) : text
        }
        if let member {
            let line = L10n.t("chat.row.memberNoticeFrom", member.person, member.assistant)
            return count > 1 ? L10n.t("chat.row.noticeWithFinding", line, counted) : line
        }
        return counted
    }

    /// Builds a `SystemTriggerItem` directly from server-supplied `intent`, `absorb`, and `details`.
    public static func buildSystemTrigger(
        id: String,
        intent: String?,
        name: String?,
        details: InputDetails?,
        body: String,
        time: String?,
        absorbable: Bool? = nil
    ) -> SystemTriggerItem {
        let trimmedBody = body.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallbackName = (name?.isEmpty == false) ? name! : "System"

        if case .job(let jobs, let anyFailed) = details {
            let title: String
            if jobs.count == 1, let first = jobs.first {
                let label = clip(first.description)
                title = first.failed ? L10n.t("chat.trigger.jobFailed", label) : L10n.t("chat.trigger.jobEnded", label)
            } else if jobs.count > 1 {
                title =
                    anyFailed
                    ? L10n.t("chat.trigger.jobsFailed", jobs.count)
                    : L10n.t("chat.trigger.jobsEnded", jobs.count)
            } else {
                title = L10n.t("chat.row.backgroundCommand")
            }
            let detail =
                jobs.isEmpty
                ? trimmedBody
                : jobs.map(formatJobDetail).joined(separator: "\n\n")
            return SystemTriggerItem(
                id: id, kind: .jobs, title: title, body: detail, failed: anyFailed,
                absorbable: absorbable ?? true, time: time, count: max(1, jobs.count))
        }

        if case .prFollow(let prNumbers, _, _, _, let summaryBody) = details {
            let title: String
            if prNumbers.count == 1, let num = prNumbers.first {
                title = L10n.t("chat.trigger.prFollowNumber", num)
            } else {
                title = L10n.t("chat.row.prFollow")
            }
            let detail = summaryBody.trimmingCharacters(in: .whitespacesAndNewlines)
            return SystemTriggerItem(
                id: id, kind: .prFollow, title: title, body: detail.isEmpty ? trimmedBody : detail, failed: false,
                absorbable: absorbable ?? true, time: time, count: 1)
        }

        if case .handover(_, let taskTitle, let project) = details {
            let base = L10n.t("chat.trigger.taskHandover", clip(taskTitle.isEmpty ? trimmedBody : taskTitle, max: 48))
            let title = project.map { "\(base)  \(clip($0, max: 24))" } ?? base
            return SystemTriggerItem(
                id: id, kind: .taskHandover, title: title, body: "", failed: false,
                absorbable: absorbable ?? false, time: time, count: 1)
        }

        if case .secretResume(let items) = details {
            let title: String
            if items.count == 1, let first = items.first {
                title =
                    first.isCancelled
                    ? L10n.t("chat.trigger.secretCancelled", first.name)
                    : L10n.t("chat.trigger.secretAuthorized", first.name)
            } else if items.count > 1 {
                title = L10n.plural("chat.trigger.secretsUpdated", count: items.count)
            } else {
                title = fallbackName
            }
            return SystemTriggerItem(
                id: id, kind: .secret, title: title, body: trimmedBody, failed: false,
                absorbable: absorbable ?? true, time: time, count: max(1, items.count))
        }

        switch intent {
        case "job":
            return SystemTriggerItem(
                id: id, kind: .jobs, title: L10n.t("chat.row.backgroundCommand"), body: trimmedBody, failed: false,
                absorbable: absorbable ?? true, time: time, count: 1)
        case "pr_follow":
            return SystemTriggerItem(
                id: id, kind: .prFollow, title: L10n.t("chat.row.prFollow"), body: trimmedBody, failed: false,
                absorbable: absorbable ?? true, time: time, count: 1)
        case "handover":
            return SystemTriggerItem(
                id: id, kind: .taskHandover, title: fallbackName, body: trimmedBody, failed: false,
                absorbable: absorbable ?? false, time: time, count: 1)
        case "secret_resume":
            return SystemTriggerItem(
                id: id, kind: .secret, title: fallbackName, body: trimmedBody, failed: false,
                absorbable: absorbable ?? true, time: time, count: 1)
        default:
            return SystemTriggerItem(
                id: id, kind: .system, title: fallbackName, body: trimmedBody, failed: false,
                absorbable: absorbable ?? true, time: time, count: 1)
        }
    }

    /// Combined headline when multiple system triggers are absorbed into a single assistant turn.
    public static func combinedHeadline(_ triggers: [SystemTriggerItem]) -> String {
        guard !triggers.isEmpty else { return "" }
        if triggers.count == 1 { return triggers[0].title }
        if triggers.allSatisfy({ $0.kind == .jobs }) {
            let total = triggers.reduce(0) { $0 + max(1, $1.count) }
            let failed = triggers.contains(where: \.failed)
            return failed ? L10n.t("chat.trigger.jobsFailed", total) : L10n.t("chat.trigger.jobsEnded", total)
        }
        return triggers.map(\.title).joined(separator: " · ")
    }

    public static func systemTriggerNotice(
        id: String,
        intent: String?,
        name: String?,
        details: InputDetails?,
        body: String,
        time: String?,
        absorbable: Bool? = nil
    ) -> DisplayItem {
        .trigger(
            id: id,
            trigger: buildSystemTrigger(
                id: id, intent: intent, name: name, details: details, body: body, time: time, absorbable: absorbable))
    }

    private static func formatJobDetail(_ job: JobOutcomeDetail) -> String {
        var lines = ["\(job.description)\n\(job.outcome)"]
        if let logPath = job.logPath, !logPath.isEmpty { lines.append("Log: \(logPath)") }
        if let tail = job.tail, !tail.isEmpty { lines.append("```\n\(tail)\n```") }
        return lines.joined(separator: "\n")
    }

    private static func clip(_ text: String, max: Int = 36) -> String {
        let clean = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard clean.count > max else { return clean }
        return String(clean.prefix(max - 1)) + "…"
    }
}
