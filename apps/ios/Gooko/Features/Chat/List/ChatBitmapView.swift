import UIKit

/// Shows a drawable as a bitmap rendered off the main thread, with room around it for pill outlines and quote bars.
/// Tiny ones render inline (cheaper than a round trip); large ones arrive from the background, usually prefetched by
/// the list; very large ones are split into strips. Once the list says where the screen is (`visibleRect`, then
/// `updateVisibleRect` as it scrolls), only bitmaps and strips near it are drawn and kept: a long answer holds what is
/// near the screen, not all of itself.
class ChatBitmapView: UIView {
    private(set) var drawable: ChatDrawable?

    /// Bitmaps this small draw at once when not cached; a few lines too when on screen and blank meanwhile (`onScreen…`).
    private static let inlineRenderArea: CGFloat = 4_000
    private static let onScreenInlineArea: CGFloat = 40_000
    private let contentLayer = CALayer()
    private var strips: [ChatStrip] = []
    private var stripLayers: [CALayer] = []
    /// Tracks which `ChatStrip` object is currently drawn into each `stripLayers[i]`, so reused layers during
    /// streaming keep showing the previous frame until the new strip finishes rendering.
    private var renderedStripIds: [ObjectIdentifier?] = []
    private var lastVisibleRect: CGRect?
    /// Strips within this distance of the visible rect are drawn; the rest let go of their bitmaps.
    private static let stripMargin: CGFloat = 1200
    /// A whole bitmap is shown within this distance of the visible rect and let go beyond it. Let go, it usually stays in
    /// the renderer's cache, so coming back near shows it again without drawing.
    private static let margin: CGFloat = 900
    /// The drawable whose bitmap `contentLayer` shows, and the one being drawn for it.
    private var shown: ObjectIdentifier?
    private var requested: ObjectIdentifier?
    /// The drawable `strips` belong to (while streaming they stay up until a single bitmap replaces them).
    private var stripsOf: ObjectIdentifier?

    /// Where the screen is, in this view's coordinates; nil (draw everything) until the list says. Set before
    /// `setDrawable` so a reused view decides by where it is now.
    var visibleRect: CGRect? {
        get { lastVisibleRect }
        set { lastVisibleRect = newValue }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        contentLayer.contentsGravity = .topLeft
        contentLayer.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull()]
        layer.addSublayer(contentLayer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    var isStriped: Bool { !strips.isEmpty }
    /// Bytes of bitmap this view holds on to (the scroll lab checks a long answer lets go of what is off screen).
    var heldBytes: Int {
        ([contentLayer] + stripLayers).reduce(0) { sum, layer in
            guard let contents = layer.contents else { return sum }
            let image = contents as! CGImage
            return sum + image.bytesPerRow * image.height
        }
    }
    var hasRenderedContent: Bool {
        contentLayer.contents != nil || stripLayers.contains { $0.contents != nil }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        syncContentLayerFrame()
        CATransaction.commit()
    }

    private func show(_ image: CGImage?) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        removeStrips()
        syncContentLayerFrame()
        contentLayer.contents = image
        CATransaction.commit()
        shown = image == nil ? nil : drawable.map(ObjectIdentifier.init)
    }

