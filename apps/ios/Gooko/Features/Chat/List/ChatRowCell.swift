import UIKit

/// What a row view needs from its list.
@MainActor
protocol ChatRowHost: AnyObject {
    func perform(_ action: ChatAction, rowId: String)
    func openImage(_ source: ChatImageSource, from sourceView: ChatImageNodeView)
    func openLink(_ url: URL, rowId: String?)
    func imageLoaded(_ size: CGSize, for source: ChatImageSource)
    func scrolledSideways(_ row: ChatRowView)
    var appState: AppState { get }
}

/// A list cell hosting a pooled `ChatRowView`.
final class ChatRowCell: UICollectionViewCell {
    static let reuseId = "ChatRowCell"
    let rowView = ChatRowView()
    let shareMark = ChatShareMark()
    private let highlightOverlay: UIView = {
        let view = UIView()
        view.isUserInteractionEnabled = false
        view.backgroundColor = UIColor.tintColor.withAlphaComponent(0.16)
        view.layer.cornerRadius = 14
        view.alpha = 0
        view.isHidden = true
        return view
    }()
    private var highlightToken = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        contentView.addSubview(rowView)
        contentView.addSubview(shareMark)
        contentView.addSubview(highlightOverlay)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func prepareForReuse() {
        super.prepareForReuse()
        highlightToken &+= 1
        highlightOverlay.layer.removeAllAnimations()
        highlightOverlay.alpha = 0
        highlightOverlay.isHidden = true
        rowView.stopTransientAnimations()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layoutRow()
        highlightOverlay.frame = contentView.bounds.insetBy(dx: 8, dy: 0)
    }

    func apply(_ layout: ChatRowLayout, rowId: String, host: ChatRowHost) {
        rowView.apply(layout, rowId: rowId, host: host)
    }

    /// The message gives way to its mark while messages are chosen.
    func layoutRow() {
        let room = shareMark.state == nil ? 0 : ChatShareMark.room
        rowView.frame = contentView.bounds.divided(atDistance: room, from: .minXEdge).remainder
        shareMark.frame = contentView.bounds
    }

    /// Pulses a subtle highlight overlay on top of the row (visible on both user bubbles and assistant prose) and clears cleanly on reuse.
    func pulseHighlight() {
        highlightToken &+= 1
        let token = highlightToken
        highlightOverlay.layer.removeAllAnimations()
        highlightOverlay.frame = contentView.bounds.insetBy(dx: 8, dy: 0)
        highlightOverlay.alpha = 0
        highlightOverlay.isHidden = false
        contentView.bringSubviewToFront(highlightOverlay)
        UIView.animate(
            withDuration: 0.18,
            animations: {
                self.highlightOverlay.alpha = 1
            }
        ) { _ in
            guard self.highlightToken == token else { return }
            UIView.animate(
                withDuration: 1.2, delay: 0.25, options: [.curveEaseOut],
                animations: {
                    self.highlightOverlay.alpha = 0
                }
            ) { _ in
                guard self.highlightToken == token else { return }
                self.highlightOverlay.isHidden = true
            }
        }
    }
}

/// Places a row's nodes. Subviews are pooled per node type and reused across rows, so configuring a cell during a
/// fling only moves frames and swaps prepared layouts: no text measurement, no Markdown parsing, no allocations.
final class ChatRowView: UIView {
    private weak var host: ChatRowHost?
    private var rowId = ""
    private var layout: ChatRowLayout?

    private var fills: [FillView] = []
    private var texts: [ChatTextView] = []
    private var symbols: [UIImageView] = []
    private var spinners: [ChatThinkingMarkView] = []
    private(set) var codes: [ChatCodeView] = []
    private(set) var tables: [ChatTableScrollView] = []
    private var images: [ChatImageNodeView] = []
    private var strips: [ChatImageStripView] = []
    private var scrollTexts: [ChatScrollTextView] = []
    private var buttons: [ChatActionButton] = []
    private var taps: [ChatTapView] = []
    private var fades: [ChatFadeView] = []
    /// Visible image views in exact `layout.nodes` order (for 1-to-1 gallery hero matching).
    private var orderedImageNodes: [ChatImageNodeView] = []

    var currentRowId: String { rowId }
    var visibleTextViews: [ChatTextView] { texts.filter { !$0.isHidden } }
    /// Where the screen is (row coordinates), set by the list before `apply`: text far from it is drawn once it comes
    /// near (`updateVisibleRect`). Nil: everything is drawn.
    var visibleRect: CGRect?

    func imageNode(atOrderIndex index: Int) -> ChatImageNodeView? {
        orderedImageNodes.indices.contains(index) ? orderedImageNodes[index] : nil
    }

    func orderIndex(of nodeView: ChatImageNodeView) -> Int? {
        orderedImageNodes.firstIndex { $0 === nodeView }
    }

