import Foundation

/// A passage of the conversation a message replies to (`MessageQuote` in src/protocol.ts). The host cleans it, cuts it
/// and words it for the model; the app sends what was picked and shows what comes back.
public struct MessageQuote: Codable, Sendable, Equatable {
    public let text: String
    /// The entry it is from, to go back to; none for a passage not stored yet.
    public let seq: Int?

    public init(text: String, seq: Int? = nil) {
        self.text = text
        self.seq = seq
    }

    /// On one line, between quotation marks, as the composer and the message show it.
    public var line: String {
        "“" + text.prefix(400).split(whereSeparator: \.isWhitespace).joined(separator: " ") + "”"
    }

    /// As a request parameter (`conversations.draft.save`).
    var json: JSONValue {
        var fields: [String: JSONValue] = ["text": .string(text)]
        if let seq { fields["seq"] = .number(Double(seq)) }
        return .object(fields)
    }
}
