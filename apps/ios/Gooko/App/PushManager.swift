import Foundation
import Observation
import UIKit
@preconcurrency import UserNotifications

/// Coordinates APNs permission, key management, and `register_push` reconciliation with the Gooko host.
@MainActor
@Observable
public final class PushManager {
    /// Localized fallback body matching `aps.alert.loc-key` when decryption is skipped or fails.
    public static var fallbackBody: String { L10n.t("push.fallback.body") }

    public private(set) var authorizationStatus: UNAuthorizationStatus = .notDetermined
    public private(set) var environment: PushEnvironment?
    public private(set) var deviceTokenHex: String?
    public private(set) var serverStatus: ClientPushStatus?
    public private(set) var hostPush: HostPushInfo?
    public private(set) var isRegistering = false
    public private(set) var lastError: String?

    @ObservationIgnored public let keyStore: any PushKeyStorage
    @ObservationIgnored private let hostBundleID: String
    @ObservationIgnored private var pendingReconcile = false

    public init(
        keyStore: any PushKeyStorage = KeychainPushKeyStore(),
        environment: PushEnvironment? = PushEnvironmentDetector.detect(),
        hostBundleID: String = AppIdentity.hostBundleID
    ) {
        self.keyStore = keyStore
        self.environment = environment
        self.hostBundleID = hostBundleID
    }

    public var isEntitled: Bool { environment != nil }

    public var isAuthorized: Bool {
        switch authorizationStatus {
        case .authorized, .provisional, .ephemeral: true
        default: false
        }
    }

    public var hostSupportsDirectForThisApp: Bool {
        guard let hostPush, hostPush.modes.contains("direct") else { return false }
        guard let topics = hostPush.directTopics, !topics.isEmpty else { return true }
        return topics.contains(hostBundleID)
    }

    public var isActiveOnHost: Bool {
        serverStatus?.status == "active"
    }

    public func updateDeviceToken(_ tokenHex: String) {
        deviceTokenHex = tokenHex
        lastError = nil
    }

    public func recordRegistrationError(_ message: String) {
        lastError = message
    }

    public func updateHostPushFromConfig(_ pushConfig: JSONValue) {
        let modes = (pushConfig["modes"]?.arrayValue ?? []).compactMap(\.stringValue)
        let topic = pushConfig["defaultTopic"]?.stringValue
        let topics: [String]? = (topic != nil && !topic!.isEmpty) ? [topic!] : nil
        hostPush = HostPushInfo(modes: modes, directTopics: topics, relayUrl: hostPush?.relayUrl)
    }

    public func refreshAuthorizationStatus() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        authorizationStatus = settings.authorizationStatus
        if isAuthorized && isEntitled && deviceTokenHex == nil {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    @discardableResult
    public func requestPermissionAndRegister() async -> Bool {
        guard isEntitled else { return false }
        do {
            let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [
                .alert, .sound, .badge,
            ])
            await refreshAuthorizationStatus()
            if granted {
                UIApplication.shared.registerForRemoteNotifications()
            }
            return granted
        } catch {
            lastError = error.localizedDescription
            return false
        }
    }

    public func reconcile(
        deviceId: String,
        hostPush: HostPushInfo?,
        selfPush: ClientPushStatus?,
        sendRegister: ([String: JSONValue]) async throws -> JSONValue?
    ) async {
        self.hostPush = hostPush
        self.serverStatus = selfPush
        await refreshAuthorizationStatus()

        if isRegistering {
            pendingReconcile = true
            return
        }

        isRegistering = true
        defer { isRegistering = false }

        repeat {
            pendingReconcile = false
            await reconcileOnce(deviceId: deviceId, sendRegister: sendRegister)
        } while pendingReconcile
    }

