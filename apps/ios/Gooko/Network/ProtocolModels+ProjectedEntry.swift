import Foundation

// MARK: - Protocol v12 Typed ProjectedEntry Union (aligned with src/protocol.ts)

public enum ModelErrorKind: String, Codable, Sendable, Equatable {
    case quota
    case contextLength = "context_length"
    case rateLimit = "rate_limit"
    case overloaded
    case auth
    case timeout
    case network
    case server
    case rejected
}

public enum EntryStop: Codable, Sendable, Equatable {
    /// `brokenOff`: the turn's calls whose failed result is the stop's doing, by call id (protocol 17).
    case aborted(leakedToolCall: String? = nil, brokenOff: [String]? = nil)
    case length
    case error(errorKind: ModelErrorKind? = nil, message: String, raw: String)

    private enum CodingKeys: String, CodingKey {
        case kind, leakedToolCall, brokenOff, errorKind, message, raw
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "aborted":
            self = .aborted(
                leakedToolCall: try c.decodeIfPresent(String.self, forKey: .leakedToolCall),
                brokenOff: try c.decodeIfPresent([String].self, forKey: .brokenOff)
            )
        case "length":
            self = .length
        case "error":
            self = .error(
                errorKind: try c.decodeIfPresent(ModelErrorKind.self, forKey: .errorKind),
                message: try c.decodeIfPresent(String.self, forKey: .message) ?? "",
                raw: try c.decodeIfPresent(String.self, forKey: .raw) ?? ""
            )
        default:
            self = .aborted()
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .aborted(let leakedToolCall, let brokenOff):
            try c.encode("aborted", forKey: .kind)
            try c.encodeIfPresent(leakedToolCall, forKey: .leakedToolCall)
            try c.encodeIfPresent(brokenOff, forKey: .brokenOff)
        case .length:
            try c.encode("length", forKey: .kind)
        case .error(let errorKind, let message, let raw):
            try c.encode("error", forKey: .kind)
            try c.encodeIfPresent(errorKind, forKey: .errorKind)
            try c.encode(message, forKey: .message)
            try c.encode(raw, forKey: .raw)
        }
    }
}

public struct ProjectedNestedCall: Codable, Sendable, Equatable {
    public let id: String
    public let name: String
    public let summary: String?
    public let argumentsBytes: Int?
    public let status: String
    public let durationMs: Int?
    public let error: String?

    public init(
        id: String,
        name: String,
        summary: String? = nil,
        argumentsBytes: Int? = nil,
        status: String = "ok",
        durationMs: Int? = nil,
        error: String? = nil
    ) {
        self.id = id
        self.name = name
        self.summary = summary
        self.argumentsBytes = argumentsBytes
        self.status = status
        self.durationMs = durationMs
        self.error = error
    }
}

public struct ProjectedNestedCalls: Codable, Sendable, Equatable {
    public let calls: [ProjectedNestedCall]
    public let complete: Bool

    public init(calls: [ProjectedNestedCall], complete: Bool = true) {
        self.calls = calls
        self.complete = complete
    }
}

public enum AssistantPart: Codable, Sendable, Equatable {
    case thinking(text: String)
    case text(text: String)
    /// `step` is how the server words the call: the row's verb, what it acted on, what it risks.
    case toolCall(callId: String, name: String, args: JSONValue, step: ToolStepLabel, questions: [AskQuestion]? = nil)

