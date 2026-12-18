import CryptoKit
import Foundation

public enum PushCryptoError: Error, Equatable, Sendable {
    case invalidKeyLength
    case invalidNonceLength
    case invalidBase64
    case ciphertextTooShort
    case keyVersionMismatch
    case decryptionFailed
    case invalidPayload
}

/// Decrypted push payload JSON (matches `PushPlaintextPayload` in src/push/crypto.ts).
public struct PushPlaintextPayload: Codable, Sendable, Equatable {
    public let v: Int
    public let title: String
    public let body: String
    public let conversationId: String
    public let senderId: String
    public let kind: String

    public init(
        v: Int = 1,
        title: String,
        body: String,
        conversationId: String,
        senderId: String,
        kind: String
    ) {
        self.v = v
        self.title = title
        self.body = body
        self.conversationId = conversationId
        self.senderId = senderId
        self.kind = kind
    }
}

/// Decrypted silent background sync payload (matches `PushSyncPayload` in src/push/crypto.ts).
public struct PushSyncPayload: Codable, Sendable, Equatable {
    public let v: Int
    public let action: String
    public let clearConversationIds: [String]
    public let badge: Int
    /// Server epoch milliseconds when this silent sync was built; guards against delayed delivery clearing newer alerts.
    public let sentAt: Double?

    public init(
        v: Int = 1,
        action: String = "sync",
        clearConversationIds: [String],
        badge: Int,
        sentAt: Double? = nil
    ) {
        self.v = v
        self.action = action
        self.clearConversationIds = clearConversationIds
        self.badge = badge
        self.sentAt = sentAt
    }
}

public struct PushKeySlot: Codable, Sendable, Equatable {
    public let kv: Int
    public let keyBase64: String

    public init(kv: Int, keyBase64: String) {
        self.kv = kv
        self.keyBase64 = keyBase64
    }

    public var keyData: Data? {
        guard let data = Data(base64Encoded: keyBase64), data.count == 32 else { return nil }
        return data
    }
}

/// Shared between the main app and the Notification Service Extension via the App Group Keychain.
/// Holds both `current` and `previous` key versions so in-flight notifications survive key rotation.
public struct PushKeyRecord: Codable, Sendable, Equatable {
    public let deviceId: String
    public let current: PushKeySlot
    public let previous: PushKeySlot?
    public var lastTokenHash: String?
    public var lastMode: String?
    public var lastTopic: String?
    public var lastEnvironment: String?

    public init(
        deviceId: String,
        current: PushKeySlot,
        previous: PushKeySlot? = nil,
        lastTokenHash: String? = nil,
        lastMode: String? = nil,
        lastTopic: String? = nil,
        lastEnvironment: String? = nil
    ) {
        self.deviceId = deviceId
        self.current = current
        self.previous = previous
        self.lastTokenHash = lastTokenHash
        self.lastMode = lastMode
        self.lastTopic = lastTopic
        self.lastEnvironment = lastEnvironment
    }

    public func rotated(newKeyData: Data) -> PushKeyRecord {
        PushKeyRecord(
            deviceId: deviceId,
            current: PushKeySlot(kv: current.kv + 1, keyBase64: newKeyData.base64EncodedString()),
            previous: current,
            lastTokenHash: lastTokenHash,
            lastMode: lastMode,
            lastTopic: lastTopic,
            lastEnvironment: lastEnvironment
        )
    }
}

public enum PushCrypto {
    public static func aad(kv: Int, deviceId: String) -> Data {
        Data("gooko-push:v1:\(kv):\(deviceId)".utf8)
    }

    public static func generateKey() -> Data {
        let key = SymmetricKey(size: .bits256)
        return key.withUnsafeBytes { Data($0) }
    }

    public static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    public static func sha256Hex(_ string: String) -> String {
        sha256Hex(Data(string.utf8))
    }

    /// Matches server `tokenHash()` in `src/push/crypto.ts` (first 32 hex chars of SHA-256).
    public static func tokenHash(_ tokenHex: String) -> String {
        String(sha256Hex(tokenHex).prefix(32))
    }

    public static func encrypt(
        _ payload: PushPlaintextPayload,
        key: Data,
        deviceId: String,
        kv: Int,
        nonce: Data? = nil
    ) throws -> String {
        guard key.count == 32 else { throw PushCryptoError.invalidKeyLength }
        let gcmNonce: AES.GCM.Nonce
        if let nonce {
            guard nonce.count == 12 else { throw PushCryptoError.invalidNonceLength }
            gcmNonce = try AES.GCM.Nonce(data: nonce)
        } else {
            gcmNonce = AES.GCM.Nonce()
        }
        let plainData = try JSONEncoder().encode(payload)
        let sealed = try AES.GCM.seal(
            plainData,
            using: SymmetricKey(data: key),
            nonce: gcmNonce,
            authenticating: aad(kv: kv, deviceId: deviceId)
        )
        guard let combined = sealed.combined else { throw PushCryptoError.decryptionFailed }
        return combined.base64EncodedString()
    }

