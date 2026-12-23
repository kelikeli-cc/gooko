import CoreGraphics
import Foundation

// MARK: - Dynamic JSON Value (Low-Overhead Decode)

private struct AnyCodingKey: CodingKey {
    let stringValue: String
    let intValue: Int?

    init?(stringValue: String) {
        self.stringValue = stringValue
        self.intValue = nil
    }

    init?(intValue: Int) {
        self.stringValue = String(intValue)
        self.intValue = intValue
    }
}

public enum JSONValue: Sendable, Equatable, Codable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        // Check containers before single-value primitives to avoid repeated DecodingError throws on objects/arrays.
        if let keyed = try? decoder.container(keyedBy: AnyCodingKey.self) {
            var dict: [String: JSONValue] = [:]
            dict.reserveCapacity(keyed.allKeys.count)
            for key in keyed.allKeys {
                dict[key.stringValue] = try keyed.decode(JSONValue.self, forKey: key)
            }
            self = .object(dict)
            return
        }
        if var unkeyed = try? decoder.unkeyedContainer() {
            var arr: [JSONValue] = []
            if let count = unkeyed.count {
                arr.reserveCapacity(count)
            }
            while !unkeyed.isAtEnd {
                arr.append(try unkeyed.decode(JSONValue.self))
            }
            self = .array(arr)
            return
        }
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let b): try container.encode(b)
        case .number(let n): try container.encode(n)
        case .string(let s): try container.encode(s)
        case .array(let arr): try container.encode(arr)
        case .object(let obj): try container.encode(obj)
        }
    }

    public var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    public var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }

    public var intValue: Int? {
        if case .number(let n) = self { return Int(n) }
        return nil
    }

    public var arrayValue: [JSONValue]? {
        if case .array(let a) = self { return a }
        return nil
    }

    public var objectValue: [String: JSONValue]? {
        if case .object(let o) = self { return o }
        return nil
    }

    public subscript(key: String) -> JSONValue? {
        objectValue?[key]
    }
}

// MARK: - Core Protocol Models (Aligned with src/protocol.ts)

public enum ConnectionStatus: String, Sendable, Equatable {
    case unpaired
    case connecting
    case connected
    case offline
    case revoked
    case unauthorized
    case fingerprintMismatch

    public var isTerminalError: Bool {
        switch self {
        case .revoked, .unauthorized, .fingerprintMismatch: true
        default: false
        }
    }

    public var displayLabel: String {
        switch self {
        case .unpaired: L10n.t("status.unpaired")
        case .connecting: L10n.t("status.connecting")
        case .connected: L10n.t("status.connected")
        case .offline: L10n.t("status.offline")
        case .revoked: L10n.t("status.revoked")
        case .unauthorized: L10n.t("status.unauthorized")
        case .fingerprintMismatch: L10n.t("status.fingerprintMismatch")
        }
    }
}

public enum DevicePlatform: String, Codable, Sendable, Equatable {
    case macos
    case ios
    case android
    case windows
    case linux
    case web
    case unknown
}

public struct ConversationPrSummary: Codable, Sendable, Equatable {
    public let number: Int
    public let url: String
    /// The one state it shows, worked out by the server (src/shared/pr-tone.ts).
    public var tone: PrTone? = nil
}

/// What a pull request shows (src/protocol.ts `PrTone`): one color and one word wherever it does. One from a newer server
/// reads as `open`.
public enum PrTone: String, Codable, Sendable, CaseIterable {
    case open, draft, closed, merged, failed, pending

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PrTone(rawValue: raw) ?? .open
    }
}

public struct SessionWorkspace: Codable, Sendable, Equatable, Identifiable {
    public var id: String { path }
    public let repo: String
    public let name: String
    public let path: String
    public let git: Bool
    public let worktree: Bool
    public let branch: String?
    public let base: String?
    public let primary: Bool?
}