    private enum CodingKeys: String, CodingKey {
        case type, text, callId, name, args, step, questions
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = try c.decode(String.self, forKey: .type)
        switch type {
        case "thinking":
            self = .thinking(text: try c.decodeIfPresent(String.self, forKey: .text) ?? "")
        case "text":
            self = .text(text: try c.decodeIfPresent(String.self, forKey: .text) ?? "")
        case "tool_call":
            let name = try c.decode(String.self, forKey: .name)
            self = .toolCall(
                callId: try c.decode(String.self, forKey: .callId),
                name: name,
                args: try c.decodeIfPresent(JSONValue.self, forKey: .args) ?? .null,
                // A call without a readable label is still a row, said by its name.
                step: ToolStepLabel(wire: try c.decodeIfPresent(JSONValue.self, forKey: .step)) ?? .unlabeled(name),
                questions: try c.decodeIfPresent([AskQuestion].self, forKey: .questions)
            )
        default:
            self = .text(text: "")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .thinking(let text):
            try c.encode("thinking", forKey: .type)
            try c.encode(text, forKey: .text)
        case .text(let text):
            try c.encode("text", forKey: .type)
            try c.encode(text, forKey: .text)
        case .toolCall(let callId, let name, let args, let step, let questions):
            try c.encode("tool_call", forKey: .type)
            try c.encode(callId, forKey: .callId)
            try c.encode(name, forKey: .name)
            try c.encode(args, forKey: .args)
            try c.encode(step, forKey: .step)
            try c.encodeIfPresent(questions, forKey: .questions)
        }
    }
}

public struct ProjectedPeer: Codable, Sendable, Equatable {
    public let id: String
    public let conversationId: String
    public let name: String

    public init(id: String, conversationId: String, name: String) {
        self.id = id
        self.conversationId = conversationId
        self.name = name
    }
}

public struct ProjectedNotesFinding: Codable, Sendable, Equatable {
    public let title: String
    public let text: String

    public init(title: String, text: String) {
        self.title = title
        self.text = text
    }
}

public struct ProjectedNotesMember: Codable, Sendable, Equatable {
    public let person: String
    public let assistant: String

    public init(person: String, assistant: String) {
        self.person = person
        self.assistant = assistant
    }
}

public struct ProjectedNotesRest: Codable, Sendable, Equatable {
    public let finding: ProjectedNotesFinding?
    public let member: ProjectedNotesMember?
    public let body: String
    public let preview: String
    public let count: Int
    public let time: String?

    public init(
        finding: ProjectedNotesFinding? = nil,
        member: ProjectedNotesMember? = nil,
        body: String,
        preview: String,
        count: Int,
        time: String? = nil
    ) {
        self.finding = finding
        self.member = member
        self.body = body
        self.preview = preview
        self.count = count
        self.time = time
    }
}

public struct RunResultCard: Codable, Sendable, Equatable {
    public let kind: String
    public let conversationId: String
    public let title: String
    public let state: String
    public let at: Double
    public let reply: String
    public let cut: Bool?
    public let files: [String: FileObject]?
    public let embeddedFileIds: [String]?
    public let galleryIds: [String]?
    public let questions: [String]?
    /// How it is shown, worked out by the server (protocol 17, src/run-card-view.ts).
    public let expanded: Bool?
    public let preview: String?

    public init(
        kind: String = "session",
        conversationId: String,
        title: String,
        state: String,
        at: Double,
        reply: String,
        cut: Bool? = nil,
        files: [String: FileObject]? = nil,
        embeddedFileIds: [String]? = nil,
        galleryIds: [String]? = nil,
        questions: [String]? = nil,
        expanded: Bool? = nil,
        preview: String? = nil
    ) {
        self.kind = kind
        self.conversationId = conversationId
        self.title = title
        self.state = state
        self.at = at
        self.reply = reply
        self.cut = cut
        self.files = files
        self.embeddedFileIds = embeddedFileIds
        self.galleryIds = galleryIds
        self.questions = questions
        self.expanded = expanded
        self.preview = preview
    }
}

public struct ProjectedNotesNotice: Codable, Sendable, Equatable {
    public let count: Int
    public let time: String?
    public let preview: String
    public let body: String
    public let finding: ProjectedNotesFinding?
    public let member: ProjectedNotesMember?
    public let suggestionIds: [String]?
    public let cards: [RunResultCard]?
    public let rest: ProjectedNotesRest?

