import UIKit

/// "Long image" in the corner of a picture cut to its top (`FilePreviewRules.isTall`): there is more of it to open.
final class ChatLongImageBadge: UILabel {
    private static let padding = UIEdgeInsets(top: 2, left: 6, bottom: 2, right: 6)

    override init(frame: CGRect) {
        super.init(frame: frame)
        text = L10n.t("media.longImage")
        font = .preferredFont(forTextStyle: .caption2)
        adjustsFontForContentSizeCategory = true
        textColor = .white
        backgroundColor = UIColor.black.withAlphaComponent(0.5)
        layer.cornerRadius = 5
        layer.cornerCurve = .continuous
        clipsToBounds = true
        isHidden = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override var intrinsicContentSize: CGSize {
        let size = super.intrinsicContentSize
        return CGSize(
            width: size.width + Self.padding.left + Self.padding.right,
            height: size.height + Self.padding.top + Self.padding.bottom)
    }

    override func drawText(in rect: CGRect) {
        super.drawText(in: rect.inset(by: Self.padding))
    }

    /// Puts it in the bottom trailing corner of `bounds`.
    func place(in bounds: CGRect) {
        let size = intrinsicContentSize
        frame = CGRect(
            x: bounds.maxX - size.width - 6, y: bounds.maxY - size.height - 6, width: size.width, height: size.height)
    }
}
