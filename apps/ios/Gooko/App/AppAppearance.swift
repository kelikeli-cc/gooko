import SwiftUI
import UIKit

/// Light, dark or the system's, kept on this phone. Applied to the windows, so UIKit and SwiftUI screens and the
/// sheets above them all follow.
enum AppAppearance: String, CaseIterable, Identifiable {
    case system, light, dark

    var id: String { rawValue }

    static let defaultsKey = "gooko.appearance"

    static var current: AppAppearance {
        AppAppearance(rawValue: UserDefaults.standard.string(forKey: defaultsKey) ?? "") ?? .system
    }

    var label: String {
        switch self {
        case .system: L10n.t("settings.appearance.system")
        case .light: L10n.t("settings.appearance.light")
        case .dark: L10n.t("settings.appearance.dark")
        }
    }

    private var style: UIUserInterfaceStyle {
        switch self {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
    }

    @MainActor
    func apply() {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for window in scene.windows { window.overrideUserInterfaceStyle = style }
        }
    }
}
