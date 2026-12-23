import UIKit

/// The menu a long press on the app's icon opens: a new task, then the assistants last talked with.
@MainActor
enum QuickActions {
    /// The system shows four.
    static let maxAssistants = 3
    private static let newTask = "new-task"
    private static let conversation = "conversation"
    private static let idKey = "id"

    static func items(for assistants: [SharedAssistant]) -> [UIApplicationShortcutItem] {
        let task = UIApplicationShortcutItem(
            type: newTask, localizedTitle: L10n.t("tasks.new"), localizedSubtitle: nil,
            icon: UIApplicationShortcutIcon(systemImageName: "square.and.pencil"))
        return [task]
            + assistants.prefix(maxAssistants).map {
                UIApplicationShortcutItem(
                    type: conversation, localizedTitle: $0.name, localizedSubtitle: nil,
                    icon: UIApplicationShortcutIcon(systemImageName: "bubble.left"),
                    userInfo: [idKey: $0.id as NSString])
            }
    }

    static func route(for item: UIApplicationShortcutItem) -> SystemEntry.Route? {
        switch item.type {
        case newTask: .newTask
        case conversation: (item.userInfo?[idKey] as? String).map { .conversation($0) }
        default: nil
        }
    }
}

/// SwiftUI passes its scene's events on to this; the icon's menu is told to a scene only.
final class GookoSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        if let item = options.shortcutItem { SystemEntry.shared.route = QuickActions.route(for: item) }
    }

    func windowScene(
        _ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let route = QuickActions.route(for: shortcutItem)
        SystemEntry.shared.route = route
        completionHandler(route != nil)
    }
}
