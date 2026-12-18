import UIKit

/// Quiet 3x3 pixel breathing matrix matching Desktop `TurnProcess` (`PIXEL_DELAYS`), replacing the heavy UIKit spinner.
final class ChatThinkingMarkView: UIView {
    private static let delays: [CFTimeInterval] = [0, 0.12, 0.24, 0.12, 0.24, 0.36, 0.24, 0.36, 0.48]
    private static let pixelSize: CGFloat = 2.5
    private static let pixelGap: CGFloat = 1.5
    private static let gridSide: CGFloat = pixelSize * 3 + pixelGap * 2  // 10.5pt

    private var pixels: [CALayer] = []
    private(set) var isAnimating = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        for _ in 0..<9 {
            let dot = CALayer()
            dot.cornerRadius = 0.75
            dot.opacity = 0.85
            layer.addSublayer(dot)
            pixels.append(dot)
        }
        updateColors()
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: ChatThinkingMarkView, _) in
            self.updateColors()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        let originX = (bounds.width - Self.gridSide) / 2
        let originY = (bounds.height - Self.gridSide) / 2
        let stride = Self.pixelSize + Self.pixelGap
        for (index, dot) in pixels.enumerated() {
            let row = index / 3
            let col = index % 3
            dot.frame = CGRect(
                x: originX + CGFloat(col) * stride,
                y: originY + CGFloat(row) * stride,
                width: Self.pixelSize,
                height: Self.pixelSize
            )
        }
    }

    private func updateColors() {
        let color = UIColor.secondaryLabel.resolvedColor(with: traitCollection).cgColor
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for dot in pixels {
            dot.backgroundColor = color
        }
        CATransaction.commit()
    }

    func startAnimating() {
        guard !isAnimating else { return }
        isAnimating = true
        guard !UIAccessibility.isReduceMotionEnabled else {
            for dot in pixels { dot.opacity = 0.7 }
            return
        }
        let now = CACurrentMediaTime()
        for (index, dot) in pixels.enumerated() {
            let anim = CABasicAnimation(keyPath: "opacity")
            anim.fromValue = 1.0
            anim.toValue = 0.2
            anim.duration = 0.75
            anim.autoreverses = true
            anim.repeatCount = .infinity
            anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            anim.beginTime = now + Self.delays[index]
            anim.isRemovedOnCompletion = false
            dot.add(anim, forKey: "gooko.pulse")
        }
    }

    func stopAnimating() {
        guard isAnimating else { return }
        isAnimating = false
        for dot in pixels {
            dot.removeAnimation(forKey: "gooko.pulse")
            dot.opacity = 0.85
        }
    }
}
