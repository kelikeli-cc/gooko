import Foundation

// MARK: - Structured Input Details (aligned with src/protocol.ts)

public struct JobOutcomeDetail: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let description: String
    public let command: String?
    public let outcome: String
    public let duration: String?
    public let exitCode: Int?
    public let failed: Bool
    public let logPath: String?
    public let tail: String?

    public init(
        id: String,
        description: String,
        command: String? = nil,
        outcome: String,
        duration: String? = nil,
        exitCode: Int? = nil,
        failed: Bool,
        logPath: String? = nil,
        tail: String? = nil
    ) {
        self.id = id
        self.description = description
        self.command = command
        self.outcome = outcome
        self.duration = duration
        self.exitCode = exitCode
        self.failed = failed
        self.logPath = logPath
        self.tail = tail
    }
}

public struct SecretOutcomeDetail: Codable, Sendable, Equatable {
    public let name: String
    public let action: String

    public init(name: String, action: String) {
        self.name = name
        self.action = action
    }
}

public enum InputDetails: Codable, Sendable, Equatable {
    case job(jobs: [JobOutcomeDetail], failed: Bool)
    case prFollow(
        prNumbers: [Int], failedChecks: Int, hasConflict: Bool, commentCount: Int, summaryBody: String)
    case handover(taskId: String?, title: String, project: String?)
    case secretResume(items: [SecretOutcomeDetail])
    case answer(request: String, answers: [AnsweredItem], note: String?)
    case peer(assistantId: String, conversationId: String, name: String)
    case unknown(kind: String)

    /// The outcomes of the background commands it tells of.
    public var jobs: [JobOutcomeDetail] {
        if case .job(let jobs, _) = self { return jobs }
        return []
    }

    private enum CodingKeys: String, CodingKey {
        case kind, jobs, failed, prNumbers, failedChecks, hasConflict, commentCount, summaryBody
        case taskId, title, project, items, request, answers, note, assistantId, conversationId, name
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "job":
            self = .job(
                jobs: try c.decodeIfPresent([JobOutcomeDetail].self, forKey: .jobs) ?? [],
                failed: try c.decodeIfPresent(Bool.self, forKey: .failed) ?? false
            )
        case "pr_follow":
            self = .prFollow(
                prNumbers: try c.decodeIfPresent([Int].self, forKey: .prNumbers) ?? [],
                failedChecks: try c.decodeIfPresent(Int.self, forKey: .failedChecks) ?? 0,
                hasConflict: try c.decodeIfPresent(Bool.self, forKey: .hasConflict) ?? false,
                commentCount: try c.decodeIfPresent(Int.self, forKey: .commentCount) ?? 0,
                summaryBody: try c.decodeIfPresent(String.self, forKey: .summaryBody) ?? ""
            )
        case "handover":
            self = .handover(
                taskId: try c.decodeIfPresent(String.self, forKey: .taskId),
                title: try c.decodeIfPresent(String.self, forKey: .title) ?? "",
                project: try c.decodeIfPresent(String.self, forKey: .project)
            )
        case "secret_resume":
            self = .secretResume(items: try c.decodeIfPresent([SecretOutcomeDetail].self, forKey: .items) ?? [])
        case "answer":
            self = .answer(
                request: try c.decodeIfPresent(String.self, forKey: .request) ?? "",
                answers: try c.decodeIfPresent([AnsweredItem].self, forKey: .answers) ?? [],
                note: try c.decodeIfPresent(String.self, forKey: .note)
            )
        case "peer":
            self = .peer(
                assistantId: try c.decodeIfPresent(String.self, forKey: .assistantId) ?? "",
                conversationId: try c.decodeIfPresent(String.self, forKey: .conversationId) ?? "",
                name: try c.decodeIfPresent(String.self, forKey: .name) ?? ""
            )
        default:
            self = .unknown(kind: kind)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .job(let jobs, let failed):
            try c.encode("job", forKey: .kind)
            try c.encode(jobs, forKey: .jobs)
            try c.encode(failed, forKey: .failed)
        case .prFollow(let prNumbers, let failedChecks, let hasConflict, let commentCount, let summaryBody):
            try c.encode("pr_follow", forKey: .kind)
            try c.encode(prNumbers, forKey: .prNumbers)
            try c.encode(failedChecks, forKey: .failedChecks)
            try c.encode(hasConflict, forKey: .hasConflict)
            try c.encode(commentCount, forKey: .commentCount)
            try c.encode(summaryBody, forKey: .summaryBody)
        case .handover(let taskId, let title, let project):
            try c.encode("handover", forKey: .kind)
            try c.encodeIfPresent(taskId, forKey: .taskId)
            try c.encode(title, forKey: .title)
            try c.encodeIfPresent(project, forKey: .project)
        case .secretResume(let items):
            try c.encode("secret_resume", forKey: .kind)
            try c.encode(items, forKey: .items)
        case .answer(let request, let answers, let note):
            try c.encode("answer", forKey: .kind)
            try c.encode(request, forKey: .request)
            try c.encode(answers, forKey: .answers)
            try c.encodeIfPresent(note, forKey: .note)
        case .peer(let assistantId, let conversationId, let name):
            try c.encode("peer", forKey: .kind)
            try c.encode(assistantId, forKey: .assistantId)
            try c.encode(conversationId, forKey: .conversationId)
            try c.encode(name, forKey: .name)
        case .unknown(let kind):
            try c.encode(kind, forKey: .kind)
        }
    }
}

