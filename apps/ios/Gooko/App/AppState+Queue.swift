import Foundation

public extension AppState {
    /// Mutates a conversation's queued messages (`delete`, `steer_now`, `edit`, or `clear_all`).
    func updateQueue(
        conversation id: String,
        action: String,
        itemId: String? = nil,
        text: String? = nil,
        files: [FileObject]? = nil
    ) async throws -> UpdateQueueResponse {
        var params: [String: JSONValue] = [
            "conversation": .string(id),
            "action": .string(action),
        ]
        if let itemId {
            params["itemId"] = .string(itemId)
        }
        if let text {
            params["text"] = .string(text)
        }
        if let files {
            params["fileIds"] = .array(
                files.map { file in
                    var obj: [String: JSONValue] = ["id": .string(file.id)]
                    if !file.name.isEmpty { obj["name"] = .string(file.name) }
                    return .object(obj)
                })
        }
        let result = try await request(method: "update_queue", params: params)
        guard let result else {
            return UpdateQueueResponse(ok: true, alreadySent: false, queue: [])
        }
        let data = try JSONEncoder().encode(result)
        return try JSONDecoder().decode(UpdateQueueResponse.self, from: data)
    }
}
