import Foundation

public enum AskQuestionKind: String, Sendable, Equatable, Codable {
    case decision
    case approval
}

public struct AskOption: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let title: String
    public let summary: String?
    public let recommended: Bool

    public init(id: String, title: String, summary: String? = nil, recommended: Bool = false) {
        self.id = id
        self.title = title
        self.summary = summary
        self.recommended = recommended
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        summary = try c.decodeIfPresent(String.self, forKey: .summary)
        recommended = try c.decodeIfPresent(Bool.self, forKey: .recommended) ?? false
    }
}

public struct AskFact: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(label):\(value)" }
    public let label: String
    public let value: String

    public init(label: String, value: String) {
        self.label = label
        self.value = value
    }
}

public struct AskQuestion: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let callId: String
    public let index: Int
    public let header: String?
    public let question: String
    public let context: String?
    public let kind: AskQuestionKind
    public let multiSelect: Bool
    public let options: [AskOption]
    public let facts: [AskFact]

    public init(
        id: String,
        callId: String,
        index: Int,
        header: String?,
        question: String,
        context: String? = nil,
        kind: AskQuestionKind,
        multiSelect: Bool,
        options: [AskOption],
        facts: [AskFact]
    ) {
        self.id = id
        self.callId = callId
        self.index = index
        self.header = header
        self.question = question
        self.context = context
        self.kind = kind
        self.multiSelect = multiSelect
        self.options = options
        self.facts = facts
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        callId = try c.decode(String.self, forKey: .callId)
        index = try c.decode(Int.self, forKey: .index)
        header = try c.decodeIfPresent(String.self, forKey: .header)
        question = try c.decode(String.self, forKey: .question)
        context = try c.decodeIfPresent(String.self, forKey: .context)
        kind = try c.decodeIfPresent(AskQuestionKind.self, forKey: .kind) ?? .decision
        multiSelect = try c.decodeIfPresent(Bool.self, forKey: .multiSelect) ?? false
        options = try c.decodeIfPresent([AskOption].self, forKey: .options) ?? []
        facts = try c.decodeIfPresent([AskFact].self, forKey: .facts) ?? []
    }
}

public struct PendingDecisionBatch: Codable, Sendable, Equatable, Identifiable {
    public var id: String { callId }
    public let callId: String
    public let questions: [AskQuestion]
    public let submitting: Bool
    /// Set for a `request_update` card: approving it starts this server update request (`server.update.start`) instead of
    /// sending an answer; declining answers as usual. Built on the device from `Dock.attention`, never on the wire.
    public let updateRequest: String?
    /// Shown while the turn runs (`AttentionItem.inTurn`), which waits on it unless it `keepsWorking`. From
    /// `Dock.attention` too.
    public let inTurn: Bool
    public let keepsWorking: Bool
    /// The running turn stands still until this is answered.
    public var holdsTurn: Bool { inTurn && !keepsWorking }

    private enum CodingKeys: String, CodingKey {
        case callId, questions, submitting
    }

    public init(
        callId: String, questions: [AskQuestion], submitting: Bool = false, updateRequest: String? = nil,
        inTurn: Bool = false, keepsWorking: Bool = false
    ) {
        self.callId = callId
        self.questions = questions
        self.submitting = submitting
        self.updateRequest = updateRequest
        self.inTurn = inTurn
        self.keepsWorking = keepsWorking
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        callId = try c.decode(String.self, forKey: .callId)
        questions = try c.decodeIfPresent([AskQuestion].self, forKey: .questions) ?? []
        submitting = try c.decodeIfPresent(Bool.self, forKey: .submitting) ?? false
        updateRequest = nil
        inTurn = false
        keepsWorking = false
    }

    /// A server-sent update card as one approval question in the interface's language (the desktop app's
    /// `formatUpdateDecisionCard`).
    public static func update(callId: String, card: PendingUpdateCard, submitting: Bool = false) -> PendingDecisionBatch
    {
        let short = { (sha: String) in String(sha.prefix(9)) }
        let commits =
            card.behind == 1 ? L10n.t("serverUpdate.commitCountOne") : L10n.t("serverUpdate.commitCount", card.behind)
        let facts = [
            AskFact(label: L10n.t("serverUpdate.current"), value: short(card.from)),
            AskFact(
                label: L10n.t("serverUpdate.target"),
                value: short(card.to) + (card.source.flatMap { $0.isEmpty ? nil : " (\($0))" } ?? "")),
            AskFact(
                label: L10n.t("serverUpdate.changes"),
                value: commits + (card.subject.flatMap { $0.isEmpty ? nil : " · \($0)" } ?? "")),
        ]
        let question = AskQuestion(
            id: "\(callId):0", callId: callId, index: 0, header: L10n.t("serverUpdate.cardHeader"),
            question: L10n.t("serverUpdate.cardQuestion"), context: nil, kind: .approval, multiSelect: false,
            options: [],
            facts: facts)
        return PendingDecisionBatch(
            callId: callId, questions: [question], submitting: submitting, updateRequest: card.request)
    }
}

public enum AskDecisionAnswer: Sendable, Equatable {
    case approve
    case decline
    case skip
    case choice(option: String? = nil, options: [String] = [], text: String? = nil)
}

public struct AnsweredItem: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(header ?? ""):\(question):\(answer)" }
    public let header: String?
    public let question: String
    public let answer: String
    public let skipped: Bool?

    public var isSkipped: Bool {
        skipped == true
    }

    public init(header: String? = nil, question: String, answer: String, skipped: Bool? = nil) {
        self.header = header
        self.question = question
        self.answer = answer
        self.skipped = skipped
    }
}

/// Pure Swift 6 port of `apps/desktop/src/decisions.ts`.
public enum DecisionParser {
    public static func describeAnswer(
        question: AskQuestion,
        answer: AskDecisionAnswer,
        approveLabel: String? = nil,
        declineLabel: String? = nil,
        skipLabel: String? = nil
    ) -> String {
        switch answer {
        case .approve:
            return approveLabel ?? L10n.t("decision.approve")
        case .decline:
            return declineLabel ?? L10n.t("decision.decline")
        case .skip:
            return skipLabel ?? L10n.t("common.skip")
        case .choice(let option, let options, let text):
            var parts: [String] = []
            if !options.isEmpty {
                for id in options {
                    if let found = question.options.first(where: { $0.id == id }) {
                        parts.append(found.title)
                    } else {
                        parts.append(id)
                    }
                }
            } else if let option {
                if let found = question.options.first(where: { $0.id == option }) {
                    parts.append(found.title)
                } else {
                    parts.append(option)
                }
            }
            if let extra = text?.trimmingCharacters(in: .whitespacesAndNewlines), !extra.isEmpty {
                parts.append(extra)
            }
            return parts.joined(separator: L10n.t("tool.listSeparator"))
        }
    }

    /// Builds structured `AnsweredItem` values for the wire `answer` command (the server formats model-facing text).
    public static func buildAnswerItems(
        pairs: [(question: AskQuestion, answer: AskDecisionAnswer)],
        approveLabel: String? = nil,
        declineLabel: String? = nil,
        skipLabel: String? = nil
    ) -> [AnsweredItem] {
        pairs.compactMap { pair in
            let described = describeAnswer(
                question: pair.question,
                answer: pair.answer,
                approveLabel: approveLabel,
                declineLabel: declineLabel,
                skipLabel: skipLabel
            )
            guard !described.isEmpty else { return nil }
            return AnsweredItem(
                header: pair.question.header,
                question: pair.question.question,
                answer: described,
                skipped: pair.answer == .skip
            )
        }
    }
}