public enum Command: Sendable, Equatable, Encodable {
    /// `next`: a tapped quick reply names the `Dock.next` call it answers.
    case prompt(
        message: String, fileIds: [FileInputSpec]? = nil, next: String? = nil, quote: MessageQuote? = nil)
    case steer(message: String, fileIds: [FileInputSpec]? = nil, quote: MessageQuote? = nil)
    case followUp(message: String, fileIds: [FileInputSpec]? = nil, quote: MessageQuote? = nil)
    case answer(request: String, answers: [AnsweredItem], note: String? = nil)
    case abort

    private enum CodingKeys: String, CodingKey {
        case type, message, fileIds, request, answers, note, next, quote
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .prompt(let message, let fileIds, let next, let quote):
            try container.encode("prompt", forKey: .type)
            try container.encode(message, forKey: .message)
            try container.encodeIfPresent(fileIds, forKey: .fileIds)
            try container.encodeIfPresent(next, forKey: .next)
            try container.encodeIfPresent(quote, forKey: .quote)
        case .steer(let message, let fileIds, let quote):
            try container.encode("steer", forKey: .type)
            try container.encode(message, forKey: .message)
            try container.encodeIfPresent(fileIds, forKey: .fileIds)
            try container.encodeIfPresent(quote, forKey: .quote)
        case .followUp(let message, let fileIds, let quote):
            try container.encode("follow_up", forKey: .type)
            try container.encode(message, forKey: .message)
            try container.encodeIfPresent(fileIds, forKey: .fileIds)
            try container.encodeIfPresent(quote, forKey: .quote)
        case .answer(let request, let answers, let note):
            try container.encode("answer", forKey: .type)
            try container.encode(request, forKey: .request)
            try container.encode(answers, forKey: .answers)
            try container.encodeIfPresent(note, forKey: .note)
        case .abort:
            try container.encode("abort", forKey: .type)
        }
    }
}

// MARK: - Unified Attention & Dock State (aligned with src/protocol.ts)

public struct PendingUpdateCard: Codable, Sendable, Equatable {
    public let request: String
    public let from: String
    public let to: String
    public let source: String?
    public let behind: Int
    public let subject: String?

    public init(
        request: String,
        from: String,
        to: String,
        source: String? = nil,
        behind: Int,
        subject: String? = nil
    ) {
        self.request = request
        self.from = from
        self.to = to
        self.source = source
        self.behind = behind
        self.subject = subject
    }
}

public struct QuestionAttentionPayload: Codable, Sendable, Equatable {
    public let callId: String
    public let questions: [AskQuestion]
    /// The agent goes on with what does not depend on the answer: nothing waits on the card.
    public let keepsWorking: Bool?

    public init(callId: String, questions: [AskQuestion], keepsWorking: Bool? = nil) {
        self.callId = callId
        self.questions = questions
        self.keepsWorking = keepsWorking
    }
}

