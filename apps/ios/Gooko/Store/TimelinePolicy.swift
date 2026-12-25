import Foundation

/// A system wake-up as it is drawn: the server's line, worded, and what opens under it.
public struct SystemTriggerItem: Sendable, Equatable {
    public let id: String
    public let title: String
    /// What the turn's wake-ups up to this one say together: the last one's stands for the turn.
    public let turnTitle: String
    /// The same without how a command went (`TriggerLine.named`).
    public let turnNamed: String
    public let body: String
    public let failed: Bool
    public let turnFailed: Bool
    /// Folded into the turn that follows it.
    public let absorbable: Bool

    public init(
        id: String,
        line: TriggerLine,
        lines: [TriggerLine]? = nil,
        jobs: [JobOutcomeDetail] = [],
        body: String,
        absorbable: Bool
    ) {
        self.id = id
        self.title = line.words
        self.turnTitle = lines.map { $0.map(\.words).joined(separator: " · ") } ?? title
        self.turnNamed = (lines ?? [line]).map(\.named).joined(separator: " · ")
        self.body = jobs.isEmpty ? body : jobs.map(Self.detail).joined(separator: "\n\n")
        self.failed = line.failed
        self.turnFailed = (lines ?? [line]).contains(where: \.failed)
        self.absorbable = absorbable
    }

    private static func detail(_ job: JobOutcomeDetail) -> String {
        var lines = ["\(job.description)\n\(job.outcome)"]
        if let logPath = job.logPath, !logPath.isEmpty { lines.append("Log: \(logPath)") }
        if let tail = job.tail, !tail.isEmpty { lines.append("```\n\(tail)\n```") }
        return lines.joined(separator: "\n")
    }
}

/// Words the headlines of server-projected notices.
public enum TimelinePolicy {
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
}
