import Foundation
import Observation

/// Where the system asks the app to go: Siri and Shortcuts. Kept until the interface takes it, as the
/// ask may come before there is one (a cold launch).
@MainActor
@Observable
final class SystemEntry {
    enum Route: Equatable {
        case conversation(String)
        case newTask
        /// Something was put in the inbox (`AddToMessageIntent`, `NotificationReply`).
        case shared
    }

    static let shared = SystemEntry()

    var route: Route?
}

extension AppState {
    func follow(_ route: SystemEntry.Route) {
        switch route {
        case .conversation(let id): pendingDeepLinkConversationId = id
        case .newTask: pendingNewTask = true
        case .shared: collectShares()
        }
    }
}
