import Foundation

// What is streaming now (`LiveDraft` in src/protocol.ts): never stored, sent with a snapshot and kept up from `live`
// events by `ConversationReducer`.

/// One part of what is streaming now, in the shape of a stored message's parts (`AssistantPart`): a thought or text
/// being written, or a tool running now, where it started among them.
public struct DraftPart: Codable, Sendable, Equatable {
    /// "thinking", "text" or "tool_call".
    public var type: String
    /// What was written so far; empty for a tool.
    public var text: String
    /// The running tool's call, with `tool`.
    public var callId: String?
    public var tool: DraftTool?

    public init(type: String, text: String) {
        self.type = type
        self.text = text
    }

    public init(callId: String, tool: DraftTool) {
        type = "tool_call"
        text = ""
        self.callId = callId
        self.tool = tool
    }

    public var isTool: Bool { tool != nil }

    private enum CodingKeys: String, CodingKey { case type, text, callId }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = try c.decode(String.self, forKey: .type)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        guard type == "tool_call" else { return }
        callId = try c.decode(String.self, forKey: .callId)
        tool = try DraftTool(from: decoder)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(type, forKey: .type)
        guard let tool, let callId else {
            try c.encode(text, forKey: .text)
            return
        }
        try c.encode(callId, forKey: .callId)
        try tool.encode(to: encoder)
    }
}

/// A tool running now (a `tool_call` part of the draft, without its call id).
public struct DraftTool: Codable, Sendable, Equatable {
    public let name: String
    public let args: JSONValue?
    /// How the server words the call (see `AssistantPart.toolCall`).
    public let step: ToolStepLabel
    public let startedAt: Double
    /// Last line the running tool printed so far.
    public var tail: String?

    public init(name: String, args: JSONValue?, step: ToolStepLabel, startedAt: Double, tail: String? = nil) {
        self.name = name
        self.args = args
        self.step = step
        self.startedAt = startedAt
        self.tail = tail
    }

    private enum CodingKeys: String, CodingKey { case name, args, step, startedAt, tail }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = try c.decode(String.self, forKey: .name)
        args = try c.decodeIfPresent(JSONValue.self, forKey: .args)
        step = ToolStepLabel(wire: try c.decodeIfPresent(JSONValue.self, forKey: .step)) ?? .unlabeled(name)
        startedAt = try c.decode(Double.self, forKey: .startedAt)
        tail = try c.decodeIfPresent(String.self, forKey: .tail)
    }
}

/// What is streaming now and the composer dock. `parts` come in the order things happened: what the model writes,
/// and each running tool where it started.
public struct LiveDraft: Codable, Sendable, Equatable {
    public var parts: [DraftPart]
    public var dock: Dock?

    public init(parts: [DraftPart], dock: Dock? = nil) {
        self.parts = parts
        self.dock = dock
    }

    public static let empty = LiveDraft(parts: [])

    /// Whether the model wrote anything of it yet (a thought or text, not a running tool).
    public var hasWritten: Bool { parts.contains { !$0.isTool } }

    /// The running tool of a call, if it is among the parts.
    public func tool(_ callId: String) -> DraftTool? { parts.first { $0.callId == callId }?.tool }

    /// Drops what the model wrote (its message is stored, or the next one starts); the running tools stay in place.
    public mutating func dropWritten() { parts.removeAll { !$0.isTool } }

    /// Drops the running tools, keeping what the model wrote.
    public mutating func dropTools() { parts.removeAll { $0.isTool } }
}