public struct ConversationInfo: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let kind: String
    public var title: String
    public let cwd: String
    public let project: String?
    public let branch: String?
    public let origin: String
    /// `preparing`, `ready`, `failed`, or `archived`: not in the list (a finished task whose folder was put away, a
    /// removed assistant).
    public var setup: String
    public let setupStage: String?
    public let error: String?
    public var running: Bool
    /// When the active run opened (ms, the server's clock): the live turn counts from it (`LiveTurnStart`).
    public var runStartedAt: Double? = nil
    public let createdAt: Double
    public let extraDirs: [String]
    public let workspaces: [SessionWorkspace]?
    public let model: String?
    public var unread: Bool
    public let unsentMessage: String?
    public var unsentFiles: [FileObject]? = nil
    public let updatedAt: Double
    public let preview: String?
    public let lastClientDeviceId: String?
    public let pr: ConversationPrSummary?
    public var avatar: AvatarSpec? = nil  // a person's own Gooko with an avatar of its own
    public var runningJobs: Int? = nil
    public var pendingJobs: Int? = nil
    /// A session is a task: when it was finished (ms).
    public var doneAt: Double? = nil

    /// Whether the session is mid-turn or preparing its workspace (its task cannot be finished until stopped).
    public var isBusy: Bool { running || setup == "preparing" }

    /// Only looked at: what is left of a removed assistant. A finished task is not: writing in it goes on with it.
    public var isReadOnly: Bool { kind == "assistant" && setup == "archived" }
}

public struct ProjectFolderInfo: Codable, Sendable, Equatable, Identifiable {
    public var id: String { path }
    public let path: String
    public let name: String
    public let git: Bool
    public let primary: Bool
    public let base: String?
    public let defaultWorktree: Bool
}

public struct ProjectInfo: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let title: String
    public let path: String
    public let folders: [ProjectFolderInfo]
    public let git: Bool
    public let hasGit: Bool
    public let worktree: Bool
    public let base: String?
    public let branchPrefix: String
}

/// An assistant's chat colors in one theme, as `#rrggbb`.
public struct AssistantShades: Codable, Sendable, Equatable {
    public let bubble: String
    public let send: String
    public let onSend: String
}

/// The colors of an assistant's chat, worked out by the server so every app shows the same.
public struct AssistantTint: Codable, Sendable, Equatable {
    public let light: AssistantShades
    public let dark: AssistantShades
}

public struct AssistantInfo: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let conversationId: String
    public let name: String
    public let description: String
    public let soul: String
    public let avatar: AvatarSpec?
    public let tint: AssistantTint?
    public let model: String?
    public let thinking: String?
    public let createdAt: Double
    public let updatedAt: Double
}

public struct HostInfo: Codable, Sendable, Equatable {
    public let name: String
    public let platform: String
    public let lanAddresses: [String]
    public let publicUrls: [String]
    /// The port the server listens on, which `lanAddresses` are reached at.
    public var port: Int? = nil
    /// Changes when the server rewrote stored history; a cache made under another value is dropped.
    public var historyGeneration: String? = nil
    public var push: HostPushInfo? = nil
    /// The server's PROTOCOL_VERSION (src/protocol.ts), compared with `AppIdentity.protocolVersion`.
    public var `protocol`: Int? = nil
    /// What the server takes as attachments (nil: a server from before the field). Read it through
    /// `AppState.uploadLimits`.
    public var uploads: UploadLimits? = nil
}

/// The size of one attachment and how many go with a message, as the server says (`src/protocol.ts`). The app has no
/// numbers of its own.
public struct UploadLimits: Codable, Sendable, Equatable {
    public let maxFileBytes: Int
    public let maxFiles: Int

    /// Before the server has said (or an older one, which never does), nothing is refused here: the server refuses.
    static let unlimited = UploadLimits(maxFileBytes: .max, maxFiles: .max)
}

public struct OnlineDeviceInfo: Codable, Sendable, Equatable, Identifiable {
    public var id: String { deviceId }
    public let deviceId: String
    public let deviceName: String
    public let isLocal: Bool
    public let platform: DevicePlatform
    public let connectedAt: Double
    public let lastActiveAt: Double
}

public struct ConversationState: Codable, Sendable, Equatable {
    public let running: Bool
    public let streaming: Bool
    public let compacting: Bool?
    public let compactionReason: String?
    public let retry: RetryStatus?
    public let model: String?
    public let thinkingLevel: String?

