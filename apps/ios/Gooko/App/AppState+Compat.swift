import Foundation

/// Whether the host and this app speak the same protocol version. They are updated separately and nothing translates
/// between two versions, so while one side is behind the app says which one to update (as the desktop app's sidebar
/// does); an app in the server's window (`MIN_CLIENT_PROTOCOL`) still gets its conversations meanwhile.
public enum ServerCompat: Sendable, Equatable {
    case ok, serverOlder, appOlder

    public static func of(serverProtocol: Int?, appProtocol: Int = AppIdentity.protocolVersion) -> ServerCompat {
        let server = serverProtocol ?? 0
        if server < appProtocol { return .serverOlder }
        return server > appProtocol ? .appOlder : .ok
    }
}

extension AppState {
    /// `.ok` until a host has said hello: nothing to compare with yet.
    public var serverCompat: ServerCompat {
        guard connectionStatus == .connected, let hostInfo else { return .ok }
        return ServerCompat.of(serverProtocol: hostInfo.protocol)
    }

    /// Whether the host keeps what a message replies to: one before protocol 17 drops it without a word, so none is offered.
    var hostTakesQuotes: Bool { hostInfo.map { ($0.protocol ?? 0) >= 17 } ?? true }

    public var isOwner: Bool { selfInfo?.user?.role == "owner" }
}
