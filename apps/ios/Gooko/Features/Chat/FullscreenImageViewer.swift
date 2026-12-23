import UIKit

/// One image entry in the conversation's horizontal full-screen gallery.
struct ChatGalleryItem: Sendable {
    /// Where in the conversation it is; empty for one that is not in a message (yet).
    var rowId = ""
    var indexInRow = 0
    let source: ChatImageSource
    /// What is here of a picture the host may not have yet (one still being sent), shown until its file is in.
    var preview: UIImage?
}

/// Telegram / Apple Photos style full-screen horizontal gallery viewer presented directly from UIKit with:
/// - Horizontal paging across all images in the conversation with a 20 pt inter-page gutter and `i / N` glass pill
/// - Hero zoom transition out of the tapped thumbnail and dynamically back into whichever image is active on dismiss
/// - Guaranteed `.lightContent` status bar over the dark backdrop (never black-on-black)
/// - A tap goes one step back: out of a zoom, else out of the viewer; also a vertical drag or pinching the picture small
/// - Per-page double tap & 5x pinch zoom, with the buttons out of the way while zoomed in
/// - What can be done with the picture in one menu, the one its file has everywhere
/// - Seamless background upgrade to 2560 px HD and neighbor preloading
/// - A tall picture opens as wide as the page, at its top, and scrolls (`ImageViewerLayout`)
@MainActor
final class ChatImageViewerController: UIViewController, UICollectionViewDataSource, UICollectionViewDelegate,
    UIGestureRecognizerDelegate
{
    private static let pageGap: CGFloat = 20

    private let appState: AppState
    private let items: [ChatGalleryItem]
    private var currentIndex: Int
    private let initialIndex: Int
    private let initialImage: UIImage?
    private let sourceViewProvider: (ChatGalleryItem) -> ChatImageNodeView?

    private let backdropView = UIView()
    private let flowLayout = UICollectionViewFlowLayout()
    private lazy var pagerView = UICollectionView(frame: .zero, collectionViewLayout: flowLayout)
    private let topScrim = TopGradientView()
    private let topBar = UIView()
    private let closeButton = UIButton(type: .system)
    private let counterPill = UIButton(type: .system)
    private let moreButton = UIButton(type: .system)

    private lazy var dismissPan = UIPanGestureRecognizer(target: self, action: #selector(handleDismissPan(_:)))
    private var doneResetTask: Task<Void, Never>?
    private var prefetchTasks: [Int: Task<Void, Never>] = [:]
    /// Whole pictures, of the current page and the ones beside it.
    private var loadedImages: [Int: UIImage] = [:]

    /// Thumbnail currently hidden via `alpha = 0` during hero open, vertical drag, or hero close.
    /// Never uses `isHidden` because `ChatRowView`'s view pool tracks reuse via `isHidden`.
    private weak var hiddenSourceView: ChatImageNodeView?

    private var lastLaidOutSize: CGSize = .zero
    private var isRelayouting = false
    private var hasAnimatedIn = false
    private var isDismissing = false
    /// While zoomed in, the picture has the screen to itself.
    private var chromeHidden = false
    /// When the pages last moved under a finger or by their own momentum.
    private var lastPagedAt: CFTimeInterval = 0
    private var darkStatusBar = true
    private var dragStartFrame: CGRect = .zero

    init(
        appState: AppState,
        items: [ChatGalleryItem],
        initialIndex: Int,
        initialImage: UIImage? = nil,
        sourceViewProvider: @escaping (ChatGalleryItem) -> ChatImageNodeView? = { _ in nil }
    ) {
        self.appState = appState
        self.items = items
        let clampedIndex = max(0, min(initialIndex, max(0, items.count - 1)))
        self.currentIndex = clampedIndex
        self.initialIndex = clampedIndex
        self.initialImage = initialImage
        self.sourceViewProvider = sourceViewProvider
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .overFullScreen
        modalPresentationCapturesStatusBarAppearance = true
        overrideUserInterfaceStyle = .dark
    }

    /// Shows pictures that are not in a message yet (staged or queued) from SwiftUI, over the keyboard's place.
    static func present(_ items: [ChatGalleryItem], at index: Int, appState: AppState) {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first {
            $0.activationState == .foregroundActive
        }
        guard let window = scene?.keyWindow, let presenter = window.topPresenter else { return }
        window.endEditing(true)
        presenter.present(
            ChatImageViewerController(appState: appState, items: items, initialIndex: index), animated: false)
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
        return loadedImages[currentIndex] ?? preview(at: currentIndex)
    }

    /// What there is of a picture until the whole one is in.
    private func preview(at index: Int) -> UIImage? {
        guard items.indices.contains(index) else { return nil }
        if index == initialIndex, let initialImage { return initialImage }
        return items[index].preview ?? appState.fileCache.anyCachedImage(for: items[index].source.cacheKey)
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
        moreButton.frame = CGRect(x: view.bounds.width - 16 - btnSize, y: 1, width: btnSize, height: btnSize)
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
        doneResetTask?.cancel()
        doneResetTask = nil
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

        configureCircleGlassButton(closeButton, symbol: "xmark", accessibility: L10n.t("common.close"))
        closeButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        configureCircleGlassButton(moreButton, symbol: "ellipsis", accessibility: L10n.t("common.more"))
        moreButton.showsMenuAsPrimaryAction = true

        var pillConfig = UIButton.Configuration.glass()
        pillConfig.baseForegroundColor = .white
        pillConfig.cornerStyle = .capsule
        pillConfig.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12)
        counterPill.configuration = pillConfig
        counterPill.isUserInteractionEnabled = false
        counterPill.alpha = 0
        counterPill.isHidden = items.count <= 1

        [closeButton, moreButton].forEach(topBar.addSubview)
        view.addSubview(counterPill)
    }

    private static func buttonSymbol(_ name: String) -> UIImage? {
        UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold))
    }

    private func configureCircleGlassButton(_ button: UIButton, symbol: String, accessibility: String) {
        var config = UIButton.Configuration.glass()
        config.image = Self.buttonSymbol(symbol)
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        config.contentInsets = .zero
        button.configuration = config
        button.accessibilityLabel = accessibility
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
        let file = currentImage == nil ? nil : currentFile
        moreButton.isHidden = file == nil
        moreButton.menu = file.map { actions.menu(for: $0) }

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
        let targetFrame = restFrame(for: startImage)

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
        let startRect = currentRect ?? activeCell?.imageFrame(in: view) ?? restFrame(for: currentImage)
        let sourceInfo = currentItem.flatMap { sourceFrameInView(for: $0) }

        // A tall picture fades where it is: it may be scrolled far from the top that the thumbnail shows.
        let isTall = currentItem?.source.isTall ?? false
        guard !isTall, let image = currentImage, let sourceInfo, view.bounds.intersects(sourceInfo.frame) else {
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

    /// Where the current picture is when its page opens.
    private func restFrame(for image: UIImage?) -> CGRect {
        ImageViewerLayout(
            page: view.bounds.size, safeArea: view.safeAreaInsets, isTall: currentItem?.source.isTall ?? false
        ).frame(of: image?.size ?? .zero)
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
        let whole = loadedImages[index]
        cell.configure(
            appState: appState,
            source: item.source,
            initialImage: whole ?? preview(at: index),
            isWhole: whole != nil,
            horizontalInset: Self.pageGap / 2,
            pagerIsStill: { [weak self] in
                self.map { CACurrentMediaTime() - $0.lastPagedAt > 0.15 } ?? false
            },
            onClose: { [weak self] in self?.dismissAnimated() },
            onZoomedChange: { [weak self] zoomed in self?.setChromeHidden(zoomed) },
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
        lastPagedAt = CACurrentMediaTime()
        let page = max(0, min(items.count - 1, Int(round(scrollView.contentOffset.x / pageStride))))
        guard page != currentIndex else { return }
        let previousIndex = currentIndex
        currentIndex = page
        if let prevCell = pagerView.cellForItem(at: IndexPath(item: previousIndex, section: 0)) as? ImageGalleryPageCell
        {
            prevCell.resetZoom()
        }
        doneResetTask?.cancel()
        setMoreButtonIcon(done: false)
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

    private func setChromeHidden(_ hidden: Bool) {
        guard !isDismissing, hidden != chromeHidden else { return }
        chromeHidden = hidden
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
        return abs(velocity.y) > abs(velocity.x) && !active.scrolls(toward: velocity.y)
    }

    /// A tall page scrolls only once the drag turned out not to be one that closes the viewer (past its first or last line).
    func gestureRecognizer(
        _ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
        guard gesture === dismissPan, let active = activePageCell() else { return false }
        return active.isTall && active.owns(other)
    }

    @objc private func handleDismissPan(_ gesture: UIPanGestureRecognizer) {
        guard !isDismissing, let active = activePageCell() else { return }
        let translation = gesture.translation(in: view)
        switch gesture.state {
        case .began:
            dragStartFrame = active.imageFrameInScrollView()
            if !active.isTall, let item = currentItem, let sourceInfo = sourceFrameInView(for: item) {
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
            if active.isTall {
                active.applyDrag(CGPoint(x: translation.x * 0.55, y: translation.y), scale: scale)
            } else {
                let w = dragStartFrame.width * scale
                let h = dragStartFrame.height * scale
                let cx = dragStartFrame.midX + translation.x * 0.55
                let cy = dragStartFrame.midY + translation.y
                active.applyDragFrame(
                    CGRect(x: cx - w / 2, y: cy - h / 2, width: w, height: h),
                    cornerRadius: progress * 12
                )
            }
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
                    if active.isTall {
                        active.applyDrag(.zero, scale: 1)
                    } else {
                        active.applyDragFrame(self.dragStartFrame, cornerRadius: 0)
                    }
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

    override func accessibilityPerformEscape() -> Bool {
        dismissAnimated()
        return true
    }

    /// The picture's file, which the menu acts on, not the picture as it was decoded for this screen; nil for
    /// one the host does not have yet.
    private var currentFile: HostFile? { currentItem.flatMap { HostFile(image: $0.source) } }

    private var actions: HostFileActions {
        HostFileActions(
            appState: appState, presenter: { [weak self] in self?.presentedViewController ?? self },
            done: { [weak self] message in self?.showDone(message) })
    }

    private func showDone(_ message: String) {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        UIAccessibility.post(notification: .announcement, argument: message)
        setMoreButtonIcon(done: true)
        doneResetTask?.cancel()
        doneResetTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            guard !Task.isCancelled else { return }
            self?.setMoreButtonIcon(done: false)
        }
    }

    private func setMoreButtonIcon(done: Bool) {
        guard var config = moreButton.configuration else { return }
        config.image = Self.buttonSymbol(done ? "checkmark" : "ellipsis")
        moreButton.configuration = config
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
