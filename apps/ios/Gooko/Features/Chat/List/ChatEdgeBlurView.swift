import CoreGraphics
import QuartzCore
import UIKit

/// Telegram-style progressive edge blur for the top navigation/status region and bottom composer region:
/// 1. A tint-stripped `UIVisualEffectView` backdrop driven by Core Animation's hardware `variableBlur` filter
///    (`inputRadius` + cosine-eased alpha `inputMaskImage` + `inputNormalizeEdges: true`), so blur radius melts
///    smoothly from `maxRadius` down to `0pt` with zero double-vision ghosting and zero material color wash.
/// 2. A pure-achromatic (zero hue cast) multi-stop eased scrim gradient above the blur so status bar glyphs and
///    floating Liquid Glass controls remain crisp while blurred messages glide visibly underneath.
///
/// Automatically falls back to the smooth scrim alone when `Reduce Transparency` is enabled or if a future OS
/// changes the runtime `CAFilter` backdrop implementation.
@MainActor
final class ChatEdgeBlurView: UIView {
    enum Edge: Hashable {
        case top
        case bottom
    }

    private struct MaskCacheKey: Hashable {
        let edge: Edge
        let heightPx: Int
        let solidEndPx: Int
    }

    private static let backdropClassNameSubstring = "Backdrop"
    /// Light neutral achromatic stops (R == G == B, zero hue cast) along a fast ease-out curve.
    static let darkScrimAlphas: [CGFloat] = [0.56, 0.48, 0.36, 0.24, 0.14, 0.06, 0.02, 0.0]
    static let lightScrimAlphas: [CGFloat] = [0.68, 0.58, 0.44, 0.30, 0.17, 0.08, 0.02, 0.0]

    private let edge: Edge
    private let effectView: UIVisualEffectView
    private let scrimLayer = CAGradientLayer()
    private var lastMaskKey: MaskCacheKey?
    private var cachedMask: CGImage?

    /// Length (in points) over which the progressive blur and scrim dissolve completely to clear inside the canvas.
    var fadeLength: CGFloat = 14 {
        didSet {
            if abs(oldValue - fadeLength) > 0.5 { setNeedsLayout() }
        }
    }

    /// Subtle maximum Gaussian blur radius (in points) at the outer screen edge.
    var maxBlurRadius: CGFloat {
        edge == .top ? 6.5 : 7.0
    }

    /// Exposed for tests/diagnostics: true once `variableBlur` was successfully installed on the backdrop layer.
    private(set) var isVariableBlurActive = false

