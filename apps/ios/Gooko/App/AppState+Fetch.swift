import Foundation

extension AppState {
    /// A request whose answer is read into a type.
    func fetch<T: Decodable & Sendable>(
        _ type: T.Type, method: RpcMethod, params: [String: JSONValue] = [:], timeout: Duration = .seconds(30)
    ) async throws -> T {
        try await (request(method: method, params: params, timeout: timeout) ?? .null).read(type)
    }
}

extension JSONValue {
    /// An answer as a type. Off the main thread: a file's patch can be a quarter of a megabyte.
    func read<T: Decodable & Sendable>(_ type: T.Type) async throws -> T {
        try await Task.detached(priority: .userInitiated) {
            try JSONDecoder().decode(T.self, from: JSONEncoder().encode(self))
        }.value
    }
}