public enum AttentionItem: Codable, Sendable, Equatable, Identifiable {
    /// `inTurn`: its running turn waits on it (protocol 14): shown while the turn runs, its answer the call's result.
    /// Also set on a card the turn goes on without (`payload.keepsWorking`), whose answer is a message.
    case question(
        id: String, createdAt: Double, submitting: Bool, inTurn: Bool = false, payload: QuestionAttentionPayload)
    case update(id: String, createdAt: Double, expiresAt: Double?, submitting: Bool, payload: PendingUpdateCard)
    case secret(id: String, createdAt: Double, expiresAt: Double?, payload: PendingSecretRequest)
    case unknown(id: String, kind: String)

    public var id: String {
        switch self {
        case .question(let id, _, _, _, _),
            .update(let id, _, _, _, _),
            .secret(let id, _, _, _),
            .unknown(let id, _):
            return id
        }
    }

    private enum CodingKeys: String, CodingKey {
        case id, kind, createdAt, expiresAt, submitting, inTurn, payload
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let id = try c.decode(String.self, forKey: .id)
        let kind = try c.decode(String.self, forKey: .kind)
        let createdAt = try c.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
        let expiresAt = try c.decodeIfPresent(Double.self, forKey: .expiresAt)
        let submitting = try c.decodeIfPresent(Bool.self, forKey: .submitting) ?? false
        switch kind {
        case "question":
            let payload = try c.decode(QuestionAttentionPayload.self, forKey: .payload)
            let inTurn = try c.decodeIfPresent(Bool.self, forKey: .inTurn) ?? false
            self = .question(id: id, createdAt: createdAt, submitting: submitting, inTurn: inTurn, payload: payload)
        case "update":
            let payload = try c.decode(PendingUpdateCard.self, forKey: .payload)
            self = .update(id: id, createdAt: createdAt, expiresAt: expiresAt, submitting: submitting, payload: payload)
        case "secret":
            let payload = try c.decode(PendingSecretRequest.self, forKey: .payload)
            self = .secret(id: id, createdAt: createdAt, expiresAt: expiresAt, payload: payload)
        default:
            self = .unknown(id: id, kind: kind)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .question(let id, let createdAt, let submitting, let inTurn, let payload):
            try c.encode(id, forKey: .id)
            try c.encode("question", forKey: .kind)
            try c.encode(createdAt, forKey: .createdAt)
            if submitting { try c.encode(true, forKey: .submitting) }
            if inTurn { try c.encode(true, forKey: .inTurn) }
            try c.encode(payload, forKey: .payload)
        case .update(let id, let createdAt, let expiresAt, let submitting, let payload):
            try c.encode(id, forKey: .id)
            try c.encode("update", forKey: .kind)
            try c.encode(createdAt, forKey: .createdAt)
            try c.encodeIfPresent(expiresAt, forKey: .expiresAt)
            if submitting { try c.encode(true, forKey: .submitting) }
            try c.encode(payload, forKey: .payload)
        case .secret(let id, let createdAt, let expiresAt, let payload):
            try c.encode(id, forKey: .id)
            try c.encode("secret", forKey: .kind)
            try c.encode(createdAt, forKey: .createdAt)
            try c.encodeIfPresent(expiresAt, forKey: .expiresAt)
            try c.encode(payload, forKey: .payload)
        case .unknown(let id, let kind):
            try c.encode(id, forKey: .id)
            try c.encode(kind, forKey: .kind)
        }
    }
}

/// An integration (MCP server) a conversation needs a sign-in for; `resumes`: the conversation goes on once it is done.
public struct McpSignInNotice: Sendable, Equatable, Identifiable {
    public var id: String { server }
    public let server: String
    public let resumes: Bool
}

public enum DockNotice: Codable, Sendable, Equatable {
    case routineSecret(RoutineSecretNotice)
    case mcpSignIn(server: String, at: Double, resumes: Bool?)
    case unknown(kind: String)