    init(edge: Edge) {
        self.edge = edge
        self.effectView = UIVisualEffectView(effect: UIBlurEffect(style: .regular))
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        backgroundColor = .clear

        effectView.isUserInteractionEnabled = false
        effectView.backgroundColor = .clear
        addSubview(effectView)

        scrimLayer.actions = [
            "bounds": NSNull(),
            "position": NSNull(),
            "colors": NSNull(),
            "locations": NSNull(),
        ]
        layer.addSublayer(scrimLayer)

        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (self: Self, _) in
            self.updateScrimColors()
            self.applyVariableBlur(force: true)
        }
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(reapplyBlurEffect),
            name: UIAccessibility.reduceTransparencyStatusDidChangeNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(reapplyBlurEffect),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
        updateScrimColors()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    @objc private func reapplyBlurEffect() {
        updateScrimColors()
        applyVariableBlur(force: true)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil {
            updateScrimColors()
            applyVariableBlur(force: true)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        effectView.frame = bounds
        scrimLayer.frame = bounds
        updateScrimGeometry()
        applyVariableBlur(force: false)
    }

    // MARK: - Neutral Scrim

    private func updateScrimColors() {
        let isDark = traitCollection.userInterfaceStyle == .dark
        let reduceTransparency = UIAccessibility.isReduceTransparencyEnabled
        let baseWhite: CGFloat = isDark ? 0.067 : 1.0
        let alphas: [CGFloat]
        if reduceTransparency {
            alphas =
                isDark
                ? [0.96, 0.94, 0.88, 0.72, 0.48, 0.24, 0.08, 0.0]
                : [0.98, 0.96, 0.90, 0.75, 0.50, 0.25, 0.08, 0.0]
        } else {
            alphas = isDark ? Self.darkScrimAlphas : Self.lightScrimAlphas
        }
        scrimLayer.colors = alphas.map { UIColor(white: baseWhite, alpha: $0).cgColor }
        effectView.isHidden = reduceTransparency
    }

    private func updateScrimGeometry() {
        scrimLayer.startPoint = CGPoint(x: 0.5, y: edge == .top ? 0 : 1)
        scrimLayer.endPoint = CGPoint(x: 0.5, y: edge == .top ? 1 : 0)

        let totalHeight = bounds.height
        guard totalHeight > 1 else {
            scrimLayer.locations = [0, 0.14, 0.28, 0.44, 0.60, 0.76, 0.90, 1.0]
            return
        }
        // Start easing out high in the bar zone so the scrim barely touches the reading area below/above chrome.
        let barHeight = max(0, totalHeight - fadeLength)
        let rampStart = (barHeight * 0.32) / totalHeight
        let span = max(0.01, 1.0 - rampStart)
        let fractions: [CGFloat] = [0.0, 0.16, 0.34, 0.52, 0.70, 0.84, 0.94, 1.0]
        scrimLayer.locations = fractions.enumerated().map { idx, t in
            let loc = idx == 0 ? 0.0 : min(1.0, rampStart + span * t)
            return NSNumber(value: Double(loc))
        }
    }

    // MARK: - Progressive Variable Blur (Telegram-style backdrop filter)

    private func applyVariableBlur(force: Bool) {
        guard !UIAccessibility.isReduceTransparencyEnabled else {
            isVariableBlurActive = false
            return
        }
        guard bounds.height > 1 else { return }

        // Strip UIVisualEffectView's built-in tint/color-wash subviews so only the pure optical backdrop remains.
        var backdropLayer: CALayer?
        for subview in effectView.subviews {
            let layerName = String(describing: type(of: subview.layer))
            if layerName.contains(Self.backdropClassNameSubstring) {
                subview.isHidden = false
                subview.alpha = 1
                backdropLayer = subview.layer
            } else {
                // Hides `_UIVisualEffectSubview` tint/vibrancy overlays that introduce gray/hue casts.
                subview.isHidden = true
                subview.alpha = 0
            }
        }
        guard let backdropLayer else {
            isVariableBlurActive = false
            return
        }

        let heightPx = max(16, min(256, Int(bounds.height.rounded())))
        let barHeight = max(0, bounds.height - fadeLength)
        // Hold full blur only in the outer ~38% of the bar zone, then ease smoothly to 0 so adjacent message lines stay crisp.
        let solidFraction = bounds.height > 0 ? max(0, min(0.80, (barHeight * 0.38) / bounds.height)) : 0
        let solidEndPx = Int((CGFloat(heightPx) * solidFraction).rounded())
        let key = MaskCacheKey(edge: edge, heightPx: heightPx, solidEndPx: solidEndPx)

        if !force, key == lastMaskKey, isVariableBlurActive, (backdropLayer.filters?.count ?? 0) == 1 {
            return
        }

        let maskImage: CGImage?
        if key == lastMaskKey, let existing = cachedMask {
            maskImage = existing
        } else {
            maskImage = Self.makeVariableBlurMask(edge: edge, height: heightPx, solidEnd: solidEndPx)
            lastMaskKey = key
            cachedMask = maskImage
        }

        guard let maskImage, let filter = Self.makeVariableBlurFilter(radius: maxBlurRadius, mask: maskImage) else {
            // Graceful degradation: hide the unconfigured material blur so we never fall back to a flat solid slab.
            effectView.isHidden = true
            isVariableBlurActive = false
            return
        }

        effectView.isHidden = false
        backdropLayer.filters = [filter]
        backdropLayer.setValue(0.5, forKey: "scale")
        backdropLayer.masksToBounds = false
        isVariableBlurActive = true
    }

    /// Generates a 1×H RGBA `CGImage` whose alpha channel controls per-row blur radius (255 = full blur, 0 = sharp).
    /// Row 0 is the top of the view, row `height - 1` is the bottom.
    nonisolated static func makeVariableBlurMask(edge: Edge, height: Int, solidEnd: Int) -> CGImage? {
        guard height > 1 else { return nil }
        let clampedSolid = max(0, min(height - 2, solidEnd))
        let fadeSpan = max(1, height - 1 - clampedSolid)
        var bytes = [UInt8](repeating: 0, count: height * 4)

        for row in 0..<height {
            let distanceFromEdge = edge == .top ? row : (height - 1 - row)
            let alpha: UInt8
            if distanceFromEdge <= clampedSolid {
                alpha = 255
            } else {
                let t = Double(distanceFromEdge - clampedSolid) / Double(fadeSpan)
                // Cosine ease-out raised slightly so blur clears promptly right past the floating chrome.
                let cosine = 0.5 * (1.0 + cos(Double.pi * min(1.0, max(0.0, t))))
                let eased = pow(cosine, 1.35)
                alpha = UInt8(max(0, min(255, Int((eased * 255.0).rounded()))))
            }
            // Premultiplied RGBA with RGB = 0; `variableBlur` samples the alpha channel.
            bytes[row * 4 + 3] = alpha
        }

        let data = Data(bytes)
        guard let provider = CGDataProvider(data: data as CFData) else { return nil }
        return CGImage(
            width: 1,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
            provider: provider,
            decode: nil,
            shouldInterpolate: true,
            intent: .defaultIntent
        )
    }

    private static func makeVariableBlurFilter(radius: CGFloat, mask: CGImage) -> NSObject? {
        guard let filterClass = NSClassFromString("CAFilter") as? NSObject.Type else { return nil }
        let selector = Selector(("filterWithName:"))
        guard filterClass.responds(to: selector),
            let filter = filterClass.perform(selector, with: "variableBlur")?.takeUnretainedValue() as? NSObject
        else {
            return nil
        }
        filter.setValue(radius, forKey: "inputRadius")
        filter.setValue(mask, forKey: "inputMaskImage")
        filter.setValue(true, forKey: "inputNormalizeEdges")
        return filter
    }
}