    public var isCompacting: Bool { compacting == true }

    public init(
        running: Bool,
        streaming: Bool,
        compacting: Bool? = nil,
        compactionReason: String? = nil,
        retry: RetryStatus? = nil,
        model: String?,
        thinkingLevel: String?
    ) {
        self.running = running
        self.streaming = streaming
        self.compacting = compacting
        self.compactionReason = compactionReason
        self.retry = retry
        self.model = model
        self.thinkingLevel = thinkingLevel
    }

    public static let idle = ConversationState(running: false, streaming: false, model: nil, thinkingLevel: nil)
}

public struct QueuedSender: Codable, Sendable, Equatable {
    public let kind: String
    public let id: String
    public let conversationId: String
    public let name: String

    public init(kind: String, id: String, conversationId: String, name: String) {
        self.kind = kind
        self.id = id
        self.conversationId = conversationId
        self.name = name
    }
}

public struct QueuedMessage: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let mode: String
    public let text: String
    public let files: [FileObject]?
    public let sender: QueuedSender?
    public let intent: String?
    public let details: InputDetails?
    public let answers: [AnsweredItem]?
    /// Set when it is Gooko waking the agent, not a message: drawn as the trigger it will be.
    public let trigger: SystemTrigger?
    public let quote: MessageQuote?
    public let createdAt: Double

    public var isSteer: Bool { mode == "steer" }

    public init(
        id: String,
        mode: String,
        text: String,
        files: [FileObject]? = nil,
        sender: QueuedSender? = nil,
        intent: String? = nil,
        details: InputDetails? = nil,
        answers: [AnsweredItem]? = nil,
        trigger: SystemTrigger? = nil,
        quote: MessageQuote? = nil,
        createdAt: Double = 0
    ) {
        self.id = id
        self.mode = mode
        self.text = text
        self.files = files
        self.sender = sender
        self.intent = intent
        self.details = details
        self.answers = answers
        self.trigger = trigger
        self.quote = quote
        self.createdAt = createdAt
    }
}

public struct PendingNoteSummary: Codable, Sendable, Equatable, Identifiable {
    public let id: Int
    public let subject: String?
    public let text: String
    public let priority: String
    public let createdAt: Double
    /// Set when the note is from a routine (a finding, or its runs failing): the routine's name.
    public let routine: String?
    public let suggestionId: String?

    public init(
        id: Int, subject: String? = nil, text: String, priority: String, createdAt: Double, routine: String? = nil,
        suggestionId: String? = nil
    ) {
        self.id = id
        self.subject = subject
        self.text = text
        self.priority = priority
        self.createdAt = createdAt
        self.routine = routine
        self.suggestionId = suggestionId
    }

    public var isAction: Bool { priority == "action" }
}

public struct UpdateQueueResponse: Codable, Sendable, Equatable {
    public let ok: Bool
    public let alreadySent: Bool
    public let queue: [QueuedMessage]
}

// MARK: - Client -> Server Messages

public struct SubscribeSince: Codable, Sendable, Equatable {
    public let seq: Int
    public let entryId: String
    public let mediaRev: Int?

    public init(seq: Int, entryId: String, mediaRev: Int? = nil) {
        self.seq = seq
        self.entryId = entryId
        self.mediaRev = mediaRev
    }
}

public enum ClientMessage: Sendable, Encodable {
    case hello(
        token: String, platform: DevicePlatform = .ios, subscribe: HelloSubscribe? = nil, state: String? = nil,
        conversationId: String? = nil)
    case pair(code: String, name: String)
    case subscribe(conversation: String, since: SubscribeSince? = nil)
    case unsubscribe(conversation: String)
    case history(conversation: String, beforeSeq: Int, limit: Int? = nil)
    case command(key: String, conversation: String, command: Command)
    case request(key: String, method: String, params: [String: JSONValue])

