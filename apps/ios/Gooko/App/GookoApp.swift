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
            .task(id: scenePhase) {
                if scenePhase == .active { await MinuteClock.shared.run() }
            }
            .onOpenURL { url in
                appState.handleDeepLink(url)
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
}
