import Foundation

/// Resolves the host app's bundle ID from both the main app and its Notification Service Extension.
public enum PushHostIdentity {
    public static func hostBundleID(bundle: Bundle = .main) -> String {
        if let configured = bundle.object(forInfoDictionaryKey: "GOOKO_HOST_BUNDLE_ID") as? String,
            !configured.isEmpty,
            !configured.contains("$(")
        {
            return configured
        }
        let id = bundle.bundleIdentifier ?? "gooko"
        for suffix in [".notification-service", ".share"] where id.hasSuffix(suffix) {
            return String(id.dropLast(suffix.count))
        }
        return id
    }

    public static func appGroupID(hostBundleID: String = hostBundleID()) -> String {
        "group.\(hostBundleID)"
    }
}