    // Fixed layers by node kind, so reused subviews never need reordering: backgrounds, then media blocks, then text,
    // then tap targets. Within a layer, pool order follows node order (a card before the chip on it).
    private let backgroundLayer = UIView()
    private let mediaLayer = ChatPassthroughView()
    private let textLayer = ChatPassthroughView()
    private let controlLayer = ChatPassthroughView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        for layer in [backgroundLayer, mediaLayer, textLayer, controlLayer] {
            layer.backgroundColor = .clear
            layer.frame = bounds
            addSubview(layer)
        }
        backgroundLayer.isUserInteractionEnabled = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        for layer in [backgroundLayer, mediaLayer, textLayer, controlLayer] {
            if layer.frame != bounds { layer.frame = bounds }
        }
    }

    func apply(_ layout: ChatRowLayout, rowId: String, host: ChatRowHost) {
        guard layout !== self.layout || rowId != self.rowId else {
            // The same row shown again (a cell left the screen and came back): draw what is near the screen now.
            if let visibleRect { updateVisibleRect(visibleRect) }
            // Reuse stopped its marks.
            for spinner in spinners where !spinner.isHidden { spinner.startAnimating() }
            return
        }
        // Same row with a new layout (a streaming answer): keep its old bitmaps until the new ones are drawn.
        let sameRow = rowId == self.rowId
        let isStreaming = rowId == "live-draft"
        self.layout = layout
        self.rowId = rowId
        self.host = host
        orderedImageNodes.removeAll(keepingCapacity: true)
        var counts = [Int](repeating: 0, count: 13)
        let containers: [UIView] = [
            backgroundLayer, textLayer, textLayer, textLayer, textLayer, mediaLayer, mediaLayer, mediaLayer, mediaLayer,
            mediaLayer, controlLayer, controlLayer, controlLayer,
        ]
        func next<V: UIView>(_ pool: inout [V], _ slot: Int, make: () -> V) -> V {
            let index = counts[slot]
            counts[slot] += 1
            if index < pool.count {
                let view = pool[index]
                if view.isHidden { view.isHidden = false }
                return view
            }
            let view = make()
            pool.append(view)
            containers[slot].addSubview(view)
            return view
        }

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }

        for node in layout.nodes {
            switch node {
            case .fill(let frame, let color, let radius, let stroke):
                let view = next(&fills, 0) { FillView() }
                view.frame = frame
                view.configure(color: color, radius: radius, stroke: stroke)
            case .text(let frame, let text):
                let view = next(&texts, 1) { ChatTextView() }
                view.frame = frame
                view.visibleRect = visibleRect?.offsetBy(dx: -frame.minX, dy: -frame.minY)
                // While streaming, Markdown closing tokens (`**bold**`, `` `code` ``, headings, lists) change the
                // rendered string prefix, so rely on `sameRow && isStreaming` rather than `hasPrefix` alone.
                let keepStale =
                    sameRow
                    && (isStreaming
                        || (view.textLayout.map { text.attributed.string.hasPrefix($0.attributed.string) } ?? false))
                view.setLayout(text, keepStale: keepStale)
                view.onLink = { [weak self] url in self?.host?.openLink(url, rowId: self?.rowId) }
            case .symbol(let frame, let name, let size, let weight, let color):
                let view = next(&symbols, 3) { Self.makeSymbolView() }
                view.frame = frame
                let image = ChatSymbols.image(name, size: size, weight: weight, color: color, traits: traitCollection)
                if view.image !== image { view.image = image }
            case .fileMark(let frame, let icon):
                let view = next(&symbols, 3) { Self.makeSymbolView() }
                view.frame = frame
                let image = ChatFileMarks.image(icon, side: frame.width, traits: traitCollection)
                if view.image !== image { view.image = image }
            case .spinner(let frame):
                let view = next(&spinners, 4) { ChatThinkingMarkView() }
                view.frame = frame
                if !view.isAnimating { view.startAnimating() }
            case .code(let frame, let code):
                let view = next(&codes, 5) { ChatCodeView() }
                view.frame = frame
                view.configure(code, sameRow: sameRow, isStreaming: isStreaming, visible: local(frame)) {
                    [weak self] text in
                    guard let self else { return }
                    self.host?.perform(.copy(text), rowId: self.rowId)
                }
                view.onSideways = { [weak self] in self.map { $0.host?.scrolledSideways($0) } }
            case .table(let frame, let table):
                let view = next(&tables, 6) { ChatTableScrollView() }
                view.frame = frame
                view.configure(table, sameRow: sameRow, isStreaming: isStreaming, visible: local(frame))
                view.onSideways = { [weak self] in self.map { $0.host?.scrolledSideways($0) } }
                view.onLink = { [weak self] url in self?.host?.openLink(url, rowId: self?.rowId) }
            case .image(let frame, let image):
                let view = next(&images, 7) { ChatImageNodeView() }
                view.frame = frame
                view.configure(image, host: host) { [weak self] source, sourceView in
                    self?.host?.openImage(source, from: sourceView)
                }
                orderedImageNodes.append(view)
            case .imageStrip(let frame, let items, let side):
                let view = next(&strips, 8) { ChatImageStripView() }
                view.frame = frame
                view.configure(items, side: side, host: host) { [weak self] source, sourceView in
                    self?.host?.openImage(source, from: sourceView)
                }
                orderedImageNodes.append(contentsOf: view.visibleImageNodes)
            case .scrollText(let frame, let text):
                let view = next(&scrollTexts, 9) { ChatScrollTextView() }
                view.frame = frame
                view.configure(text, sameRow: sameRow, isStreaming: isStreaming, visible: local(frame))
            case .button(let frame, let title, let action, let style):
                let view = next(&buttons, 10) { ChatActionButton() }
                view.frame = frame
                view.configure(title: title, style: style) { [weak self] in
                    guard let self else { return }
                    self.host?.perform(action, rowId: self.rowId)
                }
            case .fade(let frame, let color):
                let view = next(&fades, 12) { ChatFadeView() }
                view.frame = frame
                view.color = color
            case .tap(let frame, let action):
                let view = next(&taps, 11) { ChatTapView() }
                view.frame = frame
                view.accessibilityLabel = Self.accessibilityLabel(for: action)
                view.action = { [weak self] in
                    guard let self else { return }
                    self.host?.perform(action, rowId: self.rowId)
                }
            }
        }
        hideUnused(fills, counts[0]); hideUnused(texts, counts[1]); hideUnused(symbols, counts[3])
        hideUnused(codes, counts[5]); hideUnused(tables, counts[6]); hideUnused(images, counts[7]);
        hideUnused(strips, counts[8])
        hideUnused(scrollTexts, counts[9]); hideUnused(buttons, counts[10]); hideUnused(taps, counts[11]);
        hideUnused(fades, counts[12])
        for (index, spinner) in spinners.enumerated() where index >= counts[4] && !spinner.isHidden {
            spinner.stopAnimating()
            spinner.isHidden = true
        }
    }

    private static func makeSymbolView() -> UIImageView {
        let view = UIImageView()
        view.contentMode = .center
        return view
    }

    /// The screen in the coordinates of a node at `frame` (nil while the list has not said where it is).
    private func local(_ frame: CGRect) -> CGRect? {
        visibleRect?.offsetBy(dx: -frame.minX, dy: -frame.minY)
    }

    /// Hidden pool views let go of bitmaps, images and downloads; they come back configured anew.
    private func hideUnused(_ views: [UIView], _ used: Int) {
        for view in views.dropFirst(used) where !view.isHidden {
            view.isHidden = true
            (view as? ChatReleasable)?.releaseContent()
        }
    }

    /// The part of this row on screen (row coordinates): texts near it are drawn and far ones let go; very large texts
    /// and tables draw the strips near it.
    func updateVisibleRect(_ rect: CGRect) {
        visibleRect = rect
        for view in texts where !view.isHidden {
            view.updateVisibleRect(view.convert(rect, from: self))
        }
        for view in codes where !view.isHidden { view.updateVisibleRect(rect, from: self) }
        for view in scrollTexts where !view.isHidden { view.updateVisibleRect(rect, from: self) }
        for view in tables where !view.isHidden {
            view.grid.updateVisibleRect(view.grid.convert(rect, from: self))
        }
    }

    /// The row left the screen (kept for reuse): its texts let go of their bitmaps until it shows again.
    func leftScreen() {
        updateVisibleRect(CGRect(x: 0, y: -1_000_000, width: bounds.width, height: 0))
    }

    func stopTransientAnimations() {
        for spinner in spinners { spinner.stopAnimating() }
    }

    /// After reconnecting: images that failed while offline try again.
    func retryFailedImages() {
        for view in images where !view.isHidden { view.retryIfFailed() }
        for strip in strips where !strip.isHidden { strip.retryFailedImages() }
    }

    /// Link at a point in this row's coordinates (checks both prose text blocks and tables).
    func link(at point: CGPoint) -> URL? {
        for view in texts where !view.isHidden {
            let local = convert(point, to: view)
            if let url = view.textLayout?.link(at: local) { return url }
        }
        for view in tables where !view.isHidden {
            let local = convert(point, to: view.grid)
            if let url = view.link(atGridPoint: local) { return url }
        }
        return nil
    }

    /// Returns the visible image node at `point` (standalone or inside a multi-image strip), if any.
    func imageNode(at point: CGPoint) -> ChatImageNodeView? {
        for view in images where !view.isHidden && !view.frame.isEmpty {
            if view.frame.insetBy(dx: -4, dy: -4).contains(point) { return view }
        }
        for strip in strips where !strip.isHidden && !strip.frame.isEmpty {
            let local = convert(point, to: strip)
            if let hit = strip.imageNode(at: local) { return hit }
        }
        return nil
    }

    /// Builds a native `UITargetedPreview` for long-press menus:
    /// - Long-pressing an image lifts just that image (leaving sibling text visible in the blur).
    /// - Single-bubble rows clip tightly to the bubble's exact rounded rect.
    /// - Multi-part rows (e.g. text bubble + image below, or disclosure + bubble) keep `visiblePath = nil` so sibling
    ///   images/headers inside the same cell are never clipped away while the menu is open.
    /// - Anything drawn without a bubble of its own (a reply, a notes line) lifts on the conversation's background in a
    ///   rounded card: with a clear one its text would sit over whatever the blur shows behind it.
    func contextMenuTargetedPreview(at point: CGPoint) -> UITargetedPreview {
        let parameters = UIPreviewParameters()
        parameters.backgroundColor = .clear

        if let hitImage = imageNode(at: point) {
            return UITargetedPreview(view: hitImage, parameters: parameters)
        }

        let visibleImages = images.filter { !$0.isHidden && !$0.frame.isEmpty }
        let bubbles = fills.filter { !$0.isHidden && $0.layer.cornerRadius >= 14 && !$0.frame.isEmpty }
        let hasOtherMediaOrParts =
            !visibleImages.isEmpty
            || strips.contains { !$0.isHidden && !$0.frame.isEmpty }
            || bubbles.count > 1
            || symbols.contains { !$0.isHidden && !$0.frame.isEmpty }

        if let hitBubble = bubbles.first(where: { $0.frame.insetBy(dx: -8, dy: -8).contains(point) }) {
            let path = UIBezierPath(roundedRect: hitBubble.frame, cornerRadius: hitBubble.layer.cornerRadius)
            if hasOtherMediaOrParts {
                // Keep sibling images/disclosures unclipped while still casting the shadow from the bubble itself.
                parameters.shadowPath = path
                card(parameters)
            } else {
                parameters.visiblePath = path
            }
            return UITargetedPreview(view: self, parameters: parameters)
        }

        card(parameters)
        return UITargetedPreview(view: self, parameters: parameters)
    }

    /// The whole row as a card on the conversation's background.
    private func card(_ parameters: UIPreviewParameters) {
        parameters.backgroundColor = ChatPalette.canvasBackground
        parameters.visiblePath = UIBezierPath(roundedRect: bounds.insetBy(dx: 4, dy: -6), cornerRadius: 18)
    }

    private static func accessibilityLabel(for action: ChatAction) -> String {
        switch action {
        case .toggle(let key) where key.hasPrefix("proc:"): L10n.t("chat.a11y.toggleProcess")
        case .toggle(let key) where key.hasPrefix("tool:"): L10n.t("chat.a11y.toggleTool")
        case .toggle(let key) where key.hasPrefix("thought:"): L10n.t("process.thinkingTitle")
        case .toggle(let key) where key.hasPrefix("err:"): L10n.t("chat.row.errorDetail")
        case .toggle(let key) where key.hasPrefix("notice:"),
            .toggle(let key) where key.hasPrefix("card:"):
            L10n.t("chat.a11y.toggleNotice")
        case .toggle: L10n.t("chat.a11y.toggleFull")
        case .continueAfterError: L10n.t("common.continue")
        case .copy: L10n.t("common.copy")
        case .openImage: L10n.t("chat.a11y.openImage")
        case .openFile(let file): L10n.t("chat.a11y.openFile", file.name)
        case .openConversation: L10n.t("chat.result.openSession")
        case .quickReply(_, let label): label
        case .openQuote: L10n.t("chat.a11y.openQuote")
        }
    }
}

