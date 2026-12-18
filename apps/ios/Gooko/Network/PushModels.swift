import Foundation

/// Host push capabilities advertised in `welcome.host.push` (aligned with src/protocol.ts).
public struct HostPushInfo: Codable, Sendable, Equatable {
    public let modes: [String]
    public let directTopics: [String]?
    public let relayUrl: String?

    public init(modes: [String], directTopics: [String]? = nil, relayUrl: String? = nil) {
        self.modes = modes
        self.directTopics = directTopics
        self.relayUrl = relayUrl
    }
}

/// Calling device's push registration status advertised in `welcome.self.push`.
public struct ClientPushStatus: Codable, Sendable, Equatable {
    public let status: String
    public let mode: String?
    public let keyVersion: Int?
    public let tokenHash: String?
    public let expiresAt: Double?
    public let lastError: String?

    public init(
        status: String,
        mode: String? = nil,
        keyVersion: Int? = nil,
        tokenHash: String? = nil,
        expiresAt: Double? = nil,
        lastError: String? = nil
    ) {
        self.status = status
        self.mode = mode
        self.keyVersion = keyVersion
        self.tokenHash = tokenHash
        self.expiresAt = expiresAt
        self.lastError = lastError
    }
}

/// Per-person push preferences stored in `users/<id>/settings.json`.
public struct PersonPushSettings: Codable, Sendable, Equatable {
    public var enabled: Bool
    public var alwaysPushToPhone: Bool
    public var sessionAskUser: Bool

    public init(enabled: Bool = true, alwaysPushToPhone: Bool = false, sessionAskUser: Bool = true) {
        self.enabled = enabled
        self.alwaysPushToPhone = alwaysPushToPhone
        self.sessionAskUser = sessionAskUser
    }
}
