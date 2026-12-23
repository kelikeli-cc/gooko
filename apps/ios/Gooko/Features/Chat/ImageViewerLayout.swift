import UIKit

/// Where a picture rests on a page of the full-screen viewer: whole and in the middle, or, for a tall one, as wide as
/// the page and starting below the buttons, to be read by scrolling.
struct ImageViewerLayout {
    /// Wide enough on a phone held sideways, where a line across the whole page is hard to follow.
    private static let maxReadingWidth: CGFloat = 560
    /// The height the buttons take under the status bar, and the counter over the home indicator.
    private static let chrome: CGFloat = 56

    let page: CGSize
    let safeArea: UIEdgeInsets
    let isTall: Bool

    /// The size of `image` at rest. A tall picture's preview is only its top, so its own shape counts, not the whole one's.
    func size(of image: CGSize) -> CGSize {
        guard image.width > 0, image.height > 0, page.width > 0, page.height > 0 else { return page }
        let scale =
            isTall
            ? min(page.width, Self.maxReadingWidth) / image.width
            : min(page.width / image.width, page.height / image.height)
        return CGSize(width: image.width * scale, height: image.height * scale)
    }

    /// Free space around a tall picture, so the buttons cover neither its first line nor its last.
    var insets: UIEdgeInsets {
        guard isTall else { return .zero }
        return UIEdgeInsets(top: safeArea.top + Self.chrome, left: 0, bottom: safeArea.bottom + Self.chrome, right: 0)
    }

    /// The place of `image` on the page when the viewer opens.
    func frame(of image: CGSize) -> CGRect {
        let size = size(of: image)
        return CGRect(
            x: (page.width - size.width) / 2, y: isTall ? insets.top : (page.height - size.height) / 2,
            width: size.width, height: size.height)
    }
}