/// A view that holds content worth releasing while it sits hidden in a pool.
@MainActor
protocol ChatReleasable: AnyObject {
    func releaseContent()
}

/// A full-size container that is not itself a touch target: touches its children do not take fall through to the
/// containers below (text links under tap targets, code and table scrolling under text).
final class ChatPassthroughView: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }
}

// MARK: - Node views

/// SF Symbols rasterized once per name, size, weight and color: a tinted template image re-renders whenever its view
/// is configured, a plain bitmap does not.
@MainActor
enum ChatSymbols {
    private static var cache: [String: UIImage] = [:]

    static func image(
        _ name: String, size: CGFloat, weight: UIImage.SymbolWeight, color: UIColor, traits: UITraitCollection
    ) -> UIImage? {
        let resolved = color.resolvedColor(with: traits)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        resolved.getRed(&r, green: &g, blue: &b, alpha: &a)
        let key = "\(name)|\(size)|\(weight.rawValue)|\(Int(r * 255)),\(Int(g * 255)),\(Int(b * 255)),\(Int(a * 255))"
        if let image = cache[key] { return image }
        guard
            let symbol = UIImage(
                systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: size, weight: weight))?
                .withTintColor(resolved, renderingMode: .alwaysOriginal)
        else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = traits.displayScale
        let image = UIGraphicsImageRenderer(size: symbol.size, format: format).image { _ in symbol.draw(at: .zero) }
        cache[key] = image
        return image
    }
}

