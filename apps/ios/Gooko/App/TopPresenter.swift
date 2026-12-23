import UIKit

extension UIViewController {
    /// What lies over this one: where the next thing to present goes.
    var topPresented: UIViewController {
        var current = self
        while let presented = current.presentedViewController, !presented.isBeingDismissed {
            current = presented
        }
        return current
    }

    /// What lies over everything else in the app's window, for a view that has no controller of its own.
    static var topMost: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        return scene?.keyWindow?.rootViewController?.topPresented
    }
}
