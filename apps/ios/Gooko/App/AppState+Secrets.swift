import Foundation

public extension AppState {
    func listSecrets(conversation id: String? = nil) async throws -> SecretsSnapshot {
        var params: [String: JSONValue] = [:]
        if let id { params["conversation"] = .string(id) }
        let result = try await request(method: "list_secrets", params: params)
        guard let result else { return .empty }
        let data = try JSONEncoder().encode(result)
        return try JSONDecoder().decode(SecretsSnapshot.self, from: data)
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
        if let id { params["conversation"] = .string(id) }
        if let requestId { params["requestId"] = .string(requestId) }
        if let value { params["value"] = .string(value) }
        if useExisting { params["useExisting"] = .bool(true) }
        if let label { params["label"] = .string(label) }
        if let notifyAgent { params["notifyAgent"] = .bool(notifyAgent) }
        if let routine { params["routine"] = .string(routine) }
        let result = try await request(method: "submit_secret", params: params)
        guard let result else { return .empty }
        let data = try JSONEncoder().encode(result)
        return (try JSONDecoder().decode(SecretMutationResponse.self, from: data)).snapshot ?? .empty
    }

    /// The owner allows a routine to use Keychain secrets (what the routine's secrets switch in Settings does).
    func allowScheduleSecrets(routine id: String, names: [String]) async throws {
        _ = try await request(
            method: "allow_schedule_secrets", params: ["id": .string(id), "names": .array(names.map(JSONValue.string))])
    }

    func cancelSecretRequest(conversation id: String, requestId: String? = nil, notifyAgent: Bool = true) async throws {
        var params: [String: JSONValue] = [
            "conversation": .string(id),
            "notifyAgent": .bool(notifyAgent),
        ]
        if let requestId { params["requestId"] = .string(requestId) }
        _ = try await request(method: "cancel_secret_request", params: params)
    }

    @discardableResult
    func deleteSecret(name: String, scope: String = "permanent", conversation id: String? = nil) async throws
        -> SecretsSnapshot
    {
        var params: [String: JSONValue] = [
            "name": .string(name),
            "scope": .string(scope),
        ]
        if let id { params["conversation"] = .string(id) }
        let result = try await request(method: "delete_secret", params: params)
        guard let result else { return .empty }
        let data = try JSONEncoder().encode(result)
        return (try JSONDecoder().decode(SecretMutationResponse.self, from: data)).snapshot ?? .empty
    }

    @discardableResult
    func revokeConversationSecrets(conversation id: String? = nil, name: String? = nil, scope: String? = nil)
        async throws -> SecretsSnapshot
    {
        var params: [String: JSONValue] = [:]
        if let id { params["conversation"] = .string(id) }
        if let name { params["name"] = .string(name) }
        if let scope { params["scope"] = .string(scope) }
        let result = try await request(method: "revoke_conversation_secrets", params: params)
        guard let result else { return .empty }
        let data = try JSONEncoder().encode(result)
        return (try JSONDecoder().decode(SecretMutationResponse.self, from: data)).snapshot ?? .empty
    }
}