final class FillView: UIView {
    private var stroke: UIColor?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        layer.cornerCurve = .continuous
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: FillView, _) in view.refreshForTraits() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func configure(color: UIColor, radius: CGFloat, stroke: UIColor?) {
        backgroundColor = color
        layer.cornerRadius = radius
        self.stroke = stroke
        layer.borderWidth = stroke == nil ? 0 : 0.5
        refreshForTraits()
    }

    private func refreshForTraits() {
        layer.borderColor = stroke?.resolvedColor(with: traitCollection).cgColor
    }
}

/// A clear-to-color vertical gradient: no offscreen pass, cheap at 120 Hz (Telegram fades collapsed text this way).
final class ChatFadeView: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }
    var color: UIColor = .clear { didSet { refresh() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: ChatFadeView, _) in view.refresh() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    private func refresh() {
        let solid = color.resolvedColor(with: traitCollection)
        guard let gradient = layer as? CAGradientLayer else { return }
        gradient.colors = [solid.withAlphaComponent(0).cgColor, solid.withAlphaComponent(0.85).cgColor, solid.cgColor]
        gradient.locations = [0, 0.7, 1]
    }
}

final class ChatTapView: UIView {
    var action: (() -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isAccessibilityElement = true
        accessibilityTraits = .button
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func accessibilityActivate() -> Bool {
        action?()
        return true
    }

    @objc private func tapped() { action?() }
}

/// How a button in a row looks: `standard` for a row's own action, `primary` and `outline` for the quick replies (the
/// one the agent recommends, and the other).
enum ChatButtonStyle: Equatable {
    case standard, primary, outline
}

final class ChatActionButton: UIButton {
    private var handler: (() -> Void)?

