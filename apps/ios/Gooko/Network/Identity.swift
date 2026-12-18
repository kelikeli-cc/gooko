import Foundation

/// This device as the server knows it (`welcome.self`).
public struct ClientSelfInfo: Codable, Sendable, Equatable {
    public let deviceId: String
    public let user: UserInfo?
    public let deviceName: String
    public let isLocal: Bool
    public let platform: DevicePlatform
    public var push: ClientPushStatus? = nil
}

/// The person a device belongs to (`welcome.self.user`, src/protocol.ts `UserInfo`).
public struct UserInfo: Codable, Sendable, Equatable {
    public let id: String
    public let name: String
    /// `owner` or `member`.
    public let role: String
}