    public init(
        count: Int,
        time: String? = nil,
        preview: String,
        body: String,
        finding: ProjectedNotesFinding? = nil,
        member: ProjectedNotesMember? = nil,
        suggestionIds: [String]? = nil,
        cards: [RunResultCard]? = nil,
        rest: ProjectedNotesRest? = nil
    ) {
        self.count = count
        self.time = time
        self.preview = preview
        self.body = body
        self.finding = finding
        self.member = member
        self.suggestionIds = suggestionIds
        self.cards = cards
        self.rest = rest
    }
}

public enum ProjectedNotice: Codable, Sendable, Equatable {
    case routineResult(name: String?, conversationId: String?, body: String)
    case extensionError(extensionPath: String?, event: String?, body: String)
    /// `preview`: the body on one line (protocol 17); the same as `body` when there is nothing more to open.
    case dream(body: String, preview: String? = nil)
    case notes(ProjectedNotesNotice)

    private enum CodingKeys: String, CodingKey {
        case kind, name, conversationId, extensionPath, event, body
        case count, time, preview, finding, member, suggestionIds, cards, rest
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "routine_result":
            self = .routineResult(
                name: try c.decodeIfPresent(String.self, forKey: .name),
                conversationId: try c.decodeIfPresent(String.self, forKey: .conversationId),
                body: try c.decodeIfPresent(String.self, forKey: .body) ?? ""
            )
        case "extension_error":
            self = .extensionError(
                extensionPath: try c.decodeIfPresent(String.self, forKey: .extensionPath),
                event: try c.decodeIfPresent(String.self, forKey: .event),
                body: try c.decodeIfPresent(String.self, forKey: .body) ?? ""
            )
        case "dream":
            self = .dream(
                body: try c.decodeIfPresent(String.self, forKey: .body) ?? "",
                preview: try c.decodeIfPresent(String.self, forKey: .preview)
            )
        default:
            self = .notes(
                ProjectedNotesNotice(
                    count: try c.decodeIfPresent(Int.self, forKey: .count) ?? 1,
                    time: try c.decodeIfPresent(String.self, forKey: .time),
                    preview: try c.decodeIfPresent(String.self, forKey: .preview) ?? "",
                    body: try c.decodeIfPresent(String.self, forKey: .body) ?? "",
                    finding: try c.decodeIfPresent(ProjectedNotesFinding.self, forKey: .finding),
                    member: try c.decodeIfPresent(ProjectedNotesMember.self, forKey: .member),
                    suggestionIds: try c.decodeIfPresent([String].self, forKey: .suggestionIds),
                    cards: try c.decodeIfPresent([RunResultCard].self, forKey: .cards),
                    rest: try c.decodeIfPresent(ProjectedNotesRest.self, forKey: .rest)
                ))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .routineResult(let name, let conversationId, let body):
            try c.encode("routine_result", forKey: .kind)
            try c.encodeIfPresent(name, forKey: .name)
            try c.encodeIfPresent(conversationId, forKey: .conversationId)
            try c.encode(body, forKey: .body)
        case .extensionError(let extensionPath, let event, let body):
            try c.encode("extension_error", forKey: .kind)
            try c.encodeIfPresent(extensionPath, forKey: .extensionPath)
            try c.encodeIfPresent(event, forKey: .event)
            try c.encode(body, forKey: .body)
        case .dream(let body, let preview):
            try c.encode("dream", forKey: .kind)
            try c.encode(body, forKey: .body)
            try c.encodeIfPresent(preview, forKey: .preview)
        case .notes(let n):
            try c.encode("notes", forKey: .kind)
            try c.encode(n.count, forKey: .count)
            try c.encodeIfPresent(n.time, forKey: .time)
            try c.encode(n.preview, forKey: .preview)
            try c.encode(n.body, forKey: .body)
            try c.encodeIfPresent(n.finding, forKey: .finding)
            try c.encodeIfPresent(n.member, forKey: .member)
            try c.encodeIfPresent(n.suggestionIds, forKey: .suggestionIds)
            try c.encodeIfPresent(n.cards, forKey: .cards)
            try c.encodeIfPresent(n.rest, forKey: .rest)
        }
    }
}

