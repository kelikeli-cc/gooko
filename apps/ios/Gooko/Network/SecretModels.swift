import Foundation

public enum SecretScope: String, Codable, Sendable, Equatable, CaseIterable, Identifiable {
    case session
    case hour
    case permanent

    public var id: String { rawValue }

    public var displayLabel: String {
        switch self {
        case .session: return L10n.t("secrets.scope.session")
        case .hour: return L10n.t("secrets.scope.hour")
        case .permanent: return L10n.t("secrets.scope.permanent")
        }
    }
}

/// A routine the owner may allow to use the secret from the card (the assistant asks, only the owner grants).
public struct SecretRequestRoutine: Codable, Sendable, Equatable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

/// A routine made or last edited in this conversation that names Keychain secrets it is not allowed to use.
public struct RoutineSecretNotice: Codable, Sendable, Equatable, Identifiable {
    public var id: String { routine }
    public let routine: String
    public let name: String
    public let secrets: [String]

    public init(routine: String, name: String, secrets: [String]) {
        self.routine = routine
        self.name = name
        self.secrets = secrets
    }
}

public struct PendingSecretRequest: Codable, Sendable, Equatable, Identifiable {
    public let id: String
    public let callId: String?
    public let conversationId: String
    public let name: String
    public let label: String?
    public let reason: String?
    public let suggestedScope: SecretScope
    public let existsInKeychain: Bool
    public let routine: SecretRequestRoutine?
    public let createdAt: Double
    /// How many more prompts wait behind this one (shown one after another).
    public let more: Int?

    public init(
        id: String,
        callId: String? = nil,
        conversationId: String,
        name: String,
        label: String? = nil,
        reason: String? = nil,
        suggestedScope: SecretScope = .session,
        existsInKeychain: Bool = false,
        routine: SecretRequestRoutine? = nil,
        createdAt: Double = 0,
        more: Int? = nil
    ) {
        self.id = id
        self.callId = callId
        self.conversationId = conversationId
        self.name = name
        self.label = label
        self.reason = reason
        self.suggestedScope = suggestedScope
        self.existsInKeychain = existsInKeychain
        self.routine = routine
        self.createdAt = createdAt
        self.more = more
    }
}

public struct PermanentSecretInfo: Codable, Sendable, Equatable, Identifiable {
    public var id: String { name }
    public let name: String
    public let label: String?
    public let note: String?
    public let createdAt: Double
    public let updatedAt: Double
    public let lastUsedAt: Double?
}

public struct TemporarySecretInfo: Codable, Sendable, Equatable, Identifiable {
    public var id: String { "\(conversationId):\(name)" }
    public let name: String
    public let scope: SecretScope
    public let conversationId: String
    public let conversationTitle: String?
    public let label: String?
    public let createdAt: Double
    public let expiresAt: Double?
}

public struct SecretsSnapshot: Codable, Sendable, Equatable {
    public let permanent: [PermanentSecretInfo]
    public let temporary: [TemporarySecretInfo]
    public let authorizedForConversation: [String]?

    public static let empty = SecretsSnapshot(permanent: [], temporary: [], authorizedForConversation: nil)
}

public struct SecretMutationResponse: Codable, Sendable, Equatable {
    public let ok: Bool
    public let snapshot: SecretsSnapshot?
}
