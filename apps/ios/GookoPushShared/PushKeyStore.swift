import Foundation
import Security

public protocol PushKeyStorage: Sendable {
    func load() throws -> PushKeyRecord?
    func save(_ record: PushKeyRecord) throws
    func delete() throws
}

public enum PushKeyStoreError: LocalizedError, Sendable {
    case unexpectedStatus(OSStatus)

    public var errorDescription: String? {
        switch self {
        case .unexpectedStatus(let status):
            "Keychain error (\(Int(status)))"
        }
    }
}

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
        let suffix = ".notification-service"
        if id.hasSuffix(suffix) {
            return String(id.dropLast(suffix.count))
        }
        return id
    }

    public static func appGroupID(hostBundleID: String = hostBundleID()) -> String {
        "group.\(hostBundleID)"
    }
}

/// Stores `PushKeyRecord` in the App Group Keychain item shared exclusively between the main app and the NSE.
/// Never shares the main app's pairing token (`KeychainStore`), which stays in the default app-private access group.
public struct KeychainPushKeyStore: PushKeyStorage {
    private let service: String
    private let account: String
    private let accessGroup: String?

    public init(
        hostBundleID: String = PushHostIdentity.hostBundleID(),
        account: String = "primary",
        accessGroup: String? = nil
    ) {
        self.service = "\(hostBundleID).push-key"
        self.account = account
        self.accessGroup = accessGroup ?? PushHostIdentity.appGroupID(hostBundleID: hostBundleID)
    }

    private func baseQuery() -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        if let accessGroup, !accessGroup.isEmpty {
            query[kSecAttrAccessGroup as String] = accessGroup
        }
        return query
    }

    public func load() throws -> PushKeyRecord? {
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess, let data = item as? Data else {
            throw PushKeyStoreError.unexpectedStatus(status)
        }
        return try JSONDecoder().decode(PushKeyRecord.self, from: data)
    }

    public func save(_ record: PushKeyRecord) throws {
        let data = try JSONEncoder().encode(record)
        let query = baseQuery()
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecSuccess {
            return
        }
        if updateStatus == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = data
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
            guard addStatus == errSecSuccess else {
                throw PushKeyStoreError.unexpectedStatus(addStatus)
            }
            return
        }
        throw PushKeyStoreError.unexpectedStatus(updateStatus)
    }

    public func delete() throws {
        let status = SecItemDelete(baseQuery() as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw PushKeyStoreError.unexpectedStatus(status)
        }
    }
}