public struct ProjectedUserEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    /// The key of the command that sent it.
    public let key: String?
    public let timestamp: Double?
    public let text: String
    public let files: [FileObject]?
    public let peer: ProjectedPeer?
    public let answers: [AnsweredItem]?
    /// The passage it replies to.
    public let quote: MessageQuote?

    public init(
        seq: Int,
        id: String,
        key: String? = nil,
        timestamp: Double? = nil,
        text: String,
        files: [FileObject]? = nil,
        peer: ProjectedPeer? = nil,
        answers: [AnsweredItem]? = nil,
        quote: MessageQuote? = nil
    ) {
        self.seq = seq
        self.id = id
        self.key = key
        self.timestamp = timestamp
        self.text = text
        self.files = files
        self.peer = peer
        self.answers = answers
        self.quote = quote
    }
}

public struct ProjectedAssistantEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    public let timestamp: Double?
    public let parts: [AssistantPart]
    public let files: [String: FileObject]?
    public let embeddedFileIds: [String]?
    public let todo: String?
    /// How long this message's thinking took, for its first thought, as the server worked it out.
    public let thinkingMs: Int?
    /// How long the turn had taken when this was stored (protocol 17), as the server counts it: a settled turn took what
    /// its last message or result says.
    public let turnMs: Int?
    public let stop: EntryStop?
    public let expectingTools: Bool?
    public let tooLarge: Bool?

    public init(
        seq: Int,
        id: String,
        timestamp: Double? = nil,
        parts: [AssistantPart],
        files: [String: FileObject]? = nil,
        embeddedFileIds: [String]? = nil,
        todo: String? = nil,
        thinkingMs: Int? = nil,
        turnMs: Int? = nil,
        stop: EntryStop? = nil,
        expectingTools: Bool? = nil,
        tooLarge: Bool? = nil
    ) {
        self.seq = seq
        self.id = id
        self.timestamp = timestamp
        self.parts = parts
        self.files = files
        self.embeddedFileIds = embeddedFileIds
        self.todo = todo
        self.thinkingMs = thinkingMs
        self.turnMs = turnMs
        self.stop = stop
        self.expectingTools = expectingTools
        self.tooLarge = tooLarge
    }
}

public struct ProjectedToolResultEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    public let timestamp: Double?
    public let callId: String
    public let toolName: String?
    public let isError: Bool
    public let aborted: Bool?
    /// How long the call took, as the server worked it out (measured, else from its two stored times): shown as given.
    public let durationMs: Int?
    /// The turn's time so far, as on a message.
    public let turnMs: Int?
    /// What the call changed for good, in a person's own Gooko, joined with what its turn changed of the same thing before.
    public let receipt: ToolReceipt?
    /// An `ask_user` card answered while its turn waited (protocol 14): what was chosen.
    public let answers: [AnsweredItem]?
    public let output: String?
    public let nestedCalls: ProjectedNestedCalls?
    public let files: [ToolFileItem]?
    public let tooLarge: Bool?

    public init(
        seq: Int,
        id: String,
        timestamp: Double? = nil,
        callId: String,
        toolName: String? = nil,
        isError: Bool = false,
        aborted: Bool? = nil,
        durationMs: Int? = nil,
        turnMs: Int? = nil,
        receipt: ToolReceipt? = nil,
        answers: [AnsweredItem]? = nil,
        output: String? = nil,
        nestedCalls: ProjectedNestedCalls? = nil,
        files: [ToolFileItem]? = nil,
        tooLarge: Bool? = nil
    ) {
        self.seq = seq
        self.id = id
        self.timestamp = timestamp
        self.callId = callId
        self.toolName = toolName
        self.isError = isError
        self.aborted = aborted
        self.durationMs = durationMs
        self.turnMs = turnMs
        self.receipt = receipt
        self.answers = answers
        self.output = output
        self.nestedCalls = nestedCalls
        self.files = files
        self.tooLarge = tooLarge
    }
}

