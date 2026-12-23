import Foundation
import Intents

/// The conversation on screen, offered to the person's other devices (Handoff): their Mac's Dock shows Gooko, and
/// opens it there. The draft is there too, as drafts sync by themselves. It names the conversation by id alone, and
/// stays out of Spotlight and Siri's suggestions.
@MainActor
final class HandoffActivity {
    /// The desktop app's `handoffActivity` (apps/desktop/electron/identity.json; scripts/guard.mjs keeps the two equal).
    nonisolated static let type = "com.yikzero.gooko.conversation"
    private static let idKey = "conversationId"

    private(set) var current: NSUserActivity?

    func show(_ conversationId: String?) {
        guard Self.conversationId(in: current) != conversationId else { return }
        current?.invalidate()
        current = conversationId.map { Self.activity(for: $0) }
        current?.becomeCurrent()
    }

    private static func activity(for conversationId: String) -> NSUserActivity {
        let activity = NSUserActivity(activityType: type)
        activity.userInfo = [idKey: conversationId]
        activity.requiredUserInfoKeys = [idKey]
        activity.isEligibleForHandoff = true
        activity.isEligibleForSearch = false
        activity.isEligibleForPrediction = false
        activity.isEligibleForPublicIndexing = false
        return activity
    }

    /// The conversation an activity from the system is about: one handed off, or an assistant the system suggested
    /// outside the share sheet (`AssistantDonation`).
    static func conversationId(in activity: NSUserActivity?) -> String? {
        let id =
            activity?.userInfo?[idKey] as? String
            ?? (activity?.interaction?.intent as? INSendMessageIntent)?.conversationIdentifier
        guard let id, !id.isEmpty, id.utf8.count <= 200 else { return nil }
        return id
    }
}
