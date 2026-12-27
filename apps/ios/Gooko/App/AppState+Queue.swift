import Foundation

public extension AppState {
    /// Changes a conversation's queued messages, by one of the `conversations.queue` methods.
    func updateQueue(
        conversation id: String,
        _ method: RpcMethod,
        itemId: String? = nil,
        text: String? = nil,
        files: [FileObject]? = nil
    ) async throws -> UpdateQueueResponse {
        var params: [String: JSONValue] = [
            "id": .string(id)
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
        return try await request(method: method, params: params)?.read(UpdateQueueResponse.self)
            ?? UpdateQueueResponse(ok: true, alreadySent: false, queue: [])
    }
}