public struct ProjectedTriggerEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    /// The key of the command that sent it.
    public let key: String?
    public let timestamp: Double?
    public let intent: String
    public let name: String
    public let absorb: Bool
    /// What it says as one line; by its name from a server before protocol 17.
    public let line: TriggerLine
    /// What the turn's wake-ups up to this one say together, when it is not the turn's first.
    public let lines: [TriggerLine]?
    /// A job's outcomes are drawn from it, in place of a body.
    public let details: InputDetails?
    public let body: String

    public init(
        seq: Int,
        id: String,
        key: String? = nil,
        timestamp: Double? = nil,
        intent: String,
        name: String,
        absorb: Bool,
        line: TriggerLine? = nil,
        lines: [TriggerLine]? = nil,
        details: InputDetails? = nil,
        body: String
    ) {
        self.seq = seq
        self.id = id
        self.key = key
        self.timestamp = timestamp
        self.intent = intent
        self.name = name
        self.absorb = absorb
        self.line = line ?? .named(name)
        self.lines = lines
        self.details = details
        self.body = body
    }
}

public struct ProjectedNoticeEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    public let timestamp: Double?
    public let notice: ProjectedNotice

    public init(seq: Int, id: String, timestamp: Double? = nil, notice: ProjectedNotice) {
        self.seq = seq
        self.id = id
        self.timestamp = timestamp
        self.notice = notice
    }
}

public struct ProjectedCompactionEntry: Sendable, Equatable {
    public let seq: Int
    public let id: String
    public let timestamp: Double?
    public let summary: String

    public init(seq: Int, id: String, timestamp: Double? = nil, summary: String) {
        self.seq = seq
        self.id = id
        self.timestamp = timestamp
        self.summary = summary
    }
}

public enum ProjectedEntry: Codable, Sendable, Equatable, Identifiable {
    case hidden(seq: Int, id: String, timestamp: Double? = nil)
    case user(ProjectedUserEntry)
    case assistant(ProjectedAssistantEntry)
    case toolResult(ProjectedToolResultEntry)
    case trigger(ProjectedTriggerEntry)
    case notice(ProjectedNoticeEntry)
    case compaction(ProjectedCompactionEntry)

    public var id: Int { seq }

    public var seq: Int {
        switch self {
        case .hidden(let seq, _, _): seq
        case .user(let e): e.seq
        case .assistant(let e): e.seq
        case .toolResult(let e): e.seq
        case .trigger(let e): e.seq
        case .notice(let e): e.seq
        case .compaction(let e): e.seq
        }
    }

    public var entryId: String {
        switch self {
        case .hidden(_, let id, _): id
        case .user(let e): e.id
        case .assistant(let e): e.id
        case .toolResult(let e): e.id
        case .trigger(let e): e.id
        case .notice(let e): e.id
        case .compaction(let e): e.id
        }
    }

    public var timestamp: Double? {
        switch self {
        case .hidden(_, _, let ts): ts
        case .user(let e): e.timestamp
        case .assistant(let e): e.timestamp
        case .toolResult(let e): e.timestamp
        case .trigger(let e): e.timestamp
        case .notice(let e): e.timestamp
        case .compaction(let e): e.timestamp
        }
    }

    public var isAssistant: Bool {
        if case .assistant = self { return true }
        return false
    }

