import UIKit

/// One image entry in the conversation's horizontal full-screen gallery.
struct ChatGalleryItem: Sendable {
    let rowId: String
    let indexInRow: Int
    let source: ChatImageSource
}

/// Telegram / Apple Photos style full-screen horizontal gallery viewer presented directly from UIKit with:
/// - Horizontal paging across all images in the conversation with a 20 pt inter-page gutter and `i / N` glass pill
/// - Hero zoom transition out of the tapped thumbnail and dynamically back into whichever image is active on dismiss
/// - Guaranteed `.lightContent` status bar over the dark backdrop (never black-on-black)
/// - Single tap to toggle chrome + status bar, per-page double tap & 5x pinch zoom, interactive vertical drag to dismiss
/// - Seamless background upgrade to 2560 px HD and neighbor preloading
@MainActor
final class ChatImageViewerController: UIViewController, UICollectionViewDataSource, UICollectionViewDelegate,
    UIGestureRecognizerDelegate
{
    private static let pageGap: CGFloat = 20

    private let appState: AppState
    private let items: [ChatGalleryItem]
    private var currentIndex: Int
    private let initialImage: UIImage?
    private let sourceViewProvider: (ChatGalleryItem) -> ChatImageNodeView?

    private let backdropView = UIView()
    private let flowLayout = UICollectionViewFlowLayout()
    private lazy var pagerView = UICollectionView(frame: .zero, collectionViewLayout: flowLayout)
    private let topScrim = TopGradientView()
    private let topBar = UIView()
    private let closeButton = UIButton(type: .system)
    private let counterPill = UIButton(type: .system)
    private let copyButton = UIButton(type: .system)
    private let shareButton = UIButton(type: .system)

    private lazy var dismissPan = UIPanGestureRecognizer(target: self, action: #selector(handleDismissPan(_:)))
    private var copyResetTask: Task<Void, Never>?
    private var prefetchTasks: [Int: Task<Void, Never>] = [:]
    private var loadedImages: [Int: UIImage] = [:]

    /// Thumbnail currently hidden via `alpha = 0` during hero open, vertical drag, or hero close.
    /// Never uses `isHidden` because `ChatRowView`'s view pool tracks reuse via `isHidden`.
    private weak var hiddenSourceView: ChatImageNodeView?

    private var lastLaidOutSize: CGSize = .zero
    private var isRelayouting = false
    private var hasAnimatedIn = false
    private var isDismissing = false
    private var chromeHidden = false
    private var darkStatusBar = true
    private var dragStartFrame: CGRect = .zero

    init(
        appState: AppState,
        items: [ChatGalleryItem],
        initialIndex: Int,
        initialImage: UIImage?,
        sourceViewProvider: @escaping (ChatGalleryItem) -> ChatImageNodeView?
    ) {
        self.appState = appState
        self.items = items
        let clampedIndex = max(0, min(initialIndex, max(0, items.count - 1)))
        self.currentIndex = clampedIndex
        self.initialImage = initialImage
        self.sourceViewProvider = sourceViewProvider
        if let initialImage {
            self.loadedImages[clampedIndex] = initialImage
        }
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .overFullScreen
        modalPresentationCapturesStatusBarAppearance = true
        overrideUserInterfaceStyle = .dark
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        darkStatusBar ? .lightContent : .default
    }

    override var prefersStatusBarHidden: Bool {
        chromeHidden
    }

    override var preferredStatusBarUpdateAnimation: UIStatusBarAnimation {
        .fade
    }

    private var currentItem: ChatGalleryItem? {
        items.indices.contains(currentIndex) ? items[currentIndex] : nil
    }

    private var currentImage: UIImage? {
        if let active = activePageCell()?.currentImage { return active }
        if let cached = loadedImages[currentIndex] { return cached }
        if let item = currentItem { return appState.fileCache.anyCachedImage(for: item.source.cacheKey) }
        return nil
    }

    private var pageStride: CGFloat {
        view.bounds.width + Self.pageGap
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear

        backdropView.backgroundColor = .black
        backdropView.alpha = 0
        view.addSubview(backdropView)

        flowLayout.scrollDirection = .horizontal
        flowLayout.minimumLineSpacing = 0
        flowLayout.minimumInteritemSpacing = 0

        pagerView.backgroundColor = .clear
        pagerView.isPagingEnabled = true
        pagerView.showsHorizontalScrollIndicator = false
        pagerView.showsVerticalScrollIndicator = false
        pagerView.contentInsetAdjustmentBehavior = .never
        pagerView.dataSource = self
        pagerView.delegate = self
        pagerView.register(ImageGalleryPageCell.self, forCellWithReuseIdentifier: ImageGalleryPageCell.reuseId)
        pagerView.alpha = 0
        view.addSubview(pagerView)

        dismissPan.delegate = self
        view.addGestureRecognizer(dismissPan)

        configureTopChrome()
        updateCounterAndActions()
        prefetchNeighbors(around: currentIndex)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        backdropView.frame = view.bounds

        let safeTop = view.safeAreaInsets.top
        topScrim.frame = CGRect(x: 0, y: 0, width: view.bounds.width, height: safeTop + 68)
        topBar.frame = CGRect(x: 0, y: safeTop + 6, width: view.bounds.width, height: 44)
        let btnSize: CGFloat = 42
        closeButton.frame = CGRect(x: 16, y: 1, width: btnSize, height: btnSize)
        shareButton.frame = CGRect(x: view.bounds.width - 16 - btnSize, y: 1, width: btnSize, height: btnSize)
        copyButton.frame = CGRect(x: shareButton.frame.minX - 10 - btnSize, y: 1, width: btnSize, height: btnSize)
        layoutCounterPill()

        if view.bounds.size != lastLaidOutSize, view.bounds.width > 0, view.bounds.height > 0 {
            let targetIndex = currentIndex
            isRelayouting = true
            defer { isRelayouting = false }
            lastLaidOutSize = view.bounds.size
            let stride = pageStride
            flowLayout.itemSize = CGSize(width: stride, height: view.bounds.height)
            flowLayout.invalidateLayout()
            pagerView.frame = CGRect(x: -Self.pageGap / 2, y: 0, width: stride, height: view.bounds.height)
            pagerView.layoutIfNeeded()
            if !items.isEmpty {
                pagerView.contentOffset = CGPoint(x: CGFloat(targetIndex) * stride, y: 0)
            }
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !hasAnimatedIn else { return }
        hasAnimatedIn = true
        animateIn()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        copyResetTask?.cancel()
        copyResetTask = nil
        for task in prefetchTasks.values { task.cancel() }
        prefetchTasks.removeAll()
        appState.fileCache.clearPinned()
        restoreHiddenSourceView()
    }

    // MARK: - Chrome setup

    private func configureTopChrome() {
        topScrim.alpha = 0
        topScrim.isUserInteractionEnabled = false
        view.addSubview(topScrim)

        topBar.alpha = 0
        view.addSubview(topBar)

        configureCircleGlassButton(
            closeButton, symbol: "xmark", accessibility: L10n.t("common.close"), action: #selector(closeTapped))
        configureCircleGlassButton(
            copyButton, symbol: "doc.on.doc", accessibility: L10n.t("media.copyImage"), action: #selector(copyTapped))
        configureCircleGlassButton(
            shareButton, symbol: "square.and.arrow.up", accessibility: L10n.t("media.shareImage"),
            action: #selector(shareTapped))

        var pillConfig = UIButton.Configuration.glass()
        pillConfig.baseForegroundColor = .white
        pillConfig.cornerStyle = .capsule
        pillConfig.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12)
        counterPill.configuration = pillConfig
        counterPill.isUserInteractionEnabled = false
        counterPill.alpha = 0
        counterPill.isHidden = items.count <= 1

        [closeButton, copyButton, shareButton].forEach(topBar.addSubview)
        view.addSubview(counterPill)
    }

    private func configureCircleGlassButton(_ button: UIButton, symbol: String, accessibility: String, action: Selector)
    {
        var config = UIButton.Configuration.glass()
        config.image = UIImage(
            systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold))
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        config.contentInsets = .zero
        button.configuration = config
        button.accessibilityLabel = accessibility
        button.addTarget(self, action: action, for: .touchUpInside)
    }

    private func layoutCounterPill() {
        guard !counterPill.isHidden else { return }
        counterPill.sizeToFit()
        let w = max(56, ceil(counterPill.bounds.width))
        let h: CGFloat = 32
        let bottomInset = max(view.safeAreaInsets.bottom, 16)
        counterPill.frame = CGRect(
            x: (view.bounds.width - w) / 2,
            y: view.bounds.height - bottomInset - 10 - h,
            width: w,
            height: h
        )
    }

    private func updateCounterAndActions() {
        let hasImage = currentImage != nil
        copyButton.isHidden = !hasImage
        shareButton.isHidden = !hasImage

        if items.count > 1 {
            counterPill.isHidden = false
            var config = counterPill.configuration ?? UIButton.Configuration.glass()
            var attr = AttributedString("\(currentIndex + 1) / \(items.count)")
            attr.font = .monospacedDigitSystemFont(ofSize: 13, weight: .semibold)
            config.attributedTitle = attr
            counterPill.configuration = config
            layoutCounterPill()
        } else {
            counterPill.isHidden = true
        }
    }

    // MARK: - Hero open & close transitions

    private func setHiddenSourceView(_ view: ChatImageNodeView?) {
        guard hiddenSourceView !== view else { return }
        hiddenSourceView?.alpha = 1
        hiddenSourceView = view
        hiddenSourceView?.alpha = 0
    }

    private func restoreHiddenSourceView() {
        hiddenSourceView?.alpha = 1
        hiddenSourceView = nil
    }

    private func sourceFrameInView(for item: ChatGalleryItem) -> (view: ChatImageNodeView, frame: CGRect)? {
        guard let sourceView = sourceViewProvider(item),
            sourceView.window != nil,
            sourceView.bounds.width > 1,
            sourceView.bounds.height > 1
        else { return nil }
        return (sourceView, sourceView.convert(sourceView.bounds, to: view))
    }

    private func animateIn() {
        view.layoutIfNeeded()
        let startImage = initialImage ?? currentImage
        let targetFrame = fittedFrame(for: startImage)

        guard let image = startImage,
            let item = currentItem,
            let sourceInfo = sourceFrameInView(for: item)
        else {
            pagerView.alpha = 1
            UIView.animate(withDuration: 0.24, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {
                self.backdropView.alpha = 1
                self.topBar.alpha = 1
                self.topScrim.alpha = 1
                self.counterPill.alpha = 1
                self.setNeedsStatusBarAppearanceUpdate()
            }
            return
        }

        setHiddenSourceView(sourceInfo.view)

        let hero = UIImageView(image: image)
        hero.contentMode = .scaleAspectFill
        hero.clipsToBounds = true
        hero.frame = sourceInfo.frame
        hero.layer.cornerRadius = 8
        hero.layer.cornerCurve = .continuous
        view.insertSubview(hero, belowSubview: topScrim)

        let animator = UIViewPropertyAnimator(duration: 0.34, dampingRatio: 0.86) {
            hero.frame = targetFrame
            hero.layer.cornerRadius = 0
            self.backdropView.alpha = 1
            self.topBar.alpha = 1
            self.topScrim.alpha = 1
            self.counterPill.alpha = 1
            self.setNeedsStatusBarAppearanceUpdate()
        }
        animator.addCompletion { [weak self] _ in
            guard let self else { return }
            self.pagerView.alpha = 1
            // The opaque black backdrop covers the list; restore source alpha now so swiping away leaves nothing hidden.
            self.restoreHiddenSourceView()
            hero.removeFromSuperview()
        }
        animator.startAnimation()
    }

    private func dismissAnimated(
        from currentRect: CGRect? = nil, currentCornerRadius: CGFloat = 0, velocity: CGPoint = .zero
    ) {
        guard !isDismissing else { return }
        isDismissing = true
        for task in prefetchTasks.values { task.cancel() }
        prefetchTasks.removeAll()

        // Ensure status bar returns to the underlying chat's style smoothly as the dark backdrop disappears.
        chromeHidden = false
        darkStatusBar = false

        let activeCell = activePageCell()
        let startRect = currentRect ?? activeCell?.imageFrame(in: view) ?? fittedFrame(for: currentImage)
        let sourceInfo = currentItem.flatMap { sourceFrameInView(for: $0) }

        guard let image = currentImage, let sourceInfo, view.bounds.intersects(sourceInfo.frame) else {
            let throwY: CGFloat = abs(velocity.y) > 80 ? max(-240, min(240, velocity.y * 0.16)) : 0
            UIView.animate(withDuration: 0.22, delay: 0, options: .curveEaseIn) {
                self.backdropView.alpha = 0
                self.topBar.alpha = 0
                self.topScrim.alpha = 0
                self.counterPill.alpha = 0
                self.pagerView.alpha = 0
                self.pagerView.transform = CGAffineTransform(translationX: 0, y: throwY).scaledBy(x: 0.88, y: 0.88)
                self.setNeedsStatusBarAppearanceUpdate()
            } completion: { _ in
                self.restoreHiddenSourceView()
                self.dismiss(animated: false)
            }
            return
        }

        setHiddenSourceView(sourceInfo.view)

        let hero = UIImageView(image: image)
        hero.contentMode = .scaleAspectFill
        hero.clipsToBounds = true
        hero.frame = startRect
        hero.layer.cornerRadius = currentCornerRadius
        hero.layer.cornerCurve = .continuous
        view.insertSubview(hero, belowSubview: topScrim)

        pagerView.isHidden = true

        let destination = sourceInfo.frame
        let dy = destination.midY - startRect.midY
        let dx = destination.midX - startRect.midX
        let initialVel = CGVector(
            dx: abs(dx) > 1 ? max(-8, min(8, velocity.x / dx)) : 0,
            dy: abs(dy) > 1 ? max(-8, min(8, velocity.y / dy)) : 0
        )
        let timing = UISpringTimingParameters(dampingRatio: 0.88, initialVelocity: initialVel)
        let animator = UIViewPropertyAnimator(duration: 0.32, timingParameters: timing)
        animator.addAnimations {
            hero.frame = destination
            hero.layer.cornerRadius = 8
            self.backdropView.alpha = 0
            self.topBar.alpha = 0
            self.topScrim.alpha = 0
            self.counterPill.alpha = 0
            self.setNeedsStatusBarAppearanceUpdate()
        }
        animator.addCompletion { [weak self] _ in
            guard let self else { return }
            self.restoreHiddenSourceView()
            hero.removeFromSuperview()
            self.dismiss(animated: false)
        }
        animator.startAnimation()
    }

    private func fittedFrame(for image: UIImage?) -> CGRect {
        guard let size = image?.size, size.width > 0, size.height > 0, view.bounds.width > 0 else {
            return view.bounds
        }
        let scale = min(view.bounds.width / size.width, view.bounds.height / size.height)
        let fitted = CGSize(width: size.width * scale, height: size.height * scale)
        return CGRect(
            x: (view.bounds.width - fitted.width) / 2,
            y: (view.bounds.height - fitted.height) / 2,
            width: fitted.width,
            height: fitted.height
        )
    }

    // MARK: - Pager DataSource & Delegate

    private func activePageCell() -> ImageGalleryPageCell? {
        pagerView.cellForItem(at: IndexPath(item: currentIndex, section: 0)) as? ImageGalleryPageCell
    }

    func collectionView(_: UICollectionView, numberOfItemsInSection _: Int) -> Int {
        items.count
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell
    {
        let cell =
            collectionView.dequeueReusableCell(withReuseIdentifier: ImageGalleryPageCell.reuseId, for: indexPath)
            as! ImageGalleryPageCell
        let index = indexPath.item
        let item = items[index]
        let preview = loadedImages[index] ?? appState.fileCache.anyCachedImage(for: item.source.cacheKey)
        cell.configure(
            appState: appState,
            source: item.source,
            initialImage: preview,
            horizontalInset: Self.pageGap / 2,
            onSingleTap: { [weak self] in self?.toggleChrome() },
            onPinchDismiss: { [weak self] in self?.dismissAnimated() },
            onImageReady: { [weak self] image in
                guard let self else { return }
                if abs(index - self.currentIndex) <= 1 {
                    self.loadedImages[index] = image
                }
                if index == self.currentIndex {
                    self.updateCounterAndActions()
                }
            }
        )
        return cell
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        guard !isRelayouting, scrollView === pagerView, pageStride > 0, !items.isEmpty else { return }
        let page = max(0, min(items.count - 1, Int(round(scrollView.contentOffset.x / pageStride))))
        guard page != currentIndex else { return }
        let previousIndex = currentIndex
        currentIndex = page
        if let prevCell = pagerView.cellForItem(at: IndexPath(item: previousIndex, section: 0)) as? ImageGalleryPageCell
        {
            prevCell.resetZoom()
        }
        copyResetTask?.cancel()
        updateCopyButtonIcon(copied: false)
        updateCounterAndActions()
        evictDistantLoadedImages(keepingAround: page)
        prefetchNeighbors(around: page)
    }

    private func evictDistantLoadedImages(keepingAround index: Int) {
        let keep = (index - 1)...(index + 1)
        for key in Array(loadedImages.keys) where !keep.contains(key) {
            loadedImages.removeValue(forKey: key)
        }
        for key in Array(prefetchTasks.keys) where !keep.contains(key) {
            prefetchTasks.removeValue(forKey: key)?.cancel()
        }
    }

    private func prefetchNeighbors(around index: Int) {
        let candidates = [index - 1, index + 1].filter { items.indices.contains($0) }
        for target in candidates {
            guard loadedImages[target] == nil, prefetchTasks[target] == nil else { continue }
            let source = items[target].source
            let appState = self.appState
            prefetchTasks[target] = Task { [weak self] in
                let image = await Self.loadFullResolution(source: source, appState: appState)
                guard !Task.isCancelled, let self else { return }
                self.prefetchTasks.removeValue(forKey: target)
                if let image, abs(target - self.currentIndex) <= 1 {
                    self.loadedImages[target] = image
                }
            }
        }
    }

    static func loadFullResolution(source: ChatImageSource, appState: AppState) async -> UIImage? {
        switch source {
        case .file(let file):
            return try? await appState.fileCache.image(for: "file:\(file.id)", maxPixelSize: 2560) { _ in
                try await appState.readFileData(fileId: file.id, thumb: false)
            }
        case .fs(let path):
            return try? await appState.fileCache.image(for: "fs:\(path)", maxPixelSize: 2560, persistOnDisk: false) {
                _ in
                try await appState.readFsData(path: path)
            }
        case .pending:
            return nil
        }
    }

    // MARK: - Gestures & Actions

    private func toggleChrome() {
        guard !isDismissing else { return }
        chromeHidden.toggle()
        UIView.animate(withDuration: 0.22, delay: 0, options: [.curveEaseInOut, .allowUserInteraction]) {
            let alpha: CGFloat = self.chromeHidden ? 0 : 1
            self.topBar.alpha = alpha
            self.topScrim.alpha = alpha
            self.counterPill.alpha = alpha
            self.setNeedsStatusBarAppearanceUpdate()
        }
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === dismissPan else { return true }
        guard !isDismissing,
            !pagerView.isDragging,
            !pagerView.isDecelerating,
            let active = activePageCell(),
            active.isAtMinimumZoom
        else { return false }
        let velocity = dismissPan.velocity(in: view)
        return abs(velocity.y) > abs(velocity.x)
    }

    @objc private func handleDismissPan(_ gesture: UIPanGestureRecognizer) {
        guard !isDismissing, let active = activePageCell() else { return }
        let translation = gesture.translation(in: view)
        switch gesture.state {
        case .began:
            dragStartFrame = active.imageFrameInScrollView()
            if let item = currentItem, let sourceInfo = sourceFrameInView(for: item) {
                setHiddenSourceView(sourceInfo.view)
            }
            if !chromeHidden {
                UIView.animate(withDuration: 0.14) {
                    self.topBar.alpha = 0
                    self.topScrim.alpha = 0
                    self.counterPill.alpha = 0
                }
            }
        case .changed:
            let progress = min(1, abs(translation.y) / 260)
            let scale = 1 - progress * 0.20
            let w = dragStartFrame.width * scale
            let h = dragStartFrame.height * scale
            let cx = dragStartFrame.midX + translation.x * 0.55
            let cy = dragStartFrame.midY + translation.y
            active.applyDragFrame(
                CGRect(x: cx - w / 2, y: cy - h / 2, width: w, height: h),
                cornerRadius: progress * 12
            )
            let backdropAlpha = max(0, 1 - progress * 0.95)
            backdropView.alpha = backdropAlpha
            let wantDarkStatus = backdropAlpha > 0.35
            if wantDarkStatus != darkStatusBar {
                darkStatusBar = wantDarkStatus
                UIView.animate(withDuration: 0.16) {
                    self.setNeedsStatusBarAppearanceUpdate()
                }
            }
        case .ended, .cancelled:
            let velocity = gesture.velocity(in: view)
            if gesture.state == .ended, abs(translation.y) > 95 || abs(velocity.y) > 800 {
                let currentRect = active.imageFrame(in: view)
                dismissAnimated(from: currentRect, currentCornerRadius: active.imageCornerRadius, velocity: velocity)
            } else {
                darkStatusBar = true
                let animator = UIViewPropertyAnimator(duration: 0.34, dampingRatio: 0.84) {
                    active.applyDragFrame(self.dragStartFrame, cornerRadius: 0)
                    self.backdropView.alpha = 1
                    let chromeAlpha: CGFloat = self.chromeHidden ? 0 : 1
                    self.topBar.alpha = chromeAlpha
                    self.topScrim.alpha = chromeAlpha
                    self.counterPill.alpha = chromeAlpha
                    self.setNeedsStatusBarAppearanceUpdate()
                }
                animator.addCompletion { [weak self] _ in
                    self?.restoreHiddenSourceView()
                }
                animator.startAnimation()
            }
        default:
            break
        }
    }

    @objc private func closeTapped() {
        dismissAnimated()
    }

    @objc private func copyTapped() {
        guard let image = currentImage else { return }
        UIPasteboard.general.image = image
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        updateCopyButtonIcon(copied: true)
        copyResetTask?.cancel()
        copyResetTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled else { return }
            self?.updateCopyButtonIcon(copied: false)
        }
    }

    private func updateCopyButtonIcon(copied: Bool) {
        guard var config = copyButton.configuration else { return }
        config.image = UIImage(
            systemName: copied ? "checkmark" : "doc.on.doc",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
        )
        copyButton.configuration = config
    }

    @objc private func shareTapped() {
        guard let image = currentImage else { return }
        let sheet = UIActivityViewController(activityItems: [image], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = shareButton
        sheet.popoverPresentationController?.sourceRect = shareButton.bounds
        present(sheet, animated: true)
    }
}

/// One zoomable, lazily HD-upgraded page inside `ChatImageViewerController`'s horizontal pager.
@MainActor
private final class ImageGalleryPageCell: UICollectionViewCell, UIScrollViewDelegate {
    static let reuseId = "ImageGalleryPageCell"

    private let zoomScrollView = UIScrollView()
    private let imageView = UIImageView()
    private let spinner = UIActivityIndicatorView(style: .large)
    private let failureStack = UIStackView()

    private weak var appState: AppState?
    private var source: ChatImageSource?
    private var horizontalInset: CGFloat = 10
    private var loadTask: Task<Void, Never>?
    private var onSingleTap: (() -> Void)?
    private var onPinchDismiss: (() -> Void)?
    private var onImageReady: ((UIImage) -> Void)?
    private var pinchDismissArmed = false

    private(set) var currentImage: UIImage?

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
        spinner.stopAnimating()
        failureStack.isHidden = true
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let viewport = contentView.bounds.insetBy(dx: horizontalInset, dy: 0)
        let sizeChanged = zoomScrollView.frame.size != viewport.size
        zoomScrollView.frame = viewport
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
        horizontalInset: CGFloat,
        onSingleTap: @escaping () -> Void,
        onPinchDismiss: @escaping () -> Void,
        onImageReady: @escaping (UIImage) -> Void
    ) {
        loadTask?.cancel()
        self.appState = appState
        self.source = source
        self.horizontalInset = horizontalInset
        self.onSingleTap = onSingleTap
        self.onPinchDismiss = onPinchDismiss
        self.onImageReady = onImageReady
        self.pinchDismissArmed = false
        self.currentImage = initialImage
        self.imageView.image = initialImage
        self.imageView.layer.cornerRadius = 0
        self.zoomScrollView.zoomScale = 1
        self.failureStack.isHidden = true

        setNeedsLayout()
        layoutIfNeeded()
        layoutRestImage()

        if currentImage == nil { spinner.startAnimating() } else { spinner.stopAnimating() }
        startLoad()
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
                    if !hadImage { self.layoutRestImage() }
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

    private func fittedSize(for image: UIImage?) -> CGSize {
        let bounds = zoomScrollView.bounds.size
        guard let size = image?.size, size.width > 0, size.height > 0, bounds.width > 0, bounds.height > 0 else {
            return bounds
        }
        let scale = min(bounds.width / size.width, bounds.height / size.height)
        return CGSize(width: size.width * scale, height: size.height * scale)
    }

    private func layoutRestImage() {
        let size = fittedSize(for: currentImage)
        imageView.frame = CGRect(origin: .zero, size: size)
        zoomScrollView.contentSize = size
        centerImage()
    }

    private func centerImage() {
        let x = max((zoomScrollView.bounds.width - zoomScrollView.contentSize.width) / 2, 0)
        let y = max((zoomScrollView.bounds.height - zoomScrollView.contentSize.height) / 2, 0)
        imageView.center = CGPoint(
            x: zoomScrollView.contentSize.width / 2 + x,
            y: zoomScrollView.contentSize.height / 2 + y
        )
    }

    func viewForZooming(in _: UIScrollView) -> UIView? {
        imageView
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        centerImage()
        if scrollView.isZooming, scrollView.zoomScale < 0.78 { pinchDismissArmed = true }
    }

    func scrollViewDidEndZooming(_: UIScrollView, with _: UIView?, atScale scale: CGFloat) {
        let shouldDismiss = pinchDismissArmed && scale <= 1.01
        pinchDismissArmed = false
        if shouldDismiss { onPinchDismiss?() }
    }

    @objc private func handleSingleTap() {
        onSingleTap?()
    }

    @objc private func handleDoubleTap(_ gesture: UITapGestureRecognizer) {
        if !isAtMinimumZoom {
            zoomScrollView.setZoomScale(zoomScrollView.minimumZoomScale, animated: true)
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

/// Subtle top gradient scrim so white status bar icons and floating glass buttons stay legible over bright screenshots.
private final class TopGradientView: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }

    override init(frame: CGRect) {
        super.init(frame: frame)
        guard let gradient = layer as? CAGradientLayer else { return }
        gradient.colors = [
            UIColor.black.withAlphaComponent(0.48).cgColor,
            UIColor.black.withAlphaComponent(0.16).cgColor,
            UIColor.clear.cgColor,
        ]
        gradient.locations = [0, 0.65, 1]
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }
}
