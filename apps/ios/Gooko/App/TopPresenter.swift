import UIKit

extension UIViewController {
    /// What lies over everything else in the app, for a view that has no controller of its own to present from.
    static var topMost: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.keyWindow?.topPresenter
    }
}
