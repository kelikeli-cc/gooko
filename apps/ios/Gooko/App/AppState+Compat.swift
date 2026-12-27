import Foundation

/// Whether the host and this app speak the same protocol version. They are updated separately and nothing translates
/// between two versions, so while one side is behind the app shows only which one to update (`OtherVersionView`).
public enum ServerCompat: Sendable, Equatable {
    case ok, serverOlder, appOlder

    public static func of(serverProtocol: Int?, appProtocol: Int = AppIdentity.protocolVersion) -> ServerCompat {
        let server = serverProtocol ?? 0
        if server < appProtocol { return .serverOlder }
        return server > appProtocol ? .appOlder : .ok
    }
}

extension AppState {
    /// `.ok` until a host has said hello: nothing to compare with yet. It stays while that host restarts,
    /// but one that turned this phone away is not asked again: the app says that instead.
    public var serverCompat: ServerCompat {
        guard !connectionStatus.isTerminalError, let hostInfo else { return .ok }
        return ServerCompat.of(serverProtocol: hostInfo.protocol)
    }

    public var isOwner: Bool { selfInfo?.user?.role == "owner" }
}