    private enum CodingKeys: String, CodingKey {
        case kind, routine, name, secrets, server, at, resumes
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "routine_secret":
            let notice = RoutineSecretNotice(
                routine: try c.decode(String.self, forKey: .routine),
                name: try c.decode(String.self, forKey: .name),
                secrets: try c.decodeIfPresent([String].self, forKey: .secrets) ?? []
            )
            self = .routineSecret(notice)
        case "mcp_signin":
            self = .mcpSignIn(
                server: try c.decode(String.self, forKey: .server),
                at: try c.decodeIfPresent(Double.self, forKey: .at) ?? 0,
                resumes: try c.decodeIfPresent(Bool.self, forKey: .resumes)
            )
        default:
            self = .unknown(kind: kind)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .routineSecret(let notice):
            try c.encode("routine_secret", forKey: .kind)
            try c.encode(notice.routine, forKey: .routine)
            try c.encode(notice.name, forKey: .name)
            try c.encode(notice.secrets, forKey: .secrets)
        case .mcpSignIn(let server, let at, let resumes):
            try c.encode("mcp_signin", forKey: .kind)
            try c.encode(server, forKey: .server)
            try c.encode(at, forKey: .at)
            try c.encodeIfPresent(resumes, forKey: .resumes)
        case .unknown(let kind):
            try c.encode(kind, forKey: .kind)
        }
    }
}

/// `Dock.next`: tapping a reply sends its text as a prompt naming `callId`.
public struct DockNext: Codable, Sendable, Equatable {
    public let callId: String
    public let replies: [String]

    public init(callId: String, replies: [String]) {
        self.callId = callId
        self.replies = replies
    }
}

public struct Dock: Codable, Sendable, Equatable {
    public var queue: [QueuedMessage]
    public var handoff: [HandoffMessage]
    public var notes: [PendingNoteSummary]
    public var attention: [AttentionItem]
    public var notices: [DockNotice]
    /// The quick replies the latest turn offers while a tap still answers it (nil: none are offered).
    public var next: DockNext?

    public init(
        queue: [QueuedMessage] = [],
        handoff: [HandoffMessage] = [],
        notes: [PendingNoteSummary] = [],
        attention: [AttentionItem] = [],
        notices: [DockNotice] = [],
        next: DockNext? = nil
    ) {
        self.queue = queue
        self.handoff = handoff
        self.notes = notes
        self.attention = attention
        self.notices = notices
        self.next = next
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        queue = try c.decodeIfPresent([QueuedMessage].self, forKey: .queue) ?? []
        handoff = try c.decodeIfPresent([HandoffMessage].self, forKey: .handoff) ?? []
        notes = try c.decodeIfPresent([PendingNoteSummary].self, forKey: .notes) ?? []
        attention = try c.decodeIfPresent([AttentionItem].self, forKey: .attention) ?? []
        notices = try c.decodeIfPresent([DockNotice].self, forKey: .notices) ?? []
        next = try c.decodeIfPresent(DockNext.self, forKey: .next)
    }

    public static let empty = Dock()

    /// The first `ask_user` question batch or `request_update` card in `attention`, as the desktop app picks it
    /// (`dockDecisionOf`).
    public var pendingDecision: PendingDecisionBatch? {
        for item in attention {
            switch item {
            case .question(_, _, let submitting, let inTurn, let payload) where !payload.questions.isEmpty:
                return PendingDecisionBatch(
                    callId: payload.callId, questions: payload.questions, submitting: submitting, inTurn: inTurn,
                    keepsWorking: payload.keepsWorking == true)
            case .update(let id, _, _, let submitting, let payload):
                return PendingDecisionBatch.update(callId: id, card: payload, submitting: submitting)
            default:
                continue
            }
        }
        return nil
    }

    /// First active secret request card in `attention`, if any.
    public var pendingSecretRequest: PendingSecretRequest? {
        for item in attention {
            if case .secret(_, _, _, let payload) = item { return payload }
        }
        return nil
    }

    /// Integrations this conversation needs a sign-in for, from `notices`.
    public var mcpSignInNotices: [McpSignInNotice] {
        notices.compactMap { notice in
            if case .mcpSignIn(let server, _, let resumes) = notice {
                return McpSignInNotice(server: server, resumes: resumes == true)
            }
            return nil
        }
    }

    /// Non-blocking routine missing-secret notices from `notices`.
    public var routineSecretNotices: [RoutineSecretNotice] {
        notices.compactMap { notice in
            if case .routineSecret(let value) = notice { return value }
            return nil
        }
    }
}
