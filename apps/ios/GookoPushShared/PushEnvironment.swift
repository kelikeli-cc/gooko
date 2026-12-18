import Foundation

public enum PushEnvironment: String, Codable, Sendable, Equatable {
    case production
    case sandbox
}

/// Detects the active APNs environment at runtime from the app bundle's provisioning profile.
/// Returns `nil` when the binary lacks the `aps-environment` entitlement (e.g. free Personal Team or sideloaded build).
public enum PushEnvironmentDetector {
    public static func detect(bundle: Bundle = .main) -> PushEnvironment? {
        #if targetEnvironment(simulator)
        let groupID = PushHostIdentity.appGroupID(hostBundleID: PushHostIdentity.hostBundleID(bundle: bundle))
        guard FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupID) != nil else {
            return nil
        }
        return .sandbox
        #else
        guard let url = bundle.url(forResource: "embedded", withExtension: "mobileprovision") else {
            // App Store distribution strips embedded.mobileprovision and always uses production APNs.
            return .production
        }
        guard let data = try? Data(contentsOf: url) else {
            return nil
        }
        return parseApsEnvironment(fromMobileProvisionData: data)
        #endif
    }

    public static func parseApsEnvironment(fromMobileProvisionData data: Data) -> PushEnvironment? {
        guard let startTag = "<plist".data(using: .utf8),
            let endTag = "</plist>".data(using: .utf8),
            let startRange = data.range(of: startTag),
            let endRange = data.range(of: endTag, in: startRange.lowerBound..<data.endIndex)
        else {
            return nil
        }
        let plistData = data.subdata(in: startRange.lowerBound..<endRange.upperBound)
        guard let plist = try? PropertyListSerialization.propertyList(from: plistData, format: nil) as? [String: Any],
            let entitlements = plist["Entitlements"] as? [String: Any],
            let apsEnv = entitlements["aps-environment"] as? String
        else {
            return nil
        }
        switch apsEnv.lowercased() {
        case "production":
            return .production
        case "development":
            return .sandbox
        default:
            return nil
        }
    }
}
