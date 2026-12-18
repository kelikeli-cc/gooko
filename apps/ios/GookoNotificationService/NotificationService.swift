import Foundation
@preconcurrency import UserNotifications

final class NotificationService: UNNotificationServiceExtension, @unchecked Sendable {
    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    /// Immutable original content delivered if the extension times out before decryption completes.
    private var fallbackContent: UNNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        lock.withLock {
            self.contentHandler = contentHandler
            self.fallbackContent = request.content
        }

        let mutable = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        if let decrypted = decryptIfPresent(userInfo: mutable.userInfo) {
            mutable.title = decrypted.title
            mutable.body = decrypted.body
            mutable.threadIdentifier = decrypted.conversationId
            var updatedInfo = mutable.userInfo
            updatedInfo["conversationId"] = decrypted.conversationId
            updatedInfo["senderId"] = decrypted.senderId
            updatedInfo["kind"] = decrypted.kind
            mutable.userInfo = updatedInfo
        }

        finish(with: mutable)
    }

    override func serviceExtensionTimeWillExpire() {
        let pending: ((UNNotificationContent) -> Void, UNNotificationContent)? = lock.withLock {
            guard let handler = contentHandler, let content = fallbackContent else { return nil }
            contentHandler = nil
            fallbackContent = nil
            return (handler, content)
        }
        if let (handler, content) = pending {
            handler(content)
        }
    }

    private func finish(with content: UNNotificationContent) {
        let handler: ((UNNotificationContent) -> Void)? = lock.withLock {
            let current = contentHandler
            contentHandler = nil
            fallbackContent = nil
            return current
        }
        handler?(content)
    }

    private func decryptIfPresent(userInfo: [AnyHashable: Any]) -> PushPlaintextPayload? {
        guard let enc = userInfo["enc"] as? String, !enc.isEmpty else { return nil }
        let kv: Int
        if let intVal = userInfo["kv"] as? Int {
            kv = intVal
        } else if let numVal = userInfo["kv"] as? NSNumber {
            kv = numVal.intValue
        } else {
            return nil
        }

        let hostBundleID = PushHostIdentity.hostBundleID()
        let store = KeychainPushKeyStore(hostBundleID: hostBundleID)
        guard let record = try? store.load() else { return nil }
        return try? PushCrypto.decrypt(encBase64: enc, kv: kv, record: record)
    }
}
