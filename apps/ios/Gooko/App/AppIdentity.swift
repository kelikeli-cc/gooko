import Foundation

/// Names derived from the app's bundle id (set in Config.xcconfig / Local.xcconfig), so a build under another bundle id
/// keeps its own Keychain items, log subsystem and notification names.
public enum AppIdentity {
    public static let bundleID = Bundle.main.bundleIdentifier ?? "gooko"
    public static let hostBundleID = PushHostIdentity.hostBundleID()
    /// The wire protocol this app speaks: src/protocol.ts PROTOCOL_VERSION (scripts/guard.mjs keeps the two equal).
    public static let protocolVersion = 18

    public static func name(_ suffix: String) -> String { "\(bundleID).\(suffix)" }
}
