public struct RetryStatus: Codable, Sendable, Equatable {
    public let attempt: Int
    public let maxAttempts: Int
    public let delayMs: Double
    public let errorMessage: String
}
