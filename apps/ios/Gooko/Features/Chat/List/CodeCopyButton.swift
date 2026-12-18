import UIKit

/// Code block copy button with two independent right-aligned states ("Copy" and "Copied") that swap via quick
/// out-then-in fade + scale, so neither icon ever shifts horizontally or overlaps the other.
final class CodeCopyButton: UIControl {
    private let container = UIView()
    private let idleView = UIStackView()
    private let copiedView = UIStackView()
    private let idleLabel = UILabel()
    private let copiedLabel = UILabel()
    private var copied = false

    private static let symbolConfig = UIImage.SymbolConfiguration(pointSize: 10.5, weight: .medium)

    override init(frame: CGRect) {
        super.init(frame: frame)
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityLabel = L10n.t("chat.a11y.copyCode")

        container.isUserInteractionEnabled = false
        container.translatesAutoresizingMaskIntoConstraints = false
        addSubview(container)

        Self.configureRow(
            idleView, label: idleLabel, symbol: "doc.on.doc", text: L10n.t("common.copy"), color: .secondaryLabel)
        Self.configureRow(
            copiedView, label: copiedLabel, symbol: "checkmark", text: L10n.t("common.copied"), color: .label)
        copiedView.alpha = 0
        copiedView.transform = CGAffineTransform(scaleX: 0.9, y: 0.9)

        container.addSubview(idleView)
        container.addSubview(copiedView)

        NSLayoutConstraint.activate([
            container.leadingAnchor.constraint(equalTo: leadingAnchor),
            container.trailingAnchor.constraint(equalTo: trailingAnchor),
            container.topAnchor.constraint(equalTo: topAnchor),
            container.bottomAnchor.constraint(equalTo: bottomAnchor),

            idleView.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -4),
            idleView.centerYAnchor.constraint(equalTo: container.centerYAnchor),

            copiedView.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -4),
            copiedView.centerYAnchor.constraint(equalTo: container.centerYAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let idleSize = idleView.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
        let copiedSize = copiedView.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
        let width = max(64, ceil(max(idleSize.width, copiedSize.width)) + 12)
        let height = max(size.height, ceil(max(idleSize.height, copiedSize.height)) + 8)
        return CGSize(width: width, height: height)
    }

    private static func configureRow(_ stack: UIStackView, label: UILabel, symbol: String, text: String, color: UIColor)
    {
        stack.axis = .horizontal
        stack.alignment = .center
        stack.spacing = 4
        stack.isUserInteractionEnabled = false
        stack.translatesAutoresizingMaskIntoConstraints = false

        let icon = UIImageView(image: UIImage(systemName: symbol, withConfiguration: symbolConfig))
        icon.contentMode = .scaleAspectFit
        icon.tintColor = color
        icon.translatesAutoresizingMaskIntoConstraints = false
        icon.widthAnchor.constraint(equalToConstant: 12).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 12).isActive = true

        label.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(
            for: .systemFont(ofSize: 12, weight: .medium), maximumPointSize: 19)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = color
        label.text = text

        stack.addArrangedSubview(icon)
        stack.addArrangedSubview(label)
    }

    override var isHighlighted: Bool {
        didSet {
            UIView.animate(withDuration: 0.1, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
                self.container.alpha = self.isHighlighted ? 0.45 : 1
                self.container.transform = self.isHighlighted ? CGAffineTransform(scaleX: 0.94, y: 0.94) : .identity
            }
        }
    }

    func setCopied(_ copied: Bool, animated: Bool) {
        idleLabel.text = L10n.t("common.copy")
        copiedLabel.text = L10n.t("common.copied")
        accessibilityLabel = copied ? L10n.t("common.copied") : L10n.t("chat.a11y.copyCode")
        guard copied != self.copied else { return }
        self.copied = copied
        let outgoing = copied ? idleView : copiedView
        let incoming = copied ? copiedView : idleView

        if !animated {
            outgoing.layer.removeAllAnimations()
            incoming.layer.removeAllAnimations()
            outgoing.alpha = 0
            outgoing.transform = CGAffineTransform(scaleX: 0.9, y: 0.9)
            incoming.alpha = 1
            incoming.transform = .identity
            return
        }

        // Quick fade-out first, then crisp pop-in so the two icons never overlap or slide sideways.
        UIView.animate(
            withDuration: 0.09, delay: 0, options: [.curveEaseIn, .beginFromCurrentState, .allowUserInteraction]
        ) {
            outgoing.alpha = 0
            outgoing.transform = CGAffineTransform(scaleX: 0.88, y: 0.88)
        }
        incoming.transform = CGAffineTransform(scaleX: 0.88, y: 0.88)
        UIView.animate(
            withDuration: 0.2,
            delay: 0.08,
            usingSpringWithDamping: 0.82,
            initialSpringVelocity: 0.4,
            options: [.beginFromCurrentState, .allowUserInteraction]
        ) {
            incoming.alpha = 1
            incoming.transform = .identity
        }
    }
}