    func configure(title: String, style: ChatButtonStyle, handler: @escaping () -> Void) {
        self.handler = handler
        var config: UIButton.Configuration
        switch style {
        case .standard:
            config = .bordered()
        case .primary:
            // Ink, like the desktop's primary button: black in light, white in dark.
            config = .filled()
            config.baseBackgroundColor = .label
            config.baseForegroundColor = .systemBackground
        case .outline:
            config = .plain()
            config.baseForegroundColor = .label
            config.background.strokeColor = .separator
            config.background.strokeWidth = 1
        }
        config.title = title
        config.buttonSize = .small
        config.cornerStyle = .capsule
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attrs in
            var attrs = attrs
            attrs.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(
                for: .systemFont(ofSize: 13, weight: .semibold), maximumPointSize: 21)
            return attrs
        }
        configuration = config
        if allTargets.isEmpty {
            addTarget(self, action: #selector(tapped), for: .touchUpInside)
        }
    }

    @objc private func tapped() { handler?() }
}

final class ChatScrollTextView: UIScrollView, ChatReleasable, UIScrollViewDelegate {
    private let textView = ChatTextView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self
        addSubview(textView)
        showsHorizontalScrollIndicator = false
        alwaysBounceVertical = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    /// - Parameter visible: the screen in this view's frame coordinates, if the list has said.
    func configure(_ text: ChatTextLayout, sameRow: Bool, isStreaming: Bool, visible: CGRect?) {
        // Keep the reader's scroll only for the same output in the same row (re-laid out while an answer streams).
        let same = sameRow && textView.textLayout?.attributed.string == text.attributed.string
        textView.frame = CGRect(origin: .zero, size: text.size)
        let offset = same ? contentOffset : .zero
        textView.visibleRect = visible?.offsetBy(dx: offset.x, dy: offset.y)
        textView.setLayout(text, keepStale: same || (sameRow && isStreaming))
        contentSize = text.size
        if !same { contentOffset = .zero }
    }

    func releaseContent() {
        textView.setLayout(nil)
    }

    func scrollViewDidScroll(_: UIScrollView) {
        if textView.isStriped { textView.updateVisibleRect(bounds) }
    }

    func updateVisibleRect(_ rect: CGRect, from view: UIView) {
        textView.updateVisibleRect(textView.convert(rect, from: view))
    }
}

final class ChatCodeView: UIView, ChatReleasable, UIScrollViewDelegate {
    private let header = UIView()
    private let languageLabel = UILabel()
    private let copyControl = CodeCopyButton()
    private let divider = UIView()
    private let scroll = UIScrollView()
    private let textView = ChatTextView()
    private var code = ""
    private var headerHeight: CGFloat = 30
    private var onCopy: ((String) -> Void)?
    var onSideways: (() -> Void)?
    var scrolledX: CGFloat { scroll.contentOffset.x }
    private var resetTask: Task<Void, Never>?

    override init(frame: CGRect) {
        super.init(frame: frame)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: ChatCodeView, _) in view.refreshForTraits() }
        backgroundColor = ChatPalette.assistantBubbleFill
        layer.cornerRadius = 12
        layer.cornerCurve = .continuous
        layer.borderWidth = 0.5
        clipsToBounds = true
        header.backgroundColor = UIColor.tertiarySystemFill.fading(0.65)
        languageLabel.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(
            for: .monospacedSystemFont(ofSize: 12, weight: .medium), maximumPointSize: 19)
        languageLabel.adjustsFontForContentSizeCategory = true
        languageLabel.textColor = .secondaryLabel
        copyControl.addTarget(self, action: #selector(copyTapped), for: .touchUpInside)
        divider.backgroundColor = UIColor.separator.fading(0.5)
        scroll.showsHorizontalScrollIndicator = false
        scroll.alwaysBounceHorizontal = false
        scroll.delegate = self
        scroll.addSubview(textView)
        [header, languageLabel, copyControl, divider, scroll].forEach(addSubview)
        refreshForTraits()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        refreshForTraits()
    }

    private func refreshForTraits() {
        layer.borderColor = UIColor.separator.fading(0.6).resolvedColor(with: traitCollection).cgColor
    }

