import Foundation
import Security

public struct StoredPairing: Codable, Sendable, Equatable {
    public var urls: [String]
    public let fp: String
    public let token: String
    public let deviceId: String
    public var lastGoodURL: String?

    public init(
        urls: [String],
        fp: String,
        token: String,
        deviceId: String,
        lastGoodURL: String? = nil
    ) {
        self.urls = urls
        self.fp = TLSFingerprint.normalized(fp)
        self.token = token
        self.deviceId = deviceId
        self.lastGoodURL = lastGoodURL
    }

    public var orderedURLs: [String] {
        var result: [String] = []
        if let last = lastGoodURL, let normalized = PairingLinkParser.normalizeServerURL(last) {
            result.append(normalized)
        }
        for url in PairingLinkParser.deduplicatedValidURLs(urls) where !result.contains(url) {
            result.append(url)
        }
        return result
    }
}

public protocol PairingStorage: Sendable {
    func load() throws -> StoredPairing?
    func save(_ pairing: StoredPairing) throws
    func delete() throws
}

public enum KeychainError: LocalizedError, Sendable {
    case unexpectedStatus(OSStatus)

    public var errorDescription: String? {
        switch self {
        case .unexpectedStatus(let status): L10n.t("error.keychain.unexpectedStatus", Int(status))
        }
    }
}

public struct KeychainStore: PairingStorage {
    private let service: String
    private let account: String

    public init(
        service: String = AppIdentity.name("pairing"),
        account: String = "primary"
    ) {
        self.service = service
        self.account = account
    }

    public func load() throws -> StoredPairing? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            return nil
        }
        guard status == errSecSuccess, let data = item as? Data else {
            throw KeychainError.unexpectedStatus(status)
        }
        return try JSONDecoder().decode(StoredPairing.self, from: data)
    }

    /// Atomically updates the existing Keychain item in-place, falling back to add if absent.
    public func save(_ pairing: StoredPairing) throws {
        let data = try JSONEncoder().encode(pairing)
        let baseQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]

        let updateStatus = SecItemUpdate(baseQuery as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecSuccess {
            return
        }
        if updateStatus == errSecItemNotFound {
            var addQuery = baseQuery
            addQuery[kSecValueData as String] = data
            addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
            guard addStatus == errSecSuccess else {
                throw KeychainError.unexpectedStatus(addStatus)
            }
            return
        }
        throw KeychainError.unexpectedStatus(updateStatus)
    }

    public func delete() throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw KeychainError.unexpectedStatus(status)
        }
    }
}
