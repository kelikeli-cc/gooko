import SwiftUI

@main
struct GookoApp: App {
    @UIApplicationDelegateAdaptor(GookoAppDelegate.self) private var appDelegate
    @State private var appState = AppState()
    @State private var language = AppLanguage.shared
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            Group {
                if appState.pairing == nil {
                    PairingView(appState: appState)
                } else if appState.serverCompat != .ok {
                    OtherVersionView(appState: appState)
                } else {
                    RootTabsView(appState: appState)
                }
            }
            .environment(\.locale, language.locale)
            .onChange(of: language.resolved) { _, _ in
                appState.reloadForLanguageChange()
            }
            .onAppear {
                AppAppearance.current.apply()
                appState.bootstrap()
            }
            .onOpenURL { url in
                appState.handleDeepLink(url)
            }
            .onContinueUserActivity(HandoffActivity.type) { open($0) }
            .onContinueUserActivity("INSendMessageIntent") { open($0) }
            .onChange(of: SystemEntry.shared.route, initial: true) { _, route in
                guard let route else { return }
                SystemEntry.shared.route = nil
                appState.follow(route)
            }
            .onChange(of: scenePhase) { _, newPhase in
                if newPhase == .active {
                    appState.handleSceneActive()
                } else if newPhase == .background {
                    appState.handleSceneBackground()
                }
            }
        }
    }

    private func open(_ activity: NSUserActivity) {
        guard let id = HandoffActivity.conversationId(in: activity) else { return }
        appState.pendingDeepLinkConversationId = id
    }
}