    func releaseContent() {
        resetTask?.cancel()
        resetTask = nil
        copyControl.setCopied(false, animated: false)
        textView.setLayout(nil)
        code = ""
    }

    func updateVisibleRect(_ rect: CGRect, from view: UIView) {
        textView.updateVisibleRect(textView.convert(rect, from: view))
    }

    func scrollViewDidScroll(_: UIScrollView) {
        if textView.isStriped { textView.updateVisibleRect(textView.convert(scroll.bounds, from: scroll)) }
        onSideways?()
    }

    /// - Parameter visible: the screen in this view's frame coordinates, if the list has said.
    func configure(
        _ node: ChatCodeNode, sameRow: Bool, isStreaming: Bool, visible: CGRect?, onCopy: @escaping (String) -> Void
    ) {
        // The same code in the same row (or growing while an answer streams): keep scroll position and stale bitmap.
        let same = sameRow && node.code == code
        let growing = sameRow && isStreaming && !code.isEmpty && node.code.hasPrefix(code)
        code = node.code
        headerHeight = node.headerHeight
        self.onCopy = onCopy
        if languageLabel.text != node.language { languageLabel.text = node.language }
        textView.frame = CGRect(origin: CGPoint(x: ChatCodeNode.padding, y: ChatCodeNode.padding), size: node.text.size)
        // The text sits under the header, in a sideways scroll that starts over unless it is the same code.
        let scrolledX = same || growing ? scroll.contentOffset.x : 0
        textView.visibleRect = visible?.offsetBy(
            dx: scrolledX - ChatCodeNode.padding, dy: -(node.headerHeight + ChatCodeNode.padding))
        textView.setLayout(node.text, keepStale: sameRow && (isStreaming || same))
        scroll.contentSize = CGSize(
            width: node.text.size.width + ChatCodeNode.padding * 2,
            height: node.text.size.height + ChatCodeNode.padding * 2)
        if !same && !growing {
            scroll.contentOffset = .zero
            resetTask?.cancel()
            resetTask = nil
            copyControl.setCopied(false, animated: false)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let h = headerHeight
        header.frame = CGRect(x: 0, y: 0, width: bounds.width, height: h)
        let copyWidth = min(
            max(64, copyControl.sizeThatFits(CGSize(width: bounds.width * 0.5, height: h)).width), bounds.width * 0.55)
        copyControl.frame = CGRect(x: bounds.width - copyWidth - 8, y: 0, width: copyWidth, height: h)
        languageLabel.frame = CGRect(x: 12, y: 0, width: max(0, copyControl.frame.minX - 20), height: h)
        divider.frame = CGRect(x: 0, y: h, width: bounds.width, height: 0.5)
        scroll.frame = CGRect(x: 0, y: h + 0.5, width: bounds.width, height: bounds.height - h - 0.5)
    }

    @objc private func copyTapped() {
        onCopy?(code)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        copyControl.setCopied(true, animated: true)
        resetTask?.cancel()
        resetTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled else { return }
            self?.copyControl.setCopied(false, animated: true)
        }
    }
}