    public static func decrypt(
        encBase64: String,
        kv: Int,
        key: Data,
        deviceId: String
    ) throws -> PushPlaintextPayload {
        guard key.count == 32 else { throw PushCryptoError.invalidKeyLength }
        guard let combined = Data(base64Encoded: encBase64) else { throw PushCryptoError.invalidBase64 }
        guard combined.count >= 28 else { throw PushCryptoError.ciphertextTooShort }
        let sealedBox: AES.GCM.SealedBox
        do {
            sealedBox = try AES.GCM.SealedBox(combined: combined)
        } catch {
            throw PushCryptoError.ciphertextTooShort
        }
        let plainData: Data
        do {
            plainData = try AES.GCM.open(
                sealedBox,
                using: SymmetricKey(data: key),
                authenticating: aad(kv: kv, deviceId: deviceId)
            )
        } catch {
            throw PushCryptoError.decryptionFailed
        }
        guard let payload = try? JSONDecoder().decode(PushPlaintextPayload.self, from: plainData),
            payload.v == 1,
            !payload.conversationId.isEmpty
        else {
            throw PushCryptoError.invalidPayload
        }
        return payload
    }

    public static func decrypt(
        encBase64: String,
        kv: Int,
        record: PushKeyRecord
    ) throws -> PushPlaintextPayload {
        let candidates = [record.current, record.previous].compactMap { $0 }.filter { $0.kv == kv }
        guard !candidates.isEmpty else { throw PushCryptoError.keyVersionMismatch }
        var lastError: Error = PushCryptoError.decryptionFailed
        for slot in candidates {
            guard let keyData = slot.keyData else { continue }
            do {
                return try decrypt(encBase64: encBase64, kv: kv, key: keyData, deviceId: record.deviceId)
            } catch {
                lastError = error
            }
        }
        throw lastError
    }

    public static func encryptSync(
        _ payload: PushSyncPayload,
        key: Data,
        deviceId: String,
        kv: Int,
        nonce: Data? = nil
    ) throws -> String {
        guard key.count == 32 else { throw PushCryptoError.invalidKeyLength }
        let gcmNonce: AES.GCM.Nonce
        if let nonce {
            guard nonce.count == 12 else { throw PushCryptoError.invalidNonceLength }
            gcmNonce = try AES.GCM.Nonce(data: nonce)
        } else {
            gcmNonce = AES.GCM.Nonce()
        }
        let plainData = try JSONEncoder().encode(payload)
        let sealed = try AES.GCM.seal(
            plainData,
            using: SymmetricKey(data: key),
            nonce: gcmNonce,
            authenticating: aad(kv: kv, deviceId: deviceId)
        )
        guard let combined = sealed.combined else { throw PushCryptoError.decryptionFailed }
        return combined.base64EncodedString()
    }

    public static func decryptSync(
        syncBase64: String,
        kv: Int,
        key: Data,
        deviceId: String
    ) throws -> PushSyncPayload {
        guard key.count == 32 else { throw PushCryptoError.invalidKeyLength }
        guard let combined = Data(base64Encoded: syncBase64) else { throw PushCryptoError.invalidBase64 }
        guard combined.count >= 28 else { throw PushCryptoError.ciphertextTooShort }
        let sealedBox: AES.GCM.SealedBox
        do {
            sealedBox = try AES.GCM.SealedBox(combined: combined)
        } catch {
            throw PushCryptoError.ciphertextTooShort
        }
        let plainData: Data
        do {
            plainData = try AES.GCM.open(
                sealedBox,
                using: SymmetricKey(data: key),
                authenticating: aad(kv: kv, deviceId: deviceId)
            )
        } catch {
            throw PushCryptoError.decryptionFailed
        }
        guard let payload = try? JSONDecoder().decode(PushSyncPayload.self, from: plainData),
            payload.v == 1,
            payload.action == "sync"
        else {
            throw PushCryptoError.invalidPayload
        }
        return payload
    }

    public static func decryptSync(
        syncBase64: String,
        kv: Int,
        record: PushKeyRecord
    ) throws -> PushSyncPayload {
        let candidates = [record.current, record.previous].compactMap { $0 }.filter { $0.kv == kv }
        guard !candidates.isEmpty else { throw PushCryptoError.keyVersionMismatch }
        var lastError: Error = PushCryptoError.decryptionFailed
        for slot in candidates {
            guard let keyData = slot.keyData else { continue }
            do {
                return try decryptSync(syncBase64: syncBase64, kv: kv, key: keyData, deviceId: record.deviceId)
            } catch {
                lastError = error
            }
        }
        throw lastError
    }
}