    private enum CodingKeys: String, CodingKey {
        case t, token, platform, subscribe, state, conversationId, code, name, conversation, since, beforeSeq, limit,
            key, command, method, params, language, timeZone
        case protocolVersion = "protocol"
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(L10n.currentLanguage.rawValue, forKey: .language)  // the server's errors and notices come in it
        switch self {
        case .hello(let token, let platform, let subscribe, let state, let conversationId):
            try c.encode("hello", forKey: .t)
            try c.encode(token, forKey: .token)
            try c.encode(platform, forKey: .platform)
            // The server sends conversations only to an app in its protocol window (src/protocol.ts).
            try c.encode(AppIdentity.protocolVersion, forKey: .protocolVersion)
            // Quiet hours and the person's day follow the zone the phone is in now, not the host's (src/time-zone.ts).
            try c.encode(TimeZone.current.identifier, forKey: .timeZone)
            try c.encodeIfPresent(subscribe, forKey: .subscribe)
            try c.encodeIfPresent(state, forKey: .state)
            try c.encodeIfPresent(conversationId, forKey: .conversationId)
        case .pair(let code, let name):
            try c.encode("pair", forKey: .t)
            try c.encode(code, forKey: .code)
            try c.encode(name, forKey: .name)
        case .subscribe(let conversation, let since):
            try c.encode("subscribe", forKey: .t)
            try c.encode(conversation, forKey: .conversation)
            try c.encodeIfPresent(since, forKey: .since)
        case .unsubscribe(let conversation):
            try c.encode("unsubscribe", forKey: .t)
            try c.encode(conversation, forKey: .conversation)
        case .history(let conversation, let beforeSeq, let limit):
            try c.encode("history", forKey: .t)
            try c.encode(conversation, forKey: .conversation)
            try c.encode(beforeSeq, forKey: .beforeSeq)
            try c.encodeIfPresent(limit, forKey: .limit)
        case .command(let key, let conversation, let command):
            try c.encode("command", forKey: .t)
            try c.encode(key, forKey: .key)
            try c.encode(conversation, forKey: .conversation)
            try c.encode(command, forKey: .command)
        case .request(let key, let method, let params):
            try c.encode("request", forKey: .t)
            try c.encode(key, forKey: .key)
            try c.encode(method, forKey: .method)
            try c.encode(params, forKey: .params)
        }
    }
}

// MARK: - Server -> Client Messages

public struct DraftRecord: Codable, Sendable, Equatable {
    public let text: String
    public let updatedAt: Double
    /// Files already on the host, so the draft continues on another device whole.
    public let files: [FileObject]?
    /// The passage the message being written replies to.
    public let quote: MessageQuote?

    public init(text: String, updatedAt: Double, files: [FileObject]? = nil, quote: MessageQuote? = nil) {
        self.text = text
        self.updatedAt = updatedAt
        self.files = files
        self.quote = quote
    }
}

public struct WelcomePayload: Codable, Sendable, Equatable {
    public let conversations: [ConversationInfo]
    public let projects: [ProjectInfo]
    public let assistants: [AssistantInfo]?
    public var tasks: [TaskInfo]? = nil
    public var suggestions: [SuggestionInfo]? = nil
    public var taskCounts: TaskCounts? = nil
    /// What the app icon counts.
    public var badge: Int? = nil
    public let drafts: [String: DraftRecord]?
    public let host: HostInfo?
    public let selfInfo: ClientSelfInfo?
    public let onlineDevices: [OnlineDeviceInfo]?

    private enum CodingKeys: String, CodingKey {
        case conversations, projects, assistants, tasks, suggestions, taskCounts, badge, drafts, host,
            onlineDevices
        case selfInfo = "self"
    }
}

public struct SnapshotPayload: Codable, Sendable, Equatable {
    public let conversation: String
    public let epoch: Int
    public let seq: Int
    public let entries: [ProjectedEntry]
    public let total: Int
    public let state: ConversationState
    public let draft: LiveDraft
    public let interrupted: [String]
    public let delta: Bool?
    public let baseSeq: Int?
    public let mediaRev: Int?
    /// What the conversation is, when it is not in the list: a finished task whose folder was put away, what is left of
    /// a removed assistant.
    public let info: ConversationInfo?

