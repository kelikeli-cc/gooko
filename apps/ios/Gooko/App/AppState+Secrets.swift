import Foundation

public extension AppState {
    func listSecrets(conversation id: String? = nil) async throws -> SecretsSnapshot {
        var params: [String: JSONValue] = [:]
        if let id { params["conversationId"] = .string(id) }
        return try await request(method: .secretsList, params: params)?.read(SecretsSnapshot.self) ?? .empty
    }

    @discardableResult
    func submitSecret(
        conversation id: String? = nil,
        requestId: String? = nil,
        name: String,
        value: String? = nil,
        useExisting: Bool = false,
        scope: SecretScope = .session,
        label: String? = nil,
        notifyAgent: Bool? = nil,
        routine: String? = nil
    ) async throws -> SecretsSnapshot {
        var params: [String: JSONValue] = [
            "name": .string(name),
            "scope": .string(scope.rawValue),
        ]
        if let id { params["conversationId"] = .string(id) }
        if let requestId { params["requestId"] = .string(requestId) }
        if let value { params["value"] = .string(value) }
        if useExisting { params["useExisting"] = .bool(true) }
        if let label { params["label"] = .string(label) }
        if let notifyAgent { params["notifyAgent"] = .bool(notifyAgent) }
        if let routine { params["scheduleId"] = .string(routine) }
        return try await request(method: .secretsSubmit, params: params)?.read(SecretMutationResponse.self).snapshot
            ?? .empty
    }

    /// The owner allows a routine to use Keychain secrets (what the routine's secrets switch in Settings does).
    func allowScheduleSecrets(routine id: String, names: [String]) async throws {
        _ = try await request(
            method: .schedulesSecretsAllow, params: ["id": .string(id), "names": .array(names.map(JSONValue.string))])
    }

    func cancelSecretRequest(conversation id: String, requestId: String? = nil, notifyAgent: Bool = true) async throws {
        var params: [String: JSONValue] = [
            "conversationId": .string(id),
            "notifyAgent": .bool(notifyAgent),
        ]
        if let requestId { params["requestId"] = .string(requestId) }
        _ = try await request(method: .secretsRequestsCancel, params: params)
    }

    @discardableResult
    func deleteSecret(name: String, scope: String = "permanent", conversation id: String? = nil) async throws
        -> SecretsSnapshot
    {
        var params: [String: JSONValue] = [
            "name": .string(name),
            "scope": .string(scope),
        ]
        if let id { params["conversationId"] = .string(id) }
        return try await request(method: .secretsDelete, params: params)?.read(SecretMutationResponse.self).snapshot
            ?? .empty
    }

    @discardableResult
    func revokeConversationSecrets(conversation id: String? = nil, name: String? = nil, scope: String? = nil)
        async throws -> SecretsSnapshot
    {
        var params: [String: JSONValue] = [:]
        if let id { params["conversationId"] = .string(id) }
        if let name { params["name"] = .string(name) }
        if let scope { params["scope"] = .string(scope) }
        return try await request(method: .secretsRevoke, params: params)?.read(
            SecretMutationResponse.self
        ).snapshot ?? .empty
    }
}
