import Foundation

extension AppState {
    /// A request whose answer is read into a type.
    func fetch<T: Decodable>(
        _ type: T.Type, method: String, params: [String: JSONValue] = [:], timeout: Duration = .seconds(30)
    ) async throws -> T {
        let result = try await request(method: method, params: params, timeout: timeout) ?? .null
        return try JSONDecoder().decode(T.self, from: JSONEncoder().encode(result))
    }
}
