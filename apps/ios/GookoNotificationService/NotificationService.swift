import Foundation
@preconcurrency import Intents
@preconcurrency import UserNotifications

/// Decrypts a push and gives it its assistant's picture and a reply field.
final class NotificationService: UNNotificationServiceExtension, @unchecked Sendable {
    private let lock = NSLock()
    private var contentHandler: ((UNNotificationContent) -> Void)?
    /// The best there is so far, delivered as it is if the time runs out.
    private var content: UNNotificationContent?

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        lock.withLock {
            self.contentHandler = contentHandler
            self.content = request.content
        }

        guard let decrypted = decryptIfPresent(userInfo: request.content.userInfo) else { return deliver() }
        let mutable = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        mutable.title = decrypted.title
        mutable.body = decrypted.body
        mutable.threadIdentifier = decrypted.conversationId
        mutable.categoryIdentifier = NotificationCategory.conversation
        var updatedInfo = mutable.userInfo
        updatedInfo["conversationId"] = decrypted.conversationId
        updatedInfo["senderId"] = decrypted.senderId
        updatedInfo["kind"] = decrypted.kind
        mutable.userInfo = updatedInfo
        lock.withLock { content = mutable }

        // A task's notification keeps the app's icon: it has no picture of its own.
        guard let assistant = SharedAssistants.load()?.assistants.first(where: { $0.id == decrypted.conversationId })
        else { return deliver() }
        // The picture shows only once the system has been told of the message (Apple, "Implementing communication
        // notifications").
        let message = AssistantDonation.incoming(from: assistant, as: decrypted.title)
        message.donate { [self] _ in
            if let intent = message.intent as? INSendMessageIntent, let pictured = try? mutable.updating(from: intent) {
                lock.withLock { content = pictured }
            }
            deliver()
        }
    }

    override func serviceExtensionTimeWillExpire() {
        deliver()
    }

    private func deliver() {
        let pending: ((UNNotificationContent) -> Void, UNNotificationContent)? = lock.withLock {
            guard let contentHandler, let content else { return nil }
            self.contentHandler = nil
            self.content = nil
            return (contentHandler, content)
        }
        if let (handler, content) = pending {
            handler(content)
        }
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