    private func reconcileOnce(
        deviceId: String,
        sendRegister: ([String: JSONValue]) async throws -> JSONValue?
    ) async {
        guard isEntitled,
            isAuthorized,
            hostSupportsDirectForThisApp,
            let env = environment,
            let tokenHex = deviceTokenHex,
            !tokenHex.isEmpty
        else {
            return
        }

        let currentServerStatus = serverStatus
        let tokenDigest = PushCrypto.tokenHash(tokenHex)
        let loadedRecord: PushKeyRecord?
        do {
            loadedRecord = try keyStore.load()
        } catch {
            lastError = error.localizedDescription
            return
        }
        let existing = loadedRecord.flatMap { $0.deviceId == deviceId ? $0 : nil }

        let serverNeedsRefresh =
            currentServerStatus == nil
            || currentServerStatus?.status != "active"
            || currentServerStatus?.tokenHash != tokenDigest
            || (existing != nil && currentServerStatus?.keyVersion != existing?.current.kv)
        let localChanged =
            existing == nil
            || existing?.lastTokenHash != tokenDigest
            || existing?.lastEnvironment != env.rawValue
            || existing?.lastTopic != hostBundleID

        guard serverNeedsRefresh || localChanged else { return }

        var record: PushKeyRecord
        if let existing {
            let shouldRotate =
                currentServerStatus?.status == "refresh_required"
                && (currentServerStatus?.keyVersion == nil || existing.current.kv <= currentServerStatus!.keyVersion!)
            if shouldRotate {
                record = existing.rotated(newKeyData: PushCrypto.generateKey())
            } else {
                record = existing
            }
        } else {
            let keyData = PushCrypto.generateKey()
            record = PushKeyRecord(
                deviceId: deviceId,
                current: PushKeySlot(kv: 1, keyBase64: keyData.base64EncodedString())
            )
        }

        // Persist key before calling register_push so the NSE can decrypt immediately once the host accepts.
        do {
            try keyStore.save(record)
        } catch {
            lastError = error.localizedDescription
            return
        }

        let params: [String: JSONValue] = [
            "mode": .string("direct"),
            "environment": .string(env.rawValue),
            "token": .string(tokenHex),
            "topic": .string(hostBundleID),
            "pushKeyBase64": .string(record.current.keyBase64),
            "keyVersion": .number(Double(record.current.kv)),
        ]

        do {
            let result = try await sendRegister(params)
            record.lastTokenHash = tokenDigest
            record.lastMode = "direct"
            record.lastTopic = hostBundleID
            record.lastEnvironment = env.rawValue
            try? keyStore.save(record)

            let statusNode = result?["push"] ?? result
            if let statusNode,
                let data = try? JSONEncoder().encode(statusNode),
                let decoded = try? JSONDecoder().decode(ClientPushStatus.self, from: data)
            {
                serverStatus = decoded
            } else {
                serverStatus = ClientPushStatus(
                    status: "active", mode: "direct", keyVersion: record.current.kv, tokenHash: tokenDigest)
            }
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func clearLocalState() {
        try? keyStore.delete()
        serverStatus = nil
        hostPush = nil
        lastError = nil
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        Task {
            try? await UNUserNotificationCenter.current().setBadgeCount(0)
        }
    }

    public func syncBadge(unreadCount: Int) {
        let clamped = max(0, unreadCount)
        Task { [weak self] in
            guard let self else { return }
            if self.authorizationStatus == .notDetermined {
                let settings = await UNUserNotificationCenter.current().notificationSettings()
                self.authorizationStatus = settings.authorizationStatus
            }
            guard self.isAuthorized else { return }
            try? await UNUserNotificationCenter.current().setBadgeCount(clamped)
        }
    }

    public func clearDeliveredNotifications(for conversationId: String) {
        let center = UNUserNotificationCenter.current()
        let store = keyStore
        center.getDeliveredNotifications { notifications in
            // Needed only for one that is still encrypted.
            lazy var record = try? store.load()
            let ids = notifications.compactMap { item -> String? in
                let content = item.request.content
                if content.threadIdentifier == conversationId {
                    return item.request.identifier
                }
                if PushBridge.resolveConversationId(from: content.userInfo, record: record) == conversationId {
                    return item.request.identifier
                }
                return nil
            }
            guard !ids.isEmpty else { return }
            center.removeDeliveredNotifications(withIdentifiers: ids)
        }
    }
}