    private func clearContent() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        removeStrips()
        contentLayer.contents = nil
        CATransaction.commit()
        shown = nil
    }

    /// Within `margin` of the screen (always, while the list has not said where the screen is).
    private func isNear(_ margin: CGFloat) -> Bool {
        guard let visible = lastVisibleRect else { return true }
        return bounds.intersects(visible.insetBy(dx: -400, dy: -margin))
    }

    private func syncContentLayerFrame() {
        let pad = drawable?.overflow ?? 0
        contentLayer.frame = CGRect(x: -pad, y: -pad, width: bounds.width + pad * 2, height: bounds.height + pad * 2)
    }

    /// - Parameter keepStale: keep showing the previous bitmap or strips until the new ones are ready (the same text
    ///   updating while it streams); otherwise clear at once (a reused view now showing something else).
    func setDrawable(_ drawable: ChatDrawable?, keepStale: Bool = false) {
        guard drawable !== self.drawable else { return }
        self.drawable = drawable
        // A render asked for the previous drawable no longer stands for this one.
        requested = nil
        setNeedsLayout()
        guard let drawable else {
            clearContent()
            lastVisibleRect = nil
            requested = nil
            return
        }
        let scale = window?.screen.scale ?? UITraitCollection.current.displayScale
        contentLayer.contentsScale = scale
        guard ChatTextRenderer.fitsBitmap(drawable, scale: scale) else {
            showStrips(of: drawable, scale: scale, keepStale: keepStale)
            return
        }
        guard isNear(Self.margin) else {
            // Far from the screen: drawn when it comes near (`updateVisibleRect`).
            clearContent()
            return
        }
        draw(drawable, scale: scale, keepStale: keepStale)
    }

    private func draw(_ drawable: ChatDrawable, scale: CGFloat, keepStale: Bool) {
        let renderer = ChatTextRenderer.shared
        if let image = renderer.cached(drawable) {
            show(image)
            return
        }
        let area = drawable.size.width * drawable.size.height
        let onScreen =
            lastVisibleRect.map { bounds.intersects($0) }
            ?? window.map { convert(bounds, to: $0).intersects($0.bounds) } ?? false
        let blankMeanwhile = (!keepStale || !hasRenderedContent) && onScreen
        if area <= Self.inlineRenderArea || (area <= Self.onScreenInlineArea && blankMeanwhile),
            let image = renderer.renderNow(drawable, scale: scale)
        {
            show(image)
            return
        }
        if !keepStale { clearContent() }
        let id = ObjectIdentifier(drawable)
        guard requested != id else { return }
        requested = id
        renderer.render(drawable, scale: scale) { [weak self] image in
            MainActor.assumeIsolated {
                guard let self else { return }
                if self.requested == id { self.requested = nil }
                guard self.drawable === drawable else { return }
                // Scrolled far away meanwhile: not kept, nor what it was to replace.
                guard self.isNear(Self.margin) else { return self.clearContent() }
                self.show(image)
            }
        }
    }

    private func showStrips(of drawable: ChatDrawable, scale: CGFloat, keepStale: Bool) {
        let newStrips = ChatStrip.strips(for: drawable)
        strips = newStrips
        stripsOf = ObjectIdentifier(drawable)
        let renderer = ChatTextRenderer.shared
        var renderedAny = false

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if !keepStale {
            contentLayer.contents = nil
        }
        if stripLayers.count > newStrips.count {
            for stripLayer in stripLayers[newStrips.count...] {
                stripLayer.removeFromSuperlayer()
            }
            stripLayers.removeSubrange(newStrips.count...)
        }
        var nextIds: [ObjectIdentifier?] = Array(repeating: nil, count: newStrips.count)
        for (index, strip) in newStrips.enumerated() {
            let stripLayer: CALayer
            if index < stripLayers.count {
                stripLayer = stripLayers[index]
            } else {
                stripLayer = CALayer()
                stripLayer.contentsGravity = .topLeft
                stripLayer.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull()]
                layer.insertSublayer(stripLayer, above: contentLayer)
                stripLayers.append(stripLayer)
            }
            stripLayer.contentsScale = scale
            stripLayer.frame = strip.rect
            if let image = renderer.cached(strip) {
                stripLayer.contents = image
                nextIds[index] = ObjectIdentifier(strip)
                renderedAny = true
            } else if !keepStale {
                stripLayer.contents = nil
            }
        }
        renderedStripIds = nextIds
        if renderedAny {
            contentLayer.contents = nil
        }
        CATransaction.commit()

        let fallbackWidth = min(max(bounds.width, drawable.size.width), ChatStrip.tileWidth)
        let initialVisible: CGRect
        if let lastVisibleRect {
            initialVisible = lastVisibleRect
        } else if keepStale {
            let h = max(bounds.height, 800)
            initialVisible = CGRect(x: 0, y: max(0, drawable.size.height - h), width: fallbackWidth, height: h)
        } else {
            initialVisible = CGRect(x: 0, y: 0, width: fallbackWidth, height: 1)
        }
        refreshStrips(in: initialVisible)
    }

    private func removeStrips() {
        for stripLayer in stripLayers { stripLayer.removeFromSuperlayer() }
        stripLayers = []
        strips = []
        stripsOf = nil
        renderedStripIds = []
    }

    /// The part of this view on screen (its own coordinates): draws the strips near it and drops the far ones.
    func updateVisibleRect(_ visible: CGRect) {
        lastVisibleRect = visible
        guard let drawable else { return }
        if stripsOf == ObjectIdentifier(drawable) { return refreshStrips(in: visible) }
        if isNear(Self.margin) {
            if shown != ObjectIdentifier(drawable) {
                draw(drawable, scale: contentLayer.contentsScale, keepStale: true)
            }
        } else if !isNear(Self.margin), contentLayer.contents != nil {
            clearContent()
        }
    }

    private func refreshStrips(in visible: CGRect) {
        guard !strips.isEmpty else { return }
        let scale = contentLayer.contentsScale
        let near = visible.insetBy(dx: -400, dy: -Self.stripMargin)
        if contentLayer.contents != nil, !strips.contains(where: { $0.rect.intersects(near) }) {
            // The single bitmap kept under the strips while they draw: nothing near to wait for anymore.
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            contentLayer.contents = nil
            CATransaction.commit()
            shown = nil
        }
        for (index, strip) in strips.enumerated() {
            let stripLayer = stripLayers[index]
            let stripId = ObjectIdentifier(strip)
            guard strip.rect.intersects(near) else {
                if stripLayer.contents != nil || renderedStripIds[index] != nil {
                    CATransaction.begin()
                    CATransaction.setDisableActions(true)
                    stripLayer.contents = nil
                    CATransaction.commit()
                    renderedStripIds[index] = nil
                }
                continue
            }
            if renderedStripIds[index] == stripId && stripLayer.contents != nil { continue }
            if let image = ChatTextRenderer.shared.cached(strip) {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                stripLayer.contents = image
                contentLayer.contents = nil
                CATransaction.commit()
                renderedStripIds[index] = stripId
                continue
            }
            ChatTextRenderer.shared.render(strip, scale: scale) { [weak self] image in
                MainActor.assumeIsolated {
                    guard let self, let idx = self.strips.firstIndex(where: { $0 === strip }) else { return }
                    if let currentVisible = self.lastVisibleRect,
                        !strip.rect.intersects(currentVisible.insetBy(dx: -400, dy: -Self.stripMargin))
                    {
                        return
                    }
                    let stripLayer = self.stripLayers[idx]
                    CATransaction.begin()
                    CATransaction.setDisableActions(true)
                    stripLayer.contents = image
                    self.contentLayer.contents = nil
                    CATransaction.commit()
                    self.renderedStripIds[idx] = ObjectIdentifier(strip)
                }
            }
        }
    }
}