    private enum CodingKeys: String, CodingKey {
        case seq, id, key, timestamp, kind
        case text, files, peer, answers, quote
        case parts, embeddedFileIds, todo, thinkingMs, turnMs, stop, expectingTools, tooLarge
        case callId, toolName, isError, aborted, durationMs, receipt, output, nestedCalls
        case intent, name, absorb, line, lines, details, body
        case notice, summary
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let seq = try c.decode(Int.self, forKey: .seq)
        let id = try c.decode(String.self, forKey: .id)
        let timestamp = try c.decodeIfPresent(Double.self, forKey: .timestamp)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "user":
            self = .user(
                ProjectedUserEntry(
                    seq: seq,
                    id: id,
                    key: try c.decodeIfPresent(String.self, forKey: .key),
                    timestamp: timestamp,
                    text: try c.decodeIfPresent(String.self, forKey: .text) ?? "",
                    files: try c.decodeIfPresent([FileObject].self, forKey: .files),
                    peer: try c.decodeIfPresent(ProjectedPeer.self, forKey: .peer),
                    answers: try c.decodeIfPresent([AnsweredItem].self, forKey: .answers),
                    quote: try c.decodeIfPresent(MessageQuote.self, forKey: .quote)
                ))
        case "assistant":
            self = .assistant(
                ProjectedAssistantEntry(
                    seq: seq,
                    id: id,
                    timestamp: timestamp,
                    parts: try c.decodeIfPresent([AssistantPart].self, forKey: .parts) ?? [],
                    files: try c.decodeIfPresent([String: FileObject].self, forKey: .files),
                    embeddedFileIds: try c.decodeIfPresent([String].self, forKey: .embeddedFileIds),
                    todo: try c.decodeIfPresent(String.self, forKey: .todo),
                    thinkingMs: try c.decodeIfPresent(Int.self, forKey: .thinkingMs),
                    turnMs: try c.decodeIfPresent(Int.self, forKey: .turnMs),
                    stop: try c.decodeIfPresent(EntryStop.self, forKey: .stop),
                    expectingTools: try c.decodeIfPresent(Bool.self, forKey: .expectingTools),
                    tooLarge: try c.decodeIfPresent(Bool.self, forKey: .tooLarge)
                ))
        case "tool_result":
            self = .toolResult(
                ProjectedToolResultEntry(
                    seq: seq,
                    id: id,
                    timestamp: timestamp,
                    callId: try c.decode(String.self, forKey: .callId),
                    toolName: try c.decodeIfPresent(String.self, forKey: .toolName),
                    isError: try c.decodeIfPresent(Bool.self, forKey: .isError) ?? false,
                    aborted: try c.decodeIfPresent(Bool.self, forKey: .aborted),
                    durationMs: try c.decodeIfPresent(Int.self, forKey: .durationMs),
                    turnMs: try c.decodeIfPresent(Int.self, forKey: .turnMs),
                    // A kind of receipt this build does not know is no reason to lose the result.
                    receipt: try? c.decodeIfPresent(ToolReceipt.self, forKey: .receipt),
                    answers: try c.decodeIfPresent([AnsweredItem].self, forKey: .answers),
                    output: try c.decodeIfPresent(String.self, forKey: .output),
                    nestedCalls: try c.decodeIfPresent(ProjectedNestedCalls.self, forKey: .nestedCalls),
                    files: try c.decodeIfPresent([ToolFileItem].self, forKey: .files),
                    tooLarge: try c.decodeIfPresent(Bool.self, forKey: .tooLarge)
                ))
        case "trigger":
            self = .trigger(
                ProjectedTriggerEntry(
                    seq: seq,
                    id: id,
                    key: try c.decodeIfPresent(String.self, forKey: .key),
                    timestamp: timestamp,
                    intent: try c.decode(String.self, forKey: .intent),
                    name: try c.decodeIfPresent(String.self, forKey: .name) ?? "",
                    absorb: try c.decodeIfPresent(Bool.self, forKey: .absorb) ?? true,
                    line: try c.decodeIfPresent(TriggerLine.self, forKey: .line),
                    lines: try c.decodeIfPresent([TriggerLine].self, forKey: .lines),
                    details: try c.decodeIfPresent(InputDetails.self, forKey: .details),
                    body: try c.decodeIfPresent(String.self, forKey: .body) ?? ""
                ))
        case "notice":
            self = .notice(
                ProjectedNoticeEntry(
                    seq: seq,
                    id: id,
                    timestamp: timestamp,
                    notice: try c.decode(ProjectedNotice.self, forKey: .notice)
                ))
        case "compaction":
            self = .compaction(
                ProjectedCompactionEntry(
                    seq: seq,
                    id: id,
                    timestamp: timestamp,
                    summary: try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
                ))
        default:
            self = .hidden(seq: seq, id: id, timestamp: timestamp)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(seq, forKey: .seq)
        try c.encode(entryId, forKey: .id)
        try c.encodeIfPresent(timestamp, forKey: .timestamp)
        switch self {
        case .hidden:
            try c.encode("hidden", forKey: .kind)
        case .user(let e):
            try c.encode("user", forKey: .kind)
            try c.encodeIfPresent(e.key, forKey: .key)
            try c.encode(e.text, forKey: .text)
            try c.encodeIfPresent(e.files, forKey: .files)
            try c.encodeIfPresent(e.peer, forKey: .peer)
            try c.encodeIfPresent(e.answers, forKey: .answers)
            try c.encodeIfPresent(e.quote, forKey: .quote)
        case .assistant(let e):
            try c.encode("assistant", forKey: .kind)
            try c.encode(e.parts, forKey: .parts)
            try c.encodeIfPresent(e.files, forKey: .files)
            try c.encodeIfPresent(e.embeddedFileIds, forKey: .embeddedFileIds)
            try c.encodeIfPresent(e.todo, forKey: .todo)
            try c.encodeIfPresent(e.thinkingMs, forKey: .thinkingMs)
            try c.encodeIfPresent(e.turnMs, forKey: .turnMs)
            try c.encodeIfPresent(e.stop, forKey: .stop)
            try c.encodeIfPresent(e.expectingTools, forKey: .expectingTools)
            try c.encodeIfPresent(e.tooLarge, forKey: .tooLarge)
        case .toolResult(let e):
            try c.encode("tool_result", forKey: .kind)
            try c.encode(e.callId, forKey: .callId)
            try c.encodeIfPresent(e.toolName, forKey: .toolName)
            try c.encode(e.isError, forKey: .isError)
            try c.encodeIfPresent(e.aborted, forKey: .aborted)
            try c.encodeIfPresent(e.durationMs, forKey: .durationMs)
            try c.encodeIfPresent(e.turnMs, forKey: .turnMs)
            try c.encodeIfPresent(e.receipt, forKey: .receipt)
            try c.encodeIfPresent(e.answers, forKey: .answers)
            try c.encodeIfPresent(e.output, forKey: .output)
            try c.encodeIfPresent(e.nestedCalls, forKey: .nestedCalls)
            try c.encodeIfPresent(e.files, forKey: .files)
            try c.encodeIfPresent(e.tooLarge, forKey: .tooLarge)
        case .trigger(let e):
            try c.encode("trigger", forKey: .kind)
            try c.encodeIfPresent(e.key, forKey: .key)
            try c.encode(e.intent, forKey: .intent)
            try c.encode(e.name, forKey: .name)
            try c.encode(e.absorb, forKey: .absorb)
            try c.encode(e.line, forKey: .line)
            try c.encodeIfPresent(e.lines, forKey: .lines)
            try c.encodeIfPresent(e.details, forKey: .details)
            try c.encode(e.body, forKey: .body)
        case .notice(let e):
            try c.encode("notice", forKey: .kind)
            try c.encode(e.notice, forKey: .notice)
        case .compaction(let e):
            try c.encode("compaction", forKey: .kind)
            try c.encode(e.summary, forKey: .summary)
        }
    }
}
