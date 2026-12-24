import UIKit

/// One zoomable, lazily HD-upgraded page inside `ChatImageViewerController`'s horizontal pager.
@MainActor
final class ImageGalleryPageCell: UICollectionViewCell, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    static let reuseId = "ImageGalleryPageCell"

    private let zoomScrollView = UIScrollView()
    private let imageView = UIImageView()
    private let spinner = UIActivityIndicatorView(style: .large)
    private let failureStack = UIStackView()

    private weak var appState: AppState?
    private var source: ChatImageSource?
    private var horizontalInset: CGFloat = 10
    private var loadTask: Task<Void, Never>?
    private var onClose: (() -> Void)?
    private var onZoomedChange: ((Bool) -> Void)?
    /// Whether the pager beside this page is at rest, asked when a finger lands.
    private var pagerIsStill: () -> Bool = { true }
    private var onImageReady: ((UIImage) -> Void)?
    private var pinchDismissArmed = false
    private var isZoomed = false
    /// When the picture last moved under a finger or by its own momentum.
    private var lastMovedAt: CFTimeInterval = 0

    private(set) var currentImage: UIImage?

    /// A long screenshot or poster: as wide as the page, read by scrolling from its top.
    private(set) var isTall = false
    /// Not yet scrolled or zoomed: kept at its top while its size is still being settled.
    private var isAtOpening = true

    var isAtMinimumZoom: Bool {
        zoomScrollView.zoomScale <= zoomScrollView.minimumZoomScale + 0.01
    }

    var imageCornerRadius: CGFloat {
        imageView.layer.cornerRadius
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        contentView.backgroundColor = .clear

        zoomScrollView.delegate = self
        zoomScrollView.minimumZoomScale = 1
        zoomScrollView.maximumZoomScale = 5
        zoomScrollView.showsVerticalScrollIndicator = false
        zoomScrollView.showsHorizontalScrollIndicator = false
        zoomScrollView.indicatorStyle = .white
        zoomScrollView.contentInsetAdjustmentBehavior = .never
        zoomScrollView.backgroundColor = .clear
        contentView.addSubview(zoomScrollView)

        imageView.contentMode = .scaleAspectFit
        imageView.clipsToBounds = true
        zoomScrollView.addSubview(imageView)

        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap(_:)))
        doubleTap.numberOfTapsRequired = 2
        zoomScrollView.addGestureRecognizer(doubleTap)

        let singleTap = UITapGestureRecognizer(target: self, action: #selector(handleSingleTap))
        singleTap.require(toFail: doubleTap)
        singleTap.delegate = self
        zoomScrollView.addGestureRecognizer(singleTap)

        spinner.color = .white
        spinner.hidesWhenStopped = true
        contentView.addSubview(spinner)

        configureFailureView()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func prepareForReuse() {
        super.prepareForReuse()
        loadTask?.cancel()
        loadTask = nil
        source = nil
        currentImage = nil
        imageView.image = nil
        imageView.layer.cornerRadius = 0
        zoomScrollView.zoomScale = 1
        zoomScrollView.transform = .identity
        spinner.stopAnimating()
        failureStack.isHidden = true
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        // The safe area is known from here on.
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let viewport = contentView.bounds.insetBy(dx: horizontalInset, dy: 0)
        let sizeChanged = zoomScrollView.bounds.size != viewport.size
        if zoomScrollView.transform.isIdentity { zoomScrollView.frame = viewport }
        spinner.center = CGPoint(x: viewport.midX, y: viewport.midY)
        failureStack.center = CGPoint(x: viewport.midX, y: viewport.midY)
        if sizeChanged && !isAtMinimumZoom {
            zoomScrollView.zoomScale = zoomScrollView.minimumZoomScale
        }
        if sizeChanged || isAtMinimumZoom {
            layoutRestImage()
        }
    }

    func configure(
        appState: AppState,
        source: ChatImageSource,
        initialImage: UIImage?,
        isWhole: Bool,
        horizontalInset: CGFloat,
        pagerIsStill: @escaping () -> Bool,
        onClose: @escaping () -> Void,
        onZoomedChange: @escaping (Bool) -> Void,
        onImageReady: @escaping (UIImage) -> Void
    ) {
        loadTask?.cancel()
        self.appState = appState
        self.source = source
        self.horizontalInset = horizontalInset
        self.pagerIsStill = pagerIsStill
        self.onClose = onClose
        self.onZoomedChange = onZoomedChange
        self.isZoomed = false
        self.onImageReady = onImageReady
        self.pinchDismissArmed = false
        self.isTall = source.isTall || (isWhole && initialImage.map(Self.isTall) == true)
        self.isAtOpening = true
        self.zoomScrollView.showsVerticalScrollIndicator = isTall
        self.currentImage = initialImage
        self.imageView.image = initialImage
        self.imageView.layer.cornerRadius = 0
        self.zoomScrollView.zoomScale = 1
        self.failureStack.isHidden = true

        setNeedsLayout()
        layoutIfNeeded()
        layoutRestImage()

        spinner.stopAnimating()
        // Decoded while the page beside it was open: not a second time.
        if !isWhole { startLoad() }
    }

    private static func isTall(_ image: UIImage) -> Bool {
        FilePreviewRules.isTall(aspect: image.size.width / image.size.height)
    }

    func resetZoom() {
        if !isAtMinimumZoom {
            zoomScrollView.setZoomScale(zoomScrollView.minimumZoomScale, animated: false)
            layoutRestImage()
        }
    }

    func imageFrame(in targetView: UIView) -> CGRect {
        zoomScrollView.convert(imageView.frame, to: targetView)
    }

    func imageFrameInScrollView() -> CGRect {
        imageView.frame
    }

    func applyDragFrame(_ frame: CGRect, cornerRadius: CGFloat) {
        imageView.frame = frame
        imageView.layer.cornerRadius = cornerRadius
        imageView.layer.cornerCurve = .continuous
    }

    /// Whether a drag moving by `dy` (down is positive) has more of a tall picture to show.
    func scrolls(toward dy: CGFloat) -> Bool {
        guard isTall else { return false }
        let offset = zoomScrollView.contentOffset.y
        let insets = zoomScrollView.contentInset
        if dy > 0 { return offset > 1 - insets.top }
        return offset + zoomScrollView.bounds.height < zoomScrollView.contentSize.height + insets.bottom - 1
    }

    func owns(_ gesture: UIGestureRecognizer) -> Bool { gesture === zoomScrollView.panGestureRecognizer }

    /// Moves the whole page with the finger: a tall picture is far longer than the screen, so it cannot shrink around
    /// its own middle.
    func applyDrag(_ offset: CGPoint, scale: CGFloat) {
        zoomScrollView.transform = CGAffineTransform(translationX: offset.x, y: offset.y).scaledBy(x: scale, y: scale)
    }

    private func startLoad() {
        loadTask?.cancel()
        failureStack.isHidden = true
        guard let source, let appState else { return }
        if currentImage == nil {
            spinner.startAnimating()
        }
        let targetKey = source.cacheKey
        loadTask = Task { [weak self] in
            let image = await ChatImageViewerController.loadFullResolution(source: source, appState: appState)
            guard !Task.isCancelled, let self, self.source?.cacheKey == targetKey else { return }
            self.spinner.stopAnimating()
            if let image {
                let hadImage = self.currentImage != nil
                // A tall picture's preview is only its top: the whole one is laid out anew.
                let shape = self.currentImage.map { $0.size.width / $0.size.height } ?? 0
                let reshaped = abs(shape - image.size.width / image.size.height) > 0.01
                self.isTall = self.isTall || Self.isTall(image)
                self.currentImage = image
                if !hadImage, !UIAccessibility.isReduceMotionEnabled {
                    UIView.transition(
                        with: self.imageView, duration: 0.18,
                        options: [.transitionCrossDissolve, .allowUserInteraction]
                    ) {
                        self.imageView.image = image
                    }
                    self.layoutRestImage()
                } else {
                    self.imageView.image = image
                    if reshaped {
                        self.zoomScrollView.zoomScale = 1
                        self.layoutRestImage()
                    }
                }
                self.onImageReady?(image)
            } else if self.currentImage == nil {
                self.failureStack.isHidden = false
            }
        }
    }

    private func configureFailureView() {
        let icon = UIImageView(
            image: UIImage(
                systemName: "photo.badge.exclamationmark",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 32, weight: .regular)))
        icon.tintColor = .white.withAlphaComponent(0.85)

        let label = UILabel()
        label.text = L10n.t("media.loadFailed")
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.textColor = .white.withAlphaComponent(0.9)

        let retry = UIButton(type: .system)
        var config = UIButton.Configuration.glass()
        config.title = L10n.t("common.retry")
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        retry.configuration = config
        retry.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)

        failureStack.axis = .vertical
        failureStack.alignment = .center
        failureStack.spacing = 12
        [icon, label, retry].forEach(failureStack.addArrangedSubview)
        failureStack.bounds.size = CGSize(width: 200, height: 130)
        failureStack.isHidden = true
        contentView.addSubview(failureStack)
    }

    private func layoutRestImage() {
        let layout = ImageViewerLayout(
            page: zoomScrollView.bounds.size, safeArea: window?.safeAreaInsets ?? .zero, isTall: isTall)
        let size = layout.size(of: currentImage?.size ?? .zero)
        imageView.frame = CGRect(origin: .zero, size: size)
        zoomScrollView.contentSize = size
        zoomScrollView.contentInset = layout.insets
        centerImage()
        if isAtOpening { zoomScrollView.contentOffset = CGPoint(x: 0, y: -layout.insets.top) }
    }

    private func centerImage() {
        let x = max((zoomScrollView.bounds.width - zoomScrollView.contentSize.width) / 2, 0)
        let y = isTall ? 0 : max((zoomScrollView.bounds.height - zoomScrollView.contentSize.height) / 2, 0)
        imageView.center = CGPoint(
            x: zoomScrollView.contentSize.width / 2 + x,
            y: zoomScrollView.contentSize.height / 2 + y
        )
    }

    func scrollViewWillBeginDragging(_: UIScrollView) {
        isAtOpening = false
    }

    func scrollViewWillBeginZooming(_: UIScrollView, with _: UIView?) {
        isAtOpening = false
    }

    func viewForZooming(in _: UIScrollView) -> UIView? {
        imageView
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if scrollView.isTracking || scrollView.isDecelerating { lastMovedAt = CACurrentMediaTime() }
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        lastMovedAt = CACurrentMediaTime()
        centerImage()
        if isZoomed == isAtMinimumZoom {
            isZoomed.toggle()
            onZoomedChange?(isZoomed)
        }
        if scrollView.isZooming, scrollView.zoomScale < 0.78 { pinchDismissArmed = true }
    }

    func scrollViewDidEndZooming(_: UIScrollView, with _: UIView?, atScale scale: CGFloat) {
        let shouldDismiss = pinchDismissArmed && scale <= 1.01
        pinchDismissArmed = false
        if shouldDismiss { onClose?() }
    }

    /// A finger that lands on a moving picture stops it, and closes nothing.
    func gestureRecognizer(_: UIGestureRecognizer, shouldReceive _: UITouch) -> Bool {
        CACurrentMediaTime() - lastMovedAt > 0.15 && pagerIsStill()
    }

    /// One step back: out of a zoom, then out of the viewer.
    @objc private func handleSingleTap() {
        if isAtMinimumZoom { onClose?() } else { zoomOut() }
    }

    private func zoomOut() {
        zoomScrollView.setZoomScale(zoomScrollView.minimumZoomScale, animated: true)
    }

    @objc private func handleDoubleTap(_ gesture: UITapGestureRecognizer) {
        isAtOpening = false
        if !isAtMinimumZoom {
            zoomOut()
        } else {
            let point = gesture.location(in: imageView)
            let targetScale: CGFloat = 2.5
            let w = zoomScrollView.bounds.width / targetScale
            let h = zoomScrollView.bounds.height / targetScale
            zoomScrollView.zoom(to: CGRect(x: point.x - w / 2, y: point.y - h / 2, width: w, height: h), animated: true)
        }
    }

    @objc private func retryTapped() {
        startLoad()
    }
}
