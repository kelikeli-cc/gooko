import UIKit

/// A tap on the conversation puts the keyboard away; the tap still reaches rows, links and pictures.
final class KeyboardDismissTap: UITapGestureRecognizer {
    init() {
        super.init(target: nil, action: nil)
        addTarget(self, action: #selector(fire))
        cancelsTouchesInView = false
    }

    @objc private func fire() {
        view?.window?.endEditing(true)
    }
}