/// A table as one bitmap drawn off the main thread (strips when very large), scrolling sideways when wider than the
/// bubble, with clickable links inside cells.
final class ChatTableScrollView: UIScrollView, ChatReleasable, UIScrollViewDelegate {
    let grid = ChatBitmapView()
    var onLink: ((URL) -> Void)?
    var onSideways: (() -> Void)?
    private var table: ChatTableNode?
    private let linkHighlightLayer = CAShapeLayer()
    private var clearHighlightTask: Task<Void, Never>?

    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self
        addSubview(grid)
        linkHighlightLayer.fillColor = Palette.link.withAlphaComponent(0.18).cgColor
        linkHighlightLayer.opacity = 0
        linkHighlightLayer.actions = ["path": NSNull()]
        grid.layer.addSublayer(linkHighlightLayer)
        showsHorizontalScrollIndicator = false
        layer.cornerRadius = 10
        layer.cornerCurve = .continuous
        layer.borderWidth = 0.5
        clipsToBounds = true
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: ChatTableScrollView, _) in
            view.refreshForTraits()
        }
        refreshForTraits()
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.cancelsTouchesInView = false
        grid.addGestureRecognizer(tap)
    }

    func scrollViewDidScroll(_: UIScrollView) {
        if grid.isStriped { grid.updateVisibleRect(bounds) }
        onSideways?()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        refreshForTraits()
    }

    private func refreshForTraits() {
        layer.borderColor = UIColor.separator.fading(0.6).resolvedColor(with: traitCollection).cgColor
    }

    func releaseContent() {
        hideLinkHighlight(animated: false)
        table = nil
        grid.setDrawable(nil)
    }

    func link(atGridPoint point: CGPoint) -> URL? {
        table?.linkHit(at: point)?.url
    }

    /// - Parameter visible: the screen in this view's frame coordinates, if the list has said.
    func configure(_ table: ChatTableNode, sameRow: Bool, isStreaming: Bool, visible: CGRect?) {
        guard table !== self.table else { return }
        hideLinkHighlight(animated: false)
        // The same table in the same row (re-laid out while an answer streams): keep the sideways scroll and, until
        // the new bitmap is drawn, the old one. A different table never inherits either.
        let sameShape =
            sameRow
            && self.table.map { old in
                old.columnWidths == table.columnWidths && old.rowHeights == table.rowHeights
                    && zip(old.cells.joined(), table.cells.joined()).allSatisfy {
                        $0.attributed.string == $1.attributed.string
                    }
            } == true
        let keepStale = sameShape || (sameRow && isStreaming)
        let hadTable = self.table != nil
        self.table = table
        grid.frame = CGRect(origin: .zero, size: table.size)
        contentSize = table.size
        if !sameShape && !(sameRow && isStreaming && hadTable) {
            contentOffset = .zero
        } else {
            let maxX = max(0, table.size.width - bounds.width)
            if contentOffset.x > maxX { contentOffset.x = maxX }
        }
        grid.visibleRect = visible?.offsetBy(dx: contentOffset.x, dy: 0)
        grid.setDrawable(table, keepStale: keepStale)
    }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        let point = gesture.location(in: grid)
        guard let hit = table?.linkHit(at: point) else { return }
        showLinkHighlight(hit.highlightRects)
        scheduleHideHighlight(delayMs: 180)
        onLink?(hit.url)
    }

    private func showLinkHighlight(_ rects: [CGRect]) {
        clearHighlightTask?.cancel()
        let path = CGMutablePath()
        for rect in rects {
            if let rounded = ChatTextLayout.roundedPath(rect, radius: 4) {
                path.addPath(rounded)
            }
        }
        linkHighlightLayer.fillColor =
            Palette.link.resolvedColor(with: traitCollection).withAlphaComponent(0.18).cgColor
        linkHighlightLayer.path = path
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        linkHighlightLayer.opacity = 1
        CATransaction.commit()
    }

    private func scheduleHideHighlight(delayMs: Int) {
        clearHighlightTask?.cancel()
        clearHighlightTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(delayMs))
            guard !Task.isCancelled else { return }
            self?.hideLinkHighlight(animated: true)
        }
    }

    private func hideLinkHighlight(animated: Bool) {
        clearHighlightTask?.cancel()
        clearHighlightTask = nil
        if animated {
            linkHighlightLayer.opacity = 0
        } else {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            linkHighlightLayer.opacity = 0
            CATransaction.commit()
        }
    }
}

