import Foundation

/// Whether the host and this app speak the same protocol version. They are updated together and nothing bridges two
/// versions, so while one side is still behind the app says which one to update (as the desktop app's sidebar does).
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

    public var isOwner: Bool { selfInfo?.user?.role == "owner" }
}