    public init(
        conversation: String,
        epoch: Int,
        seq: Int,
        entries: [ProjectedEntry],
        total: Int,
        state: ConversationState,
        draft: LiveDraft,
        interrupted: [String],
        delta: Bool? = nil,
        baseSeq: Int? = nil,
        mediaRev: Int? = nil,
        info: ConversationInfo? = nil
    ) {
        self.conversation = conversation
        self.epoch = epoch
        self.seq = seq
        self.entries = entries
        self.total = total
        self.state = state
        self.draft = draft
        self.interrupted = interrupted
        self.delta = delta
        self.baseSeq = baseSeq
        self.mediaRev = mediaRev
        self.info = info
    }
}

// MARK: - Search & Anchor History Models (Aligned with src/protocol.ts)

public struct SearchIndexingProgress: Codable, Sendable, Equatable {
    public let done: Int
    public let total: Int
}

public struct SearchConversationHit: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let kind: String
    public let title: String
    public let project: String?
    public let branch: String?
    public let archived: Bool
    public let updatedAt: Double
    public let preview: String?
    public let pr: ConversationPrSummary?
}

public struct SearchEntityHit: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(kind):\(key):\(conversationId):\(seq)" }
    public let kind: String
    public let key: String
    public let title: String
    public let subtitle: String?
    public let url: String?
    public let iconKind: String?
    public let conversationId: String
    public let conversationTitle: String
    public let conversationKind: String
    public let project: String?
    public let archived: Bool
    public let seq: Int
    public let entryId: String
    public let timestampMs: Double
    public let count: Int
    public let prTone: PrTone?
    public let prNumber: Int?
}

public struct SearchMessageHit: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(conversationId):\(seq)" }
    public let conversationId: String
    public let conversationTitle: String
    public let conversationKind: String
    public let project: String?
    public let archived: Bool
    public let seq: Int
    public let entryId: String
    public let role: String
    public let timestampMs: Double
    public let snippet: String
    public let highlights: [[Int]]
}

public struct SearchResponse: Codable, Sendable, Equatable {
    public let query: String
    public let tookMs: Double
    public let indexing: SearchIndexingProgress?
    public let conversations: [SearchConversationHit]
    public let entities: [SearchEntityHit]
    public let messages: [SearchMessageHit]
    public let totalMessages: Int?

    public static let empty = SearchResponse(
        query: "",
        tookMs: 0,
        indexing: nil,
        conversations: [],
        entities: [],
        messages: [],
        totalMessages: nil
    )
}

public struct HistoryAroundResponse: Codable, Sendable, Equatable {
    public let conversation: String
    public let epoch: Int
    public let entries: [ProjectedEntry]
    public let total: Int
    public let hasOlder: Bool
    public let hasNewer: Bool
    public let info: ConversationInfo?
}

public enum ServerMessage: Sendable, Equatable, Decodable {
    case welcome(WelcomePayload)
    case presence(onlineDevices: [OnlineDeviceInfo])
    case draft(conversation: String, draft: DraftRecord)
    case conversations([ConversationInfo])
    case projects([ProjectInfo])
    case assistants([AssistantInfo])
    case tasks([TaskInfo], suggestions: [SuggestionInfo] = [], counts: TaskCounts? = nil)
    /// What the app icon counts on this device, whenever it changes.
    case badge(Int)
    case response(key: String, result: JSONValue?, error: String?)
    case error(message: String)
    case paired(deviceId: String, token: String)
    case pairFailed(reason: String)
    case snapshot(SnapshotPayload)
    case entry(conversation: String, epoch: Int, seq: Int, entry: ProjectedEntry)
    case entryUpdated(conversation: String, epoch: Int, seq: Int, mediaRev: Int, entry: ProjectedEntry)
    case live(conversation: String, epoch: Int, seq: Int, event: JSONValue)
    case state(conversation: String, epoch: Int, seq: Int, state: ConversationState)
    case history(conversation: String, entries: [ProjectedEntry])
    /// `dropped`: a Stop's answer, the person's own messages that were still waiting and went with it.
    case ack(key: String, status: String, error: String?, dropped: [QueuedMessage] = [])
    case unknown(type: String)

