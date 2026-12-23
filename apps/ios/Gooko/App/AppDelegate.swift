import Foundation
import Security
import UIKit
@preconcurrency import UserNotifications

/// Bridges synchronous UIApplicationDelegate / UNUserNotificationCenterDelegate callbacks
/// into `AppState`, buffering cold-launch taps and early APNs tokens until `AppState.bootstrap()` attaches.
@MainActor
public final class PushBridge {
    public static let shared = PushBridge()

    public private(set) var latestDeviceTokenHex: String?
    public private(set) var lastRegistrationError: String?
    public private(set) var pendingConversationId: String?

    public var onTokenUpdated: (@MainActor (String) -> Void)?
    public var onRegistrationError: (@MainActor (String) -> Void)?
    public var onOpenConversation: (@MainActor (String) -> Void)?
    public var isViewingConversation: (@MainActor (String) -> Bool)?

    private init() {}

    public func didRegisterDeviceToken(_ tokenHex: String) {
        latestDeviceTokenHex = tokenHex
        lastRegistrationError = nil
        onTokenUpdated?(tokenHex)
    }

    public func didFailToRegister(_ message: String) {
        lastRegistrationError = message
        onRegistrationError?(message)
    }

    public func didTapNotification(conversationId: String) {
        if let onOpenConversation {
            onOpenConversation(conversationId)
        } else {
            pendingConversationId = conversationId
        }
    }

    @discardableResult
    public func consumePendingConversationId() -> String? {
        let id = pendingConversationId
        pendingConversationId = nil
        return id
    }

    /// Extracts `conversationId` from decrypted userInfo, or fallback-decrypts `enc` using a pre-loaded key record.
    nonisolated public static func resolveConversationId(
        from userInfo: [AnyHashable: Any],
        record: PushKeyRecord?
    ) -> String? {
        if let id = userInfo["conversationId"] as? String, !id.isEmpty {
            return id
        }
        guard let record, let enc = userInfo["enc"] as? String, !enc.isEmpty else { return nil }
        let kv: Int
        if let intVal = userInfo["kv"] as? Int {
            kv = intVal
        } else if let numVal = userInfo["kv"] as? NSNumber {
            kv = numVal.intValue
        } else {
            return nil
        }
        guard let payload = try? PushCrypto.decrypt(encBase64: enc, kv: kv, record: record) else {
            return nil
        }
        return payload.conversationId
    }

    /// Extracts `conversationId` from decrypted userInfo, or fallback-decrypts `enc` if the notification
    /// arrived Before First Unlock and the user tapped it after unlocking.
    nonisolated public static func resolveConversationId(
        from userInfo: [AnyHashable: Any],
        keyStore: any PushKeyStorage = KeychainPushKeyStore()
    ) -> String? {
        if let id = userInfo["conversationId"] as? String, !id.isEmpty {
            return id
        }
        let record = try? keyStore.load()
        return resolveConversationId(from: userInfo, record: record)
    }
}

/// Installed via `@UIApplicationDelegateAdaptor` so `UNUserNotificationCenter.current().delegate`
/// is assigned synchronously during `didFinishLaunchingWithOptions` before cold-launch taps fire.
public final class GookoAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    public func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    public func application(
        _ application: UIApplication, configurationForConnecting session: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = GookoSceneDelegate.self
        return configuration
    }

    public func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in
            PushBridge.shared.didRegisterDeviceToken(hex)
        }
    }

    public func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        let message = error.localizedDescription
        Task { @MainActor in
            PushBridge.shared.didFailToRegister(message)
        }
    }

    /// Handles encrypted silent background pushes (`apns-push-type: background`) sent after another device marks
    /// a conversation read, clearing stale lock-screen notifications and syncing the absolute app badge count.
    public func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any]
    ) async -> UIBackgroundFetchResult {
        guard let syncB64 = userInfo["sync"] as? String, !syncB64.isEmpty else { return .noData }
        let kv: Int
        if let intVal = userInfo["kv"] as? Int {
            kv = intVal
        } else if let numVal = userInfo["kv"] as? NSNumber {
            kv = numVal.intValue
        } else {
            return .noData
        }

        let keyStore = KeychainPushKeyStore()
        let record: PushKeyRecord
        do {
            guard let loaded = try keyStore.load() else { return .noData }
            record = loaded
        } catch PushKeyStoreError.unexpectedStatus(errSecInteractionNotAllowed) {
            // Device is locked Before First Unlock; avoid returning .failed so iOS does not throttle background wakes.
            return .noData
        } catch {
            return .failed
        }
        guard let sync = try? PushCrypto.decryptSync(syncBase64: syncB64, kv: kv, record: record) else {
            return .failed
        }

        let center = UNUserNotificationCenter.current()
        let cutoffDate = sync.sentAt.map { Date(timeIntervalSince1970: $0 / 1000.0).addingTimeInterval(5) }
        let delivered = await center.deliveredNotifications()
        let hasNewerDelivered = cutoffDate.map { cutoff in delivered.contains { $0.date > cutoff } } ?? false

        if application.applicationState != .active && !hasNewerDelivered {
            try? await center.setBadgeCount(max(0, sync.badge))
        }

        let clearSet = Set(sync.clearConversationIds)
        if !clearSet.isEmpty {
            let ids = delivered.compactMap { item -> String? in
                if let cutoffDate, item.date > cutoffDate {
                    return nil
                }
                let content = item.request.content
                if clearSet.contains(content.threadIdentifier) {
                    return item.request.identifier
                }
                if let convId = PushBridge.resolveConversationId(from: content.userInfo, record: record),
                    clearSet.contains(convId)
                {
                    return item.request.identifier
                }
                return nil
            }
            if !ids.isEmpty {
                center.removeDeliveredNotifications(withIdentifiers: ids)
            }
        }
        return .newData
    }

    nonisolated public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let conversationId = PushBridge.resolveConversationId(from: notification.request.content.userInfo)
        let suppress = await MainActor.run { () -> Bool in
            guard UIApplication.shared.applicationState == .active, let conversationId else { return false }
            return PushBridge.shared.isViewingConversation?(conversationId) == true
        }
        return suppress ? [] : [.banner, .list, .sound, .badge]
    }

    nonisolated public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let conversationId = PushBridge.resolveConversationId(from: response.notification.request.content.userInfo)
        if let conversationId {
            await MainActor.run {
                PushBridge.shared.didTapNotification(conversationId: conversationId)
            }
        }
    }
}