/// An image node: loads through the shared `FileCache`, keeps its laid-out box while loading.
final class ChatImageNodeView: UIView, ChatReleasable {
    private let imageView = UIImageView()
    private let placeholder = UIActivityIndicatorView(style: .medium)
    private let failedIcon = UIImageView(image: UIImage(systemName: "photo.badge.exclamationmark"))
    private let videoBadge = ChatVideoBadge()
    private let longBadge = ChatLongImageBadge()
    private var node: ChatImageNode?
    private weak var host: ChatRowHost?
    private var onOpen: ((ChatImageSource, ChatImageNodeView) -> Void)?
    private var loadTask: Task<Void, Never>?
    private var failed = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: ChatImageNodeView, _) in
            view.refreshForTraits()
        }
        backgroundColor = UIColor.tertiarySystemFill.fading(0.45)
        layer.cornerRadius = 8
        layer.cornerCurve = .continuous
        clipsToBounds = true
        layer.borderWidth = 0.5
        isAccessibilityElement = true
        accessibilityTraits = [.image, .button]
        refreshForTraits()
        imageView.clipsToBounds = true
        failedIcon.tintColor = .secondaryLabel
        failedIcon.contentMode = .center
        [imageView, placeholder, failedIcon, videoBadge, longBadge].forEach(addSubview)
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        refreshForTraits()
    }

    private func refreshForTraits() {
        layer.borderColor = UIColor.separator.fading(0.45).resolvedColor(with: traitCollection).cgColor
    }

    func releaseContent() {
        loadTask?.cancel()
        loadTask = nil
        placeholder.stopAnimating()
        imageView.image = nil
        node = nil
        failed = false
    }

    func retryIfFailed() {
        if failed { load() }
    }

    /// The decoded thumbnail on screen, if any (the full-screen viewer starts from it); a tall picture's top.
    var currentImage: UIImage? { imageView.image }

    /// The picture or the video's poster shown, for its menu; nil while the host still writes it.
    var shownNode: ChatImageNode? { node.flatMap { $0.source.isPending ? nil : $0 } }

    override func layoutSubviews() {
        super.layoutSubviews()
        imageView.frame = bounds
        placeholder.center = CGPoint(x: bounds.midX, y: bounds.midY)
        failedIcon.frame = bounds
        videoBadge.frame = bounds
        longBadge.place(in: bounds)
        // It would cover a small one.
        longBadge.alpha = bounds.width < 100 ? 0 : 1
    }

    func configure(
        _ node: ChatImageNode, host: ChatRowHost?, onOpen: @escaping (ChatImageSource, ChatImageNodeView) -> Void
    ) {
        self.onOpen = onOpen
        self.host = host
        imageView.contentMode = node.fill ? .scaleAspectFill : .scaleAspectFit
        videoBadge.show(node.video)
        longBadge.isHidden = node.video != nil || !node.source.isTall
        // The same image (re-laid out row): keep what is shown or still loading, never restart a slow load.
        if self.node?.source == node.source, imageView.image != nil || loadTask != nil { return }
        self.node = node
        accessibilityLabel =
            node.video.map { L10n.t("media.playVideoA11y", $0.name) }
            ?? (node.alt.isEmpty ? L10n.t("common.image") : node.alt)
        load()
    }

    private func load() {
        loadTask?.cancel()
        imageView.image = nil
        failed = false
        failedIcon.isHidden = true
        placeholder.startAnimating()
        guard let node, let appState = host?.appState else { return }
        if case .pending = node.source { return }
        let key = node.source.cacheKey
        if let cached = appState.fileCache.cachedImage(for: node.source.thumbCacheKey, maxPixelSize: node.maxPixelSize)
        {
            show(cached)
            return
        }
        loadTask = Task { [weak self] in
            let decoded = await Self.fetch(node, appState: appState)
            guard !Task.isCancelled, let self, self.node?.source.cacheKey == key else { return }
            self.loadTask = nil
            if let decoded {
                self.show(decoded.image, animated: true)
                self.host?.imageLoaded(decoded.fullSize, for: node.source)
            } else {
                self.placeholder.stopAnimating()
                self.failed = true
                self.failedIcon.isHidden = false
            }
        }
    }

    private func show(_ image: UIImage, animated: Bool = false) {
        placeholder.stopAnimating()
        failedIcon.isHidden = true
        if animated, imageView.image == nil, !UIAccessibility.isReduceMotionEnabled {
            UIView.transition(
                with: imageView, duration: 0.18, options: [.transitionCrossDissolve, .allowUserInteraction]
            ) {
                self.imageView.image = image
            }
        } else {
            imageView.image = image
        }
    }

    /// `topOnly` false: a tall picture whole, not the top of it that the chat shows.
    static func fetch(_ node: ChatImageNode, appState: AppState, topOnly: Bool = true) async -> DecodedImage? {
        do {
            switch node.source {
            case .pending:
                return nil
            case .file(let file):
                let fileId = file.id
                let cacheKey = "file:\(fileId)#thumb"
                return try await appState.fileCache.decoded(
                    for: cacheKey, maxPixelSize: node.maxPixelSize, topOnly: topOnly
                ) { _ in
                    // Memory/disk cache hits return above; on cache miss while offline, fail fast and let observeConnection retry.
                    guard await MainActor.run(body: { appState.connectionStatus == .connected }) else {
                        throw TransportError.disconnected
                    }
                    return try await appState.readFileData(fileId: fileId, thumb: true)
                }
            case .fs(let path):
                let cacheKey = "fs:\(path)"
                return try await appState.fileCache.decoded(
                    for: cacheKey, maxPixelSize: node.maxPixelSize, topOnly: topOnly, persistOnDisk: false
                ) { _ in
                    guard await MainActor.run(body: { appState.connectionStatus == .connected }) else {
                        throw TransportError.disconnected
                    }
                    return try await appState.readFsData(path: path)
                }
            }
        } catch {
            return nil
        }
    }

    @objc private func tapped() {
        guard let node else { return }
        if case .pending = node.source { return }
        // A video plays even when its poster could not load.
        if let video = node.video, let appState = host?.appState {
            ChatVideoPlayer.present(video, appState: appState, from: self)
        } else if failed {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            load()
        } else if let image = imageView.image {
            host?.appState.fileCache.pin(image, for: node.source.cacheKey)
            onOpen?(node.source, self)
        }
    }
}

final class ChatImageStripView: UIScrollView, ChatReleasable {
    private var views: [ChatImageNodeView] = []

    var visibleImageNodes: [ChatImageNodeView] {
        views.filter { !$0.isHidden }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        showsHorizontalScrollIndicator = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func configure(
        _ items: [ChatImageNode], side: CGFloat, host: ChatRowHost?,
        onOpen: @escaping (ChatImageSource, ChatImageNodeView) -> Void
    ) {
        while views.count < items.count {
            let view = ChatImageNodeView()
            views.append(view)
            addSubview(view)
        }
        for (index, view) in views.enumerated() {
            view.isHidden = index >= items.count
            guard index < items.count else {
                view.releaseContent()
                continue
            }
            view.frame = CGRect(x: CGFloat(index) * (side + 8), y: 0, width: side, height: side)
            view.configure(items[index], host: host, onOpen: onOpen)
        }
        contentSize = CGSize(width: CGFloat(items.count) * (side + 8) - 8, height: side)
    }

    func releaseContent() {
        for view in views { view.releaseContent() }
    }

    func retryFailedImages() {
        for view in views where !view.isHidden { view.retryIfFailed() }
    }

    func imageNode(at point: CGPoint) -> ChatImageNodeView? {
        views.first { !$0.isHidden && $0.frame.insetBy(dx: -4, dy: -4).contains(point) }
    }
}

extension ChatTextView: ChatReleasable {
    func releaseContent() {
        setLayout(nil)
    }
}