    private enum CodingKeys: String, CodingKey {
        case t, onlineDevices, conversations, projects, assistants, tasks, suggestions, key, result, error, message
        case deviceId, token, reason, conversation, epoch, seq, mediaRev, entry, event, state, entries, status, dropped,
            taskCounts, badge
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = try c.decode(String.self, forKey: .t)
        switch type {
        case "welcome":
            self = .welcome(try WelcomePayload(from: decoder))
        case "presence":
            self = .presence(onlineDevices: try c.decode([OnlineDeviceInfo].self, forKey: .onlineDevices))
        case "draft":
            self = .draft(
                conversation: try c.decode(String.self, forKey: .conversation),
                draft: try DraftRecord(from: decoder)
            )
        case "conversations":
            self = .conversations(try c.decode([ConversationInfo].self, forKey: .conversations))
        case "projects":
            self = .projects(try c.decode([ProjectInfo].self, forKey: .projects))
        case "assistants":
            self = .assistants(try c.decode([AssistantInfo].self, forKey: .assistants))
        case "tasks":
            self = .tasks(
                try c.decode([TaskInfo].self, forKey: .tasks),
                suggestions: try c.decodeIfPresent([SuggestionInfo].self, forKey: .suggestions) ?? [],
                counts: try c.decodeIfPresent(TaskCounts.self, forKey: .taskCounts))
        case "badge":
            self = .badge(try c.decode(Int.self, forKey: .badge))
        case "response":
            self = .response(
                key: try c.decode(String.self, forKey: .key),
                result: try c.decodeIfPresent(JSONValue.self, forKey: .result),
                error: try c.decodeIfPresent(String.self, forKey: .error)
            )
        case "error":
            self = .error(message: try c.decode(String.self, forKey: .message))
        case "paired":
            self = .paired(
                deviceId: try c.decode(String.self, forKey: .deviceId),
                token: try c.decode(String.self, forKey: .token)
            )
        case "pair_failed":
            self = .pairFailed(reason: try c.decode(String.self, forKey: .reason))
        case "snapshot":
            self = .snapshot(try SnapshotPayload(from: decoder))
        case "entry":
            self = .entry(
                conversation: try c.decode(String.self, forKey: .conversation),
                epoch: try c.decode(Int.self, forKey: .epoch),
                seq: try c.decode(Int.self, forKey: .seq),
                entry: try c.decode(ProjectedEntry.self, forKey: .entry)
            )
        case "entry_updated":
            self = .entryUpdated(
                conversation: try c.decode(String.self, forKey: .conversation),
                epoch: try c.decode(Int.self, forKey: .epoch),
                seq: try c.decode(Int.self, forKey: .seq),
                mediaRev: try c.decodeIfPresent(Int.self, forKey: .mediaRev) ?? 0,
                entry: try c.decode(ProjectedEntry.self, forKey: .entry)
            )
        case "live":
            self = .live(
                conversation: try c.decode(String.self, forKey: .conversation),
                epoch: try c.decode(Int.self, forKey: .epoch),
                seq: try c.decode(Int.self, forKey: .seq),
                event: try c.decode(JSONValue.self, forKey: .event)
            )
        case "state":
            self = .state(
                conversation: try c.decode(String.self, forKey: .conversation),
                epoch: try c.decode(Int.self, forKey: .epoch),
                seq: try c.decode(Int.self, forKey: .seq),
                state: try c.decode(ConversationState.self, forKey: .state)
            )
        case "history":
            self = .history(
                conversation: try c.decode(String.self, forKey: .conversation),
                entries: try c.decode([ProjectedEntry].self, forKey: .entries)
            )
        case "ack":
            self = .ack(
                key: try c.decode(String.self, forKey: .key),
                status: try c.decode(String.self, forKey: .status),
                error: try c.decodeIfPresent(String.self, forKey: .error),
                dropped: (try? c.decodeIfPresent([QueuedMessage].self, forKey: .dropped)) ?? []
            )
        default:
            self = .unknown(type: type)
        }
    }
}
