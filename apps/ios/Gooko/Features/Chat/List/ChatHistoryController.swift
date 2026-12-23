import Observation
import UIKit
import os

/// The chat history: an upright `UICollectionView` whose rows are laid out off the main thread (Telegram's two-phase
/// layout). It watches the conversation's view model itself, so streaming never re-renders the SwiftUI page.
///
/// Two sets of layouts: `prepared` (computed, possibly ahead of the screen) and `displayed` (what cells, heights and
/// menus use). A commit swaps rows, layouts and heights together, and only when nothing they depend on changed meanwhile.
@MainActor
final class ChatHistoryController: UIViewController, UICollectionViewDataSource, UICollectionViewDataSourcePrefetching,
    UICollectionViewDelegate, UIGestureRecognizerDelegate, ChatRowHost
{
    let appState: AppState
    let viewModel: ConversationViewModel

    /// Assistants whose `@Name` shows as a chip; rows are laid out again when the list changes.
    var mentionTargets: [MentionTarget] = [] {
        didSet { if mentionTargets != oldValue, isViewLoaded { scheduleUpdate() } }
    }
    var bubbleTone: ChatBubbleTone = .session {
        didSet { if bubbleTone != oldValue { syncPaletteIfNeeded() } }
    }
    var isGenerating = false {
        didSet { if isGenerating != oldValue { scheduleUpdate() } }
    }
    /// When the conversation's active run opened (`ConversationInfo.runStartedAt`), while it runs.
    var runStartedAt: Double? = nil {
        didSet { if runStartedAt != oldValue { scheduleUpdate() } }
    }

    var onNearBottomChange: (Bool) -> Void = { _ in }
    /// True only when the reader is right at the oldest loaded edge (controls the subtle top spinner pill).
    var onNearTopEdgeChange: (Bool) -> Void = { _ in }
    /// Near the oldest loaded message with everything laid out: time for an older page (the page decides if it can).
    var onNeedOlder: () -> Void = {}
    var onContinue: () -> Void = {}
    /// The `Dock.next` call a quick reply was just sent for: its buttons stay away unless the send fails.
    var quickReplySent: String?
    var onSelectText: (String) -> Void = { _ in }
    var onSaveAsTask: (String) -> Void = { _ in }
    var onCopied: () -> Void = {}

    private let listLayout = ChatListLayout()
    lazy var collectionView = UICollectionView(frame: .zero, collectionViewLayout: listLayout)
    private let topBlur = ChatEdgeBlurView(edge: .top)
    private let bottomBlur = ChatEdgeBlurView(edge: .bottom)
    private let floatingDatePill = ChatFloatingDatePill()

    /// Displayed rows, oldest first (chronological), with the layouts cells use.
    private(set) var rows: [ChatRow] = []
    private(set) var displayed: [String: ChatRowLayout] = [:]
    /// Computed layouts by row id, with what they were computed from.
    private var prepared: [String: (key: LayoutKey, layout: ChatRowLayout)] = [:]
    /// Some older rows still to come (the first open shows the newest screenful before laying out the rest).
    private var showingPartial = false

    private var expanded = Set<String>()
    private var collapsed = Set<String>()
    /// Step keys of draft disclosures the reader opened, handed to the stored row that replaces the draft.
    private var draftStepKeys = Set<String>()
    private var hadDraft = false
    private var palette = ChatPalette.resolve(UITraitCollection.current)

    private let tailWake = ProcessTailWake()
    private var computing = false
    private var dirty = false
    private var settleWaiters: [CheckedContinuation<Void, Never>] = []
    /// After each commit, once rows, heights and offset are final for it (the scroll lab checks the screen there).
    var onCommit: (() -> Void)?
    private var contextMenuPreview: (indexPath: IndexPath, localPoint: CGPoint)?
    let menuGate = ChatMenuGate()
    private var lastWidth: CGFloat = 0
    private var insets = (top: CGFloat(0), bottom: CGFloat(0))
    /// The bars and the composer have been measured once. The first measure is set at once, not slid in like a keyboard:
    /// a chat swapped in place (the title menu, no push to hide it) would otherwise rise from below.
    private var insetsMeasured = false
    /// Main-thread work per update, for Instruments (os_signpost intervals "prepare" and "commit").
    private static let signposter = OSSignposter(subsystem: "gooko.chat", category: "list")

    /// Following the bottom, reading, gliding back or jumping: what each change keeps still (`ChatReader`).
    private var reader = ChatReader()
    /// Inside `commit`: its own offset changes are not the reader scrolling.
    private var committing = false
    /// Drives `scrollToBottom()` (`reader.mode == .gliding` exactly while it runs). Commits and inset changes leave the
    /// offset to it.
    private lazy var glide = ChatBottomGlide(
        scrollView: collectionView, clock: clock, bottom: { [weak self] in self?.maxOffsetY() ?? 0 }
    ) { [weak self] in
        guard let self else { return }
        let flush = reader.glideLanded()
        reportEdges()
        if flush { scheduleUpdate() }
    }
    private var animatingToBottom: Bool { glide.isRunning }
    /// Gliding to the bottom (the scroll lab tells a glide from a jump by it).
    var isGliding: Bool { glide.isRunning }

    private func startGlide() {
        reader.glideStarted()
        glide.start()
    }

    /// The glide stops short (a finger, a jump, the status bar): the reader is wherever it stopped.
    private func stopGlide() {
        guard glide.isRunning else { return }
        glide.stop()
        reader.scrolled(nearBottom: isNearBottomNow())
    }
    private(set) var nearBottom = true
    private var nearTop = false
    private(set) var nearTopEdge = false
    /// Counts full `reloadData()` calls (used in tests to verify streaming transitions stay incremental).
    private(set) var fullReloadCount = 0
    private var lastStatus: ConnectionStatus?
    private weak var previousPopGestureDelegate: (any UIGestureRecognizerDelegate)?
    private weak var previousContentPopGestureDelegate: (any UIGestureRecognizerDelegate)?
    private var lastKeyboardAnim: (duration: TimeInterval, options: UIView.AnimationOptions, at: CFTimeInterval)?

    private typealias LayoutKey = ChatLayoutKey

    /// The list's own animations run on it: the display's frames, a stepped clock in the scroll lab.
    private let clock: ChatFrameClock

    init(appState: AppState, viewModel: ConversationViewModel, clock: ChatFrameClock = DisplayFrameClock()) {
        self.appState = appState
        self.viewModel = viewModel
        self.clock = clock
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        collectionView.backgroundColor = .clear
        collectionView.contentInsetAdjustmentBehavior = .never
        collectionView.automaticallyAdjustsScrollIndicatorInsets = false
        collectionView.keyboardDismissMode = .interactive
        collectionView.addGestureRecognizer(KeyboardDismissTap())
        collectionView.alwaysBounceVertical = true
        collectionView.scrollsToTop = true
        collectionView.showsVerticalScrollIndicator = true
        // The controller hosts full-screen under SwiftUI bars/composer via `.ignoresSafeArea()` and renders exact
        // progressive blurs sized to `insets`; disable built-in edge effects to avoid double-blurring.
        collectionView.topEdgeEffect.isHidden = true
        collectionView.bottomEdgeEffect.isHidden = true
        collectionView.dataSource = self
        collectionView.prefetchDataSource = self
        collectionView.delegate = self
        collectionView.register(ChatRowCell.self, forCellWithReuseIdentifier: ChatRowCell.reuseId)
        view.addSubview(collectionView)
        view.addSubview(topBlur)
        view.addSubview(bottomBlur)
        view.addSubview(floatingDatePill)
        palette = ChatPalette.resolve(traitCollection, bubbleTone: bubbleTone)
        registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitPreferredContentSizeCategory.self]) {
            (self: ChatHistoryController, _) in
            self.syncPaletteIfNeeded()
        }
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(keyboardWillChangeFrame(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
        observeViewModel()
        observeConnection()
    }

    @objc private func keyboardWillChangeFrame(_ note: Notification) {
        let duration = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? TimeInterval) ?? 0.25
        let rawCurve = (note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt) ?? 7
        let options = UIView.AnimationOptions(rawValue: rawCurve << 16).union([
            .beginFromCurrentState, .allowUserInteraction,
        ])
        lastKeyboardAnim = (duration: duration, options: options, at: CACurrentMediaTime())
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        syncPaletteIfNeeded()
    }

    private func syncPaletteIfNeeded() {
        let resolved = ChatPalette.resolve(traitCollection, bubbleTone: bubbleTone)
        guard resolved != palette else { return }
        palette = resolved
        scheduleUpdate()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // Keep edge and full-screen swipe-back working even when `ChatView` replaces the default back button to show an unread badge.
        if let pop = navigationController?.interactivePopGestureRecognizer, pop.delegate !== self {
            previousPopGestureDelegate = pop.delegate
            pop.delegate = self
            pop.isEnabled = true
        }
        if let contentPop = navigationController?.interactiveContentPopGestureRecognizer, contentPop.delegate !== self {
            previousContentPopGestureDelegate = contentPop.delegate
            contentPop.delegate = self
            contentPop.isEnabled = true
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        floatingDatePill.hideNow()
        // Leaving mid-glide (a back swipe may be cancelled): land, not stop short.
        if animatingToBottom {
            glide.land()
            if reader.glideLanded() { scheduleUpdate() }
        }
        if let pop = navigationController?.interactivePopGestureRecognizer, pop.delegate === self {
            pop.delegate = previousPopGestureDelegate
            previousPopGestureDelegate = nil
        }
        if let contentPop = navigationController?.interactiveContentPopGestureRecognizer, contentPop.delegate === self {
            contentPop.delegate = previousContentPopGestureDelegate
            previousContentPopGestureDelegate = nil
        }
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === navigationController?.interactivePopGestureRecognizer
            || gestureRecognizer === navigationController?.interactiveContentPopGestureRecognizer
        {
            return (navigationController?.viewControllers.count ?? 0) > 1
        }
        return true
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        applyGeometry(frame: view.bounds)
        layoutBlurs()
        if collectionView.bounds.width != lastWidth, collectionView.bounds.width > 0 {
            lastWidth = collectionView.bounds.width
            scheduleUpdate()
        }
    }

    private static let edgeFadeLength: CGFloat = 14
    private static let edgeRestInset: CGFloat = 16

    private func layoutBlurs() {
        let fade = Self.edgeFadeLength
        let topFrame = CGRect(x: 0, y: 0, width: view.bounds.width, height: insets.top + fade)
        // Down to the view's bottom edge, however tall the composer area grows (queue, notes, a decision bar).
        let bottomFrame = CGRect(
            x: 0, y: view.bounds.height - insets.bottom - fade, width: view.bounds.width, height: insets.bottom + fade)
        if topBlur.frame != topFrame { topBlur.frame = topFrame }
        if bottomBlur.frame != bottomFrame { bottomBlur.frame = bottomFrame }
        if topBlur.fadeLength != fade { topBlur.fadeLength = fade }
        if bottomBlur.fadeLength != fade { bottomBlur.fadeLength = fade }
        let pillSize = floatingDatePill.sizeThatFits(CGSize(width: view.bounds.width - 32, height: 28))
        floatingDatePill.bounds = CGRect(origin: .zero, size: pillSize)
        floatingDatePill.center = CGPoint(x: view.bounds.midX, y: insets.top + 8 + pillSize.height / 2)
    }

    private func minOffsetY() -> CGFloat {
        -collectionView.contentInset.top
    }

    private func maxOffsetY() -> CGFloat {
        let inset = collectionView.contentInset
        return max(
            -inset.top, listLayout.collectionViewContentSize.height + inset.bottom - collectionView.bounds.height)
    }

    /// Visual top (bars) and bottom (composer, keyboard) insets.
    func setInsets(top: CGFloat, bottom: CGFloat) {
        insets = (top, bottom)
        layoutBlurs()
        let animated = insetsMeasured
        if top > 0 || bottom > 0 { insetsMeasured = true }
        // Keep the first and last messages clear of the stronger upper/lower blur zone without excess blank padding.
        applyGeometry(
            insets: UIEdgeInsets(
                top: top + Self.edgeRestInset, left: 0, bottom: bottom + Self.edgeRestInset + 6, right: 0),
            animated: animated)
    }

    /// Insets (bars, composer, keyboard, the queue dock) and the list's frame (rotation, split view) change here, and
    /// only here: a following reader keeps the bottom, a reader reading keeps the passage.
    private func applyGeometry(insets newInsets: UIEdgeInsets? = nil, frame: CGRect? = nil, animated: Bool = true) {
        let old = collectionView.contentInset
        let inset = newInsets ?? old
        let newFrame = frame ?? collectionView.frame
        guard inset != old || newFrame != collectionView.frame else { return }
        let stick = (reader.sticksToBottom || rows.isEmpty) && !collectionView.isTracking
        let topDelta = inset.top - old.top
        let bottomDelta = inset.bottom - old.bottom
        let change = {
            if self.collectionView.frame != newFrame { self.collectionView.frame = newFrame }
            self.collectionView.contentInset = inset
            self.collectionView.verticalScrollIndicatorInsets = UIEdgeInsets(
                top: self.insets.top + 8, left: 0, bottom: self.insets.bottom + 8, right: 0)
            if stick {
                if !self.animatingToBottom { self.collectionView.contentOffset.y = self.maxOffsetY() }
            } else if !self.collectionView.isTracking {
                // Keep the currently read passage clear when top bars change or the keyboard rises over the bottom,
                // and give the same distance back when it goes down: up and down again leaves the passage where it was.
                var adjusted = self.collectionView.contentOffset.y
                if abs(topDelta) > 1 { adjusted -= topDelta }
                if abs(bottomDelta) > 1 { adjusted += bottomDelta }
                adjusted = min(max(adjusted, -inset.top), self.maxOffsetY())
                if adjusted != self.collectionView.contentOffset.y { self.collectionView.contentOffset.y = adjusted }
            }
        }
        // Sync large bottom inset changes with the actual keyboard curve, but never fight an active finger drag.
        if animated, abs(bottomDelta) > 40, view.window != nil, !collectionView.isTracking {
            let kb = lastKeyboardAnim.flatMap { CACurrentMediaTime() - $0.at < 0.25 ? $0 : nil }
            let duration = kb?.duration ?? 0.25
            let options = kb?.options ?? [.curveEaseOut, .beginFromCurrentState, .allowUserInteraction]
            UIView.animate(withDuration: duration, delay: 0, options: options, animations: change)
        } else {
            change()
        }
    }

    // MARK: Observation

    private var wasLoadingHistory = false

    private func observeViewModel() {
        let loadingHistory = withObservationTracking {
            _ = viewModel.displayItems
            _ = viewModel.draftSegments
            _ = viewModel.state
            _ = viewModel.loaded
            _ = viewModel.snapshotTick
            _ = viewModel.pendingNotes
            _ = viewModel.sending
            _ = viewModel.queuedMessages
            _ = viewModel.handoff
            return viewModel.loadingHistory
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                self?.observeViewModel()
                self?.scheduleUpdate()
            }
        }
        // A page request that ended without a page (failed, timed out): still near the top, so ask again shortly.
        // A page that did arrive asks by itself once it is on screen (commit).
        if wasLoadingHistory, !loadingHistory {
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(1))
                guard let self, self.nearTop, !self.showingPartial, !self.viewModel.loadingHistory else { return }
                self.onNeedOlder()
            }
        }
        wasLoadingHistory = loadingHistory
    }

    /// Back online: images that failed meanwhile try again.
    private func observeConnection() {
        let status = withObservationTracking {
            appState.connectionStatus
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in self?.observeConnection() }
        }
        // A page asked for offline needs nothing here: AppState keeps it until it can be answered (EarlierHistory).
        if status == .connected, lastStatus != nil, lastStatus != .connected {
            for cell in collectionView.visibleCells {
                (cell as? ChatRowCell)?.rowView.retryFailedImages()
            }
        }
        lastStatus = status
    }

    // MARK: Update pipeline

    private var stepNames = StepNames()
    private var rowImageVersions: [String: Int] = [:]
    private var pendingImageKeys: Set<String> = []

    private func makeKey(_ row: ChatRow, width: CGFloat, liveStartedAt: Double?) -> LayoutKey {
        let nowMs = Date().timeIntervalSince1970 * 1000
        return LayoutKey(
            id: row.id, kind: row.kind,
            expanded: row.expansionKeys.filter(expanded.contains),
            collapsed: row.expansionKeys.filter(collapsed.contains),
            tails: ProcessLive.tailIds(now: nowMs, steps: row.liveSteps),
            width: width, isDark: palette.isDark, bubbleTone: palette.bubbleTone,
            contentSizeCategory: palette.typography.contentSizeCategory,
            // Only rows a picture has loaded for have a version; skip scanning every other row's text for one.
            imageVersion: rowImageVersions[row.id].map { row.showsImages ? $0 : 0 } ?? 0,
            ownerTodo: row.ownerTodo, quickReplies: row.quickReplies, decisionAnswers: row.decisionAnswers,
            isLatestTurn: row.isLatestTurn, settled: row.settled, pendingNote: row.pendingNote,
            indicatorBelow: row.indicatorBelow,
            lead: ProcessLive.leadThought(row.stored, expanded: expanded),
            names: row.refNames(stepNames), mentions: mentionTargets, language: L10n.currentLanguage,
            elapsedSec: row.elapsedSeconds(nowMs: nowMs, startedAt: liveStartedAt)
        )
    }

    private func buildRows() -> [ChatRow] {
        // Gooko and long-term assistants compact on their own (docs/memory.md): the summary is theirs, and the compacting
        // shows only while something waits on it (a running turn, a message sent meanwhile).
        let longTerm = viewModel.isLongTerm
        let outgoing = viewModel.outgoing
        let waiting =
            isGenerating || !viewModel.queuedMessages.isEmpty || !viewModel.handoff.isEmpty || !outgoing.isEmpty
        let items =
            longTerm
            ? viewModel.displayItems.filter { if case .compaction = $0 { false } else { true } }
            : viewModel.displayItems
        let info = appState.conversations.first { $0.id == viewModel.id } ?? viewModel.info
        // Nobody is there to take a note or a quick reply any more.
        let readOnly = info?.isReadOnly == true
        let shownPending = readOnly ? [] : viewModel.pendingNotes
        let next = readOnly ? nil : viewModel.dockNext
        var rows = ChatRow.rows(
            items: items, draft: viewModel.draftSegments, isGenerating: isGenerating,
            isCompacting: viewModel.state.isCompacting && (!longTerm || waiting),
            compactionReason: viewModel.state.compactionReason, retry: viewModel.state.retry,
            atLatest: !viewModel.anchorHasNewer, pendingNotes: shownPending,
            // A coding session has no one to name: it takes its notes with the next message.
            assistantName: info?.kind == "session" ? nil : (info?.title ?? "Gooko"), sending: outgoing,
            next: next,
            replySent: next.map { $0.callId == quickReplySent } ?? false,
            waitingForAnswer: isGenerating && viewModel.pendingDecisions?.inTurn == true)
        // What waits at the tail while the conversation compacts says so (it goes in once that ends).
        if viewModel.state.isCompacting {
            for index in rows.indices where rows[index].id.hasPrefix("sending-") {
                rows[index].pendingNote = L10n.t("queue.afterCompaction")
            }
        }
        return rows
    }

    /// Resolves once the view model's latest change is on screen: no layout pass running or queued. Changes waiting for
    /// the reader's scroll to end count as settled.
    func settled() async {
        while true {
            // Observation reaches `scheduleUpdate` through a main-actor task: let a change just made get there first.
            for _ in 0..<4 { await Task.yield() }
            if !computing, !dirty { return }
            await withCheckedContinuation { settleWaiters.append($0) }
        }
    }

    private func resumeSettled() {
        guard !computing, !dirty, !settleWaiters.isEmpty else { return }
        let waiters = settleWaiters
        settleWaiters = []
        for waiter in waiters { waiter.resume() }
    }

    /// Builds rows (cheap, main thread), lays out the ones that changed in the background, then commits them while
    /// keeping the reader's position. One computation at a time; changes during it coalesce into one more pass.
    func scheduleUpdate() {
        guard isViewLoaded, collectionView.bounds.width > 0 else { return }
        if computing {
            dirty = true
            return
        }
        let signpost = Self.signposter.beginInterval("prepare")
        defer { Self.signposter.endInterval("prepare", signpost) }
        let width = collectionView.bounds.width
        let allRows = buildRows()
        stepNames = StepNames(
            conversations: appState.conversations, assistants: appState.assistants, projects: appState.projects)
        adoptDraftExpansion(allRows)
        // A first open shows the newest screenful first, then prepends the rest above the visible area
        // (skip partial batching when a search jump target is pending so we never flash the bottom before jumping).
        let showing =
            rows.isEmpty && reader.jumpTarget == nil && allRows.count > 12 ? Array(allRows.suffix(10)) : allRows
        let partial = showing.count < allRows.count

        let liveStartedAt = viewModel.liveTurnStartedAt(runStartedAt: runStartedAt)
        var missing: [(ChatRow, LayoutKey)] = []
        for row in showing {
            let key = makeKey(row, width: width, liveStartedAt: liveStartedAt)
            if prepared[row.id]?.key != key { missing.append((row, key)) }
        }
        tailWake.schedule(showing, liveStartedAt: liveStartedAt) { [weak self] in self?.scheduleUpdate() }
        let keep = Set(allRows.map(\.id))
        // A message just sent is laid out here (about a millisecond) rather than after a trip through a background task,
        // so it shows in the frame the composer empties. Its text is drawn in the background as before: the bubble fades in
        // while it is (drawing it here would hold this frame for longer than the trip it saves).
        if !missing.isEmpty, missing.count <= 2, missing.allSatisfy({ $0.0.id.hasPrefix("sending-") }) {
            let scale = traitCollection.displayScale
            for (row, key) in missing {
                let context = ChatLayoutContext(
                    width: width, palette: palette, expanded: expanded, collapsed: collapsed, tails: Set(key.tails),
                    names: stepNames, mentions: key.mentions, elapsedSec: key.elapsedSec)
                let layout = ChatRowLayoutEngine.layout(row, context: context)
                for text in Self.texts(in: layout) { ChatTextRenderer.shared.render(text, scale: scale) }
                prepared[key.id] = (key, layout)
            }
            missing = []
        }
        if missing.isEmpty {
            commit(showing, partial: partial, keep: keep)
            if partial { scheduleUpdate() }
            return
        }

        computing = true
        let palette = palette
        let expanded = expanded
        let collapsed = collapsed
        let names = stepNames
        let scale = traitCollection.displayScale
        let preferBottom = reader.sticksToBottom || nearBottom
        // Pre-render the part near the screen of every row on screen or about to appear, off the main thread: the first
        // screenful, the streaming answer, a disclosure toggled, rows prepended or appended.
        let span = max(collectionView.bounds.height, 850) + ChatHistoryController.prerenderMargin
        var onScreen: [String: ChatPrerenderRegion] = [:]
        if rows.isEmpty {
            for row in showing.suffix(8) { onScreen[row.id] = .bottom(span) }
        } else {
            for indexPath in collectionView.indexPathsForVisibleItems where rows.indices.contains(indexPath.item) {
                onScreen[rows[indexPath.item].id] = region(ofRowAt: indexPath.item)
            }
            if preferBottom {
                for row in showing.suffix(2) { onScreen[row.id] = .bottom(span) }
            }
            if showing.count > rows.count, showing.suffix(rows.count).map(\.id) == rows.map(\.id) {
                let added = showing.count - rows.count
                for row in showing[max(0, added - 10)..<added] { onScreen[row.id] = .bottom(span) }
            } else if showing.count > rows.count, rows.count > 1,
                showing.suffix(rows.count - 1).map(\.id) == rows.dropFirst().map(\.id)
            {
                let added = showing.count - (rows.count - 1)
                for row in showing[max(0, added - 10)..<added] { onScreen[row.id] = .bottom(span) }
            } else if showing.count > rows.count, showing.prefix(rows.count).map(\.id) == rows.map(\.id) {
                for row in showing[rows.count...] where onScreen[row.id] == nil { onScreen[row.id] = .top(span) }
            }
        }
        Task.detached(priority: .userInitiated) { [missing, onScreen] in
            var computed: [(ChatRowLayout, LayoutKey)] = []
            for (row, key) in missing {
                let context = ChatLayoutContext(
                    width: width, palette: palette, expanded: expanded, collapsed: collapsed, tails: Set(key.tails),
                    names: names, mentions: key.mentions, elapsedSec: key.elapsedSec)
                let layout = ChatRowLayoutEngine.layout(row, context: context)
                if let region = onScreen[row.id] { Self.prerenderSync(layout, scale: scale, region: region) }
                computed.append((layout, key))
            }
            let result = computed
            await MainActor.run { [weak self] in
                guard let self else { return }
                self.computing = false
                let arrivedImageKeys = self.pendingImageKeys
                self.pendingImageKeys.removeAll(keepingCapacity: true)
                for (layout, key) in result {
                    self.prepared[key.id] = (key, layout)
                    if arrivedImageKeys.contains(where: { layout.containsImage(cacheKey: $0) }) {
                        self.rowImageVersions[key.id, default: 0] += 1; self.dirty = true
                    }
                }
                // Commit what was computed only if it still matches (width, appearance, expansion, image sizes):
                // otherwise the next pass recomputes. A streaming draft that changed meanwhile still commits its
                // consistent older snapshot, so the answer keeps moving even when each pass is slower than a token.
                let current = self.isCurrent(showing)
                if current.commit {
                    self.commit(showing, partial: partial, keep: keep)
                }
                if self.dirty || partial || !current.exact {
                    self.dirty = false
                    self.scheduleUpdate()
                }
                self.resumeSettled()
            }
        }
    }

    /// Whether a computed snapshot may be shown: every row still exists in the view model now, with the same content and
    /// the same width, appearance, disclosures and image sizes. The live rows (the streaming draft, and the stored turn
    /// it continues) are the exception to "same content": an older snapshot of them may show (so the answer keeps moving
    /// when layout is slower than the tokens), as long as everything else about it still matches.
    private func isCurrent(_ snapshot: [ChatRow]) -> (commit: Bool, exact: Bool) {
        let width = collectionView.bounds.width
        let latest = Dictionary(buildRows().map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let liveStartedAt = viewModel.liveTurnStartedAt(runStartedAt: runStartedAt)
        var exact = true
        for row in snapshot {
            guard let now = latest[row.id], let prepared = prepared[row.id] else { return (false, false) }
            let key = makeKey(now, width: width, liveStartedAt: liveStartedAt)
            if prepared.key == key { continue }
            exact = false
            let sameInputs =
                prepared.key.width == key.width && prepared.key.isDark == key.isDark
                && prepared.key.bubbleTone == key.bubbleTone
                && prepared.key.expanded == key.expanded && prepared.key.collapsed == key.collapsed
                && prepared.key.tails == key.tails
                && prepared.key.imageVersion == key.imageVersion && prepared.key.mentions == key.mentions
                && prepared.key.language == key.language
            // The live turn's stored row also changes as the draft's steps join its timeline.
            guard row.id == "live-draft" || row.isLiveWorking, sameInputs else { return (false, false) }
        }
        return (true, exact)
    }

    /// What an update keeps still, measured before anything moves.
    private enum Anchor {
        case bottom
        /// Candidate rows with each one's top distance from `contentOffset.y`: the first one still present wins.
        case rows([(id: String, distance: CGFloat)])

        var isBottom: Bool {
            if case .bottom = self { true } else { false }
        }
    }

    private func commit(_ newRows: [ChatRow], partial: Bool, keep: Set<String>) {
        #if DEBUG
        assert((reader.mode == .gliding) == glide.isRunning, "the reader and the glide disagree")
        #endif
        let signpost = Self.signposter.beginInterval("commit")
        defer { Self.signposter.endInterval("commit", signpost) }
        let oldIds = rows.map(\.id)
        let newIds = newRows.map(\.id)
        let change = ChatRowChange(oldIds, newIds)
        let intent = reader.intent(
            topOnly: change.topOnly, fingerDown: collectionView.isTracking,
            moving: collectionView.isDragging || collectionView.isDecelerating)
        // Reading mid-fling: changes below the reader (a streaming answer) wait for the fling to end, so the offset is
        // never corrected under a moving finger. Older history at the top goes in at once.
        if intent == .wait {
            resumeSettled()
            return
        }
        let anchor = snapshot(intent)
        committing = true
        defer { committing = false }
        let reload = change.unrelated || collectionView.numberOfItems(inSection: 0) != oldIds.count

        // Before any layout or offset change: a scroll callback during this commit must already see it.
        showingPartial = partial
        rows = newRows
        displayed = Dictionary(
            uniqueKeysWithValues: newRows.compactMap { row in prepared[row.id].map { (row.id, $0.layout) } })
        listLayout.heights = newRows.map { displayed[$0.id]?.height ?? 0 }
        listLayout.gaps = newRows.map(\.gapAbove)

        // New rows at the end of a followed list (a message sent or stored, the turn's working block) glide in from
        // below; everything else lands in this same layout pass, before any cell is laid out where it will not stay.
        var target = self.target(for: anchor)
        let glideIn =
            intent == .followBottom && !reload && !change.same && change.prefix > 0 && view.window != nil
            && !UIAccessibility.isReduceMotionEnabled && (target ?? 0) > collectionView.contentOffset.y + 0.5
        if glideIn { target = nil }
        if reload {
            fullReloadCount += 1
            collectionView.reloadData()
            if let target { collectionView.contentOffset.y = target }
            collectionView.layoutIfNeeded()
        } else {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            UIView.performWithoutAnimation {
                let deleted = change.deleted
                let inserted = change.inserted
                if deleted.isEmpty, inserted.isEmpty {
                    listLayout.invalidateLayout()
                } else {
                    // UIKit asks the layout where to put the offset while it inserts: there, so the cells on screen
                    // stay mounted and a fling in progress keeps its momentum.
                    listLayout.pendingTargetY = target ?? collectionView.contentOffset.y
                    collectionView.performBatchUpdates {
                        if !deleted.isEmpty { collectionView.deleteItems(at: deleted) }
                        if !inserted.isEmpty { collectionView.insertItems(at: inserted) }
                    }
                    listLayout.pendingTargetY = nil
                }
                if let target, abs(collectionView.contentOffset.y - target) > 0.5 {
                    if anchor.isBottom {
                        // Also cancels a UIKit scroll animation in flight (a search jump).
                        collectionView.setContentOffset(CGPoint(x: 0, y: target), animated: false)
                    } else {
                        // Through the bounds: a fling in progress keeps its momentum.
                        collectionView.bounds.origin.y = target
                    }
                }
                collectionView.layoutIfNeeded()
                for indexPath in collectionView.indexPathsForVisibleItems {
                    if let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell {
                        configure(cell, at: indexPath.item)
                    }
                }
            }
            CATransaction.commit()
            if reader.sticksToBottom, !change.topOnly { animateSent(change.inserted) }
        }
        if glideIn { startGlide() }
        if case .rows = anchor { reader.held(nearBottom: isNearBottomNow()) }

        updateStrips(force: true)
        let reveal = reader.committed()
        if !partial, let jumpId = reader.jumpTarget, let resolved = resolvedRowId(for: jumpId) {
            scrollToRowAndPulse(id: resolved, animated: true)
        } else if let reveal {
            revealTop(of: reveal)
        }
        prepared = prepared.filter { keep.contains($0.key) }
        reportEdges()
        renderAhead(force: oldIds != newIds)
        // Still near the oldest message once a page is on screen: ask for the next one.
        if nearTop, !partial { onNeedOlder() }
        onCommit?()
        resumeSettled()
    }

    /// A message the reader just sent rises into place.
    private func animateSent(_ inserted: [IndexPath]) {
        guard view.window != nil, !UIAccessibility.isReduceMotionEnabled else { return }
        for indexPath in inserted where rows.indices.contains(indexPath.item) {
            guard case .user = rows[indexPath.item].kind,
                let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell
            else { continue }
            let target = cell.rowView
            target.alpha = 0
            target.transform = CGAffineTransform(translationX: 0, y: 14).scaledBy(x: 0.97, y: 0.97)
            UIView.animate(
                withDuration: 0.24, delay: 0, usingSpringWithDamping: 0.86, initialSpringVelocity: 0.2,
                options: [.allowUserInteraction]
            ) {
                target.alpha = 1
                target.transform = .identity
            }
        }
    }

    /// Tight distance for user-gesture unpin/re-pin so a light upward drag immediately pauses streaming auto-follow.
    private static let stickThreshold: CGFloat = 24
    /// Distance from bottom before showing the floating scroll-to-bottom button (avoids popping up on small nudges).
    private static let buttonShowThreshold: CGFloat = 120
    /// Hysteresis distance to hide the button smoothly as the reader scrolls back near the bottom.
    private static let buttonHideThreshold: CGFloat = 48

    private func isNearBottomNow() -> Bool {
        collectionView.contentOffset.y >= maxOffsetY() - Self.stickThreshold
    }

    /// The anchor for an intent, from the rows as they are on screen now.
    private func snapshot(_ intent: ChatReader.Intent) -> Anchor {
        guard case .hold(let held) = intent, !rows.isEmpty else { return .bottom }
        let offset = collectionView.contentOffset.y
        if let held, let index = rows.firstIndex(where: { $0.id == held }), let frame = listLayout.frame(at: index) {
            return .rows([(held, frame.minY - offset)])
        }
        let visible = collectionView.indexPathsForVisibleItems.map(\.item).sorted()
        let candidates = visible.compactMap { index -> (id: String, distance: CGFloat)? in
            guard rows.indices.contains(index), let frame = listLayout.frame(at: index) else { return nil }
            return (rows[index].id, frame.minY - offset)
        }
        // Nothing on screen to hold (not laid out yet): the offset stays.
        // Rows that start below the top bar first: the reader reads those. A row cut off at the top edge growing (a picture
        // learning its size, larger text) then grows into what is already scrolled past instead of pushing them down.
        let readTop = collectionView.adjustedContentInset.top
        let ordered = candidates.filter { $0.distance >= readTop } + candidates.filter { $0.distance < readTop }
        return .rows(ordered)
    }

    /// Where the offset goes for an anchor, from the new heights (before the collection view lays anything out).
    private func target(for anchor: Anchor) -> CGFloat? {
        let tops = ChatListLayout.tops(heights: listLayout.heights, gaps: listLayout.gaps)
        let inset = collectionView.contentInset
        let minY = -inset.top
        let maxY = max(minY, tops.content + inset.bottom - collectionView.bounds.height)
        switch anchor {
        case .bottom:
            return maxY
        case .rows(let candidates):
            for candidate in candidates {
                guard let id = successor(of: candidate.id), let index = rows.firstIndex(where: { $0.id == id }) else {
                    continue
                }
                return min(max(tops.rows[index] - candidate.distance, minY), maxY)
            }
            return nil
        }
    }

    /// The row an earlier row became: the streaming draft becomes the stored message in the same place (the last row,
    /// if it is an answer; a draft cleared without one has none).
    private func successor(of id: String) -> String? {
        guard id == "live-draft", !rows.contains(where: { $0.id == id }) else { return id }
        guard let last = rows.last, case .assistant = last.kind else { return nil }
        return last.id
    }

    /// After collapsing a long message from its end: if its top is above the screen, bring it back to the top edge.
    private func revealTop(of id: String) {
        guard let index = rows.firstIndex(where: { $0.id == id }), let frame = listLayout.frame(at: index) else {
            return
        }
        let visibleTop = collectionView.contentOffset.y + collectionView.contentInset.top
        guard frame.minY < visibleTop else { return }
        let target = frame.minY - collectionView.contentInset.top - 8
        collectionView.setContentOffset(CGPoint(x: 0, y: min(max(target, minOffsetY()), maxOffsetY())), animated: true)
    }

    /// A disclosure opened on the streaming draft stays open on the stored message that replaces it; once the draft is
    /// gone, its keys are cleared either way (the next turn reuses the same draft ids).
    private func adoptDraftExpansion(_ newRows: [ChatRow]) {
        // When a finished multi-round turn folds multiple `proc:<turnId>-proc-*` segments into the first one,
        // carry over any open expansion key from a later segment so the reader's open disclosure stays open.
        for row in newRows {
            guard case .assistant(let segments, _, _, _, false, _, true, _) = row.kind,
                case .process(let foldedId, _) = segments.first
            else { continue }
            let prefix = "proc:\(row.id)-proc-"
            let foldedKey = "proc:\(foldedId)"
            let staleKeys = expanded.filter { $0.hasPrefix(prefix) && $0 != foldedKey }
            if !staleKeys.isEmpty {
                expanded.subtract(staleKeys)
                expanded.insert(foldedKey)
            }
        }
        // Prune collapse overrides once a segment is no longer an auto-open tail (streaming or latest stopped/cut).
        if !collapsed.isEmpty {
            let autoKeys = Set(newRows.compactMap(\.autoOpenProcessKey))
            collapsed = collapsed.intersection(autoKeys)
        }
        let draft = newRows.last { $0.id == "live-draft" }
        defer { hadDraft = draft != nil }
        if let draft, case .assistant(let segments, _, _, _, _, _, _, _) = draft.kind {
            var keys = Set<String>()
            for case .process(let id, let steps) in segments where expanded.contains("proc:\(id)") {
                keys.formUnion(steps.map(Self.stepKey))
            }
            if !keys.isEmpty || !expanded.contains(where: { $0.hasPrefix("proc:draft-") }) { draftStepKeys = keys }
            return
        }
        guard hadDraft else { return }
        if !draftStepKeys.isEmpty,
            let newest = newRows.last(where: { if case .assistant = $0.kind { true } else { false } }),
            case .assistant(let segments, _, _, _, _, _, _, _) = newest.kind
        {
            for case .process(let id, let steps) in segments
            where steps.contains(where: { draftStepKeys.contains(Self.stepKey($0)) }) {
                expanded.insert("proc:\(id)")
            }
        }
        if expanded.remove("proc:triggers:live-draft") != nil,
            let newest = newRows.last(where: { if case .assistant = $0.kind { true } else { false } })
        {
            expanded.insert("proc:triggers:\(newest.id)")
        }
        expanded = expanded.filter { !$0.hasPrefix("proc:draft-") && !$0.hasPrefix("tool:draft-") }
        draftStepKeys = []
    }

    private static func stepKey(_ step: ProcessStep) -> String {
        switch step {
        case .thinking(_, let text): "t:" + text
        case .narration(_, let text): "n:" + text
        case .tool(let id, _, _, _, _, _, _):
            "c:" + (id.hasPrefix("draft-tool-") ? String(id.dropFirst("draft-tool-".count)) : id)
        }
    }

    // MARK: Commands

    func scrollToBottom() {
        // A glide already running just goes on toward the new bottom (`start` is a no-op then).
        if UIAccessibility.isReduceMotionEnabled {
            glide.stop()
            collectionView.setContentOffset(CGPoint(x: 0, y: maxOffsetY()), animated: false)
            if reader.snappedToBottom() { scheduleUpdate() }
        } else {
            startGlide()
        }
        reportEdges()
    }

    private func resolvedRowId(for id: String) -> String? {
        rows.first(where: { $0.id == id || $0.absorbedIds.contains(id) })?.id
    }

    /// Scrolls smoothly to center a specific row (used by global & in-conversation search jump) and flashes a subtle highlight.
    func jumpToRow(id: String) {
        stopGlide()
        if !computing, !showingPartial, let resolved = resolvedRowId(for: id) {
            scrollToRowAndPulse(id: resolved, animated: true)
        } else {
            reader.jump(to: id)
            scheduleUpdate()
        }
    }

    private func scrollToRowAndPulse(id: String, animated: Bool) {
        guard let index = rows.firstIndex(where: { $0.id == id }),
            let frame = listLayout.frame(at: index)
        else { return }
        glide.stop()
        reader.jumpLanded()
        let visibleHeight = max(
            1, collectionView.bounds.height - collectionView.contentInset.top - collectionView.contentInset.bottom)
        // Tall messages land near their top so the reader isn't dropped into the middle of a long reply.
        let desiredY =
            frame.height > visibleHeight * 0.75
            ? frame.minY - collectionView.contentInset.top - 16
            : frame.midY - collectionView.contentInset.top - visibleHeight * 0.45
        let clampedY = min(max(desiredY, minOffsetY()), maxOffsetY())
        collectionView.setContentOffset(CGPoint(x: 0, y: clampedY), animated: animated)
        reportEdges()
        DispatchQueue.main.asyncAfter(deadline: .now() + (animated ? 0.28 : 0.05)) { [weak self] in
            guard let self else { return }
            // Look up the live cell by row ID (not captured index) so concurrent history prepends never highlight the wrong cell.
            if let cell = self.collectionView.visibleCells.compactMap({ $0 as? ChatRowCell }).first(where: {
                $0.rowView.currentRowId == id
            }) {
                cell.pulseHighlight()
            }
        }
    }

    // MARK: Data source

    func collectionView(_: UICollectionView, numberOfItemsInSection _: Int) -> Int {
        rows.count
    }

    func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell
    {
        let cell =
            collectionView.dequeueReusableCell(withReuseIdentifier: ChatRowCell.reuseId, for: indexPath) as! ChatRowCell
        configure(cell, at: indexPath.item)
        return cell
    }

    /// Draws the text of rows about to scroll into view, off the main thread.
    func collectionView(_: UICollectionView, prefetchItemsAt indexPaths: [IndexPath]) {
        let scale = traitCollection.displayScale
        for indexPath in indexPaths where rows.indices.contains(indexPath.item) {
            guard let layout = displayed[rows[indexPath.item].id] else { continue }
            prerender(layout, scale: scale, region: region(ofRowAt: indexPath.item).range(height: layout.height))
        }
    }

    private func configure(_ cell: ChatRowCell, at index: Int) {
        guard rows.indices.contains(index), let layout = displayed[rows[index].id] else { return }
        if let frame = listLayout.frame(at: index) {
            cell.rowView.visibleRect = collectionView.bounds.offsetBy(dx: -frame.minX, dy: -frame.minY)
        }
        cell.apply(layout, rowId: rows[index].id, host: self)
        cell.rowView.alpha = rows[index].pendingNote == nil ? 1 : 0.6
    }

    // MARK: Scrolling

    func scrollViewWillBeginDragging(_: UIScrollView) {
        stopGlide()
        updateFloatingDatePill(show: true)
    }

    func scrollViewDidScroll(_: UIScrollView) {
        // A commit moving the offset before the collection view has laid out the new rows (the content size is still
        // the old one): the commit settles the reader and the edges itself once it has.
        guard !committing else { return }
        if collectionView.isTracking || collectionView.isDragging {
            glide.stop()
            reader.scrolled(nearBottom: isNearBottomNow())
            updateFloatingDatePill(show: true)
        } else if !animatingToBottom, collectionView.isDecelerating {
            reader.scrolled(nearBottom: isNearBottomNow(), byFinger: false)
            updateFloatingDatePill(show: true)
        }
        reportEdges()
        renderAhead()
        updateStrips()
    }

    func collectionView(_: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt _: IndexPath) {
        guard let cell = cell as? ChatRowCell else { return }
        cell.rowView.updateVisibleRect(cell.rowView.convert(collectionView.bounds, from: collectionView))
    }

    func collectionView(_: UICollectionView, didEndDisplaying cell: UICollectionViewCell, forItemAt _: IndexPath) {
        (cell as? ChatRowCell)?.rowView.leftScreen()
    }

    private var lastStripOffset: CGFloat?

    /// Very large texts and tables are drawn in strips; tell visible rows where the screen is (every 100 pt).
    private func updateStrips(force: Bool = false) {
        let offset = collectionView.contentOffset.y
        if !force, let last = lastStripOffset, abs(offset - last) < 100 { return }
        lastStripOffset = offset
        for cell in collectionView.visibleCells {
            guard let cell = cell as? ChatRowCell else { continue }
            cell.rowView.updateVisibleRect(cell.rowView.convert(collectionView.bounds, from: collectionView))
        }
    }

    /// How far beyond the screen rows' text is drawn ahead (texts let go beyond about this far, `ChatBitmapView`).
    nonisolated static let prerenderMargin: CGFloat = 900

    /// The part of row `index` within `prerenderMargin` of the screen, in the row's coordinates.
    private func region(ofRowAt index: Int) -> ChatPrerenderRegion {
        guard let frame = listLayout.frame(at: index) else { return .top(0) }
        let top = collectionView.contentOffset.y - Self.prerenderMargin - frame.minY
        return .range(top, top + collectionView.bounds.height + Self.prerenderMargin * 2)
    }

    private var lastRenderAheadOffset: CGFloat?

    /// Draws the text of rows within 2.5 screens of the viewport, off the main thread, so a fast fling meets rows that
    /// are ready (UIKit's own prefetching runs too late for that). Cached layouts are skipped cheaply.
    private func renderAhead(force: Bool = false) {
        let offset = collectionView.contentOffset.y
        if !force, let last = lastRenderAheadOffset, abs(offset - last) < 120 { return }
        lastRenderAheadOffset = offset
        let height = collectionView.bounds.height
        let rect = CGRect(x: 0, y: offset - height * 2.5, width: collectionView.bounds.width, height: height * 6)
        let scale = traitCollection.displayScale
        for attributes in listLayout.layoutAttributesForElements(in: rect) ?? []
        where rows.indices.contains(attributes.indexPath.item) {
            guard let layout = displayed[rows[attributes.indexPath.item].id] else { continue }
            let top = attributes.frame.minY
            prerender(layout, scale: scale, region: (rect.minY - top)...(rect.maxY - top))
        }
    }

    func scrollViewDidEndDragging(_: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate {
            let flush = reader.scrollEnded(nearBottom: isNearBottomNow())
            reportEdges()
            floatingDatePill.scheduleHide()
            if flush { scheduleUpdate() }
        }
    }

    func scrollViewDidEndDecelerating(_: UIScrollView) {
        let flush = reader.scrollEnded(nearBottom: isNearBottomNow())
        reportEdges()
        floatingDatePill.scheduleHide()
        if flush { scheduleUpdate() }
    }

    func scrollViewDidEndScrollingAnimation(_: UIScrollView) {
        stopGlide()
        let flush = reader.scrollEnded(nearBottom: isNearBottomNow())
        reportEdges()
        floatingDatePill.scheduleHide()
        if flush { scheduleUpdate() }
    }

    func scrollViewDidScrollToTop(_: UIScrollView) {
        glide.stop()
        reader.scrolled(nearBottom: isNearBottomNow())
        reportEdges()
        updateFloatingDatePill(show: true)
        floatingDatePill.scheduleHide()
    }

    private func updateFloatingDatePill(show: Bool) {
        guard show, !rows.isEmpty, collectionView.contentSize.height > collectionView.bounds.height * 0.6 else {
            return
        }
        let topEdge = collectionView.contentOffset.y + collectionView.contentInset.top
        let visibleTop =
            collectionView.indexPathsForVisibleItems
            .sorted { $0.item < $1.item }
            .first { (listLayout.frame(at: $0.item)?.maxY ?? 0) > topEdge }
            ?? collectionView.indexPathsForVisibleItems.min()
        guard let startIdx = visibleTop?.item else { return }
        // Walk nearby rows if the topmost item is a timestamp-less notice/compaction.
        var ts: Double?
        for idx in startIdx..<min(rows.count, startIdx + 6) {
            if let found = rows[idx].timestampMs { ts = found; break }
        }
        if ts == nil {
            for idx in stride(from: startIdx - 1, through: max(0, startIdx - 5), by: -1) {
                if let found = rows[idx].timestampMs { ts = found; break }
            }
        }
        guard let ts, let text = ChatFloatingDatePill.label(for: ts) else { return }
        floatingDatePill.show(text: text)
    }

    func notifyCopied() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onCopied()
    }

    private func reportEdges() {
        let offset = collectionView.contentOffset.y
        let distanceFromBottom = maxOffsetY() - offset
        let threshold = nearBottom ? Self.buttonShowThreshold : Self.buttonHideThreshold
        let bottom = reader.sticksToBottom || distanceFromBottom <= threshold
        // Trigger 4 screens ahead of the oldest loaded message so normal upward scrolling never hits a ceiling.
        let prefetchDistance = max(collectionView.bounds.height * 4, 2800)
        // Not while a first open shows its newest screenful: the rest is already loaded, just not laid out yet.
        let top = !showingPartial && !rows.isEmpty && offset <= minOffsetY() + prefetchDistance
        let atTopEdge = !showingPartial && !rows.isEmpty && offset <= minOffsetY() + 120
        if bottom != nearBottom {
            nearBottom = bottom
            onNearBottomChange(bottom)
        }
        if atTopEdge != nearTopEdge {
            nearTopEdge = atTopEdge
            onNearTopEdgeChange(atTopEdge)
        }
        if top != nearTop {
            nearTop = top
            if top { onNeedOlder() }
        }
    }

    // MARK: Native UIContextMenu (upright collection view, crisp per-bubble visiblePath)

    func collectionView(
        _ collectionView: UICollectionView, contextMenuConfigurationForItemsAt indexPaths: [IndexPath], point: CGPoint
    ) -> UIContextMenuConfiguration? {
        guard let indexPath = indexPaths.first, rows.indices.contains(indexPath.item) else { return nil }
        let row = rows[indexPath.item]
        var region: ChatRowLayout.Region?
        var tappedLink: URL?
        if let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell,
            let layout = displayed[row.id]
        {
            let local = cell.rowView.convert(point, from: collectionView)
            contextMenuPreview = (indexPath, local)
            // Long-pressing an image shows image-only actions (never text selection from a sibling text bubble).
            if let imageView = cell.rowView.imageNode(at: local) {
                guard let image = imageView.currentImage else { return nil }
                return UIContextMenuConfiguration(actionProvider: { [weak self] _ in
                    UIMenu(children: [
                        UIAction(title: L10n.t("media.copyImage"), image: UIImage(systemName: "doc.on.doc")) { _ in
                            UIPasteboard.general.image = image
                            self?.notifyCopied()
                        },
                        UIAction(title: L10n.t("common.share"), image: UIImage(systemName: "square.and.arrow.up")) {
                            _ in
                            self?.shareItem(image)
                        },
                    ])
                })
            }
            region = layout.regions.first { $0.rect.insetBy(dx: -4, dy: -4).contains(local) }
            tappedLink = cell.rowView.link(at: local).flatMap { ChatMention.conversationId(from: $0) == nil ? $0 : nil }
        } else {
            contextMenuPreview = nil
        }
        guard tappedLink != nil || region != nil || row.copyableText != nil else { return nil }
        return UIContextMenuConfiguration(actionProvider: { [weak self] _ in
            var children: [UIMenuElement] = []
            if let link = tappedLink, let menu = self?.linkMenu(link, rowId: row.id) { children.append(menu) }
            if let region, region.text != row.copyableText {
                children.append(
                    UIMenu(
                        title: region.title, options: .displayInline,
                        children: [
                            UIAction(
                                title: L10n.t("chat.context.copySection"), image: UIImage(systemName: "doc.on.doc")
                            ) { _ in
                                UIPasteboard.general.string = region.text
                                self?.notifyCopied()
                            },
                            UIAction(
                                title: L10n.t("chat.selectText"), image: UIImage(systemName: "selection.pin.in.out")
                            ) { _ in self?.onSelectText(region.text) },
                            UIAction(
                                title: L10n.t("tasks.new"), image: UIImage(systemName: "square.and.pencil")
                            ) { _ in self?.onSaveAsTask(region.text) },
                        ]))
            }
            if let text = row.copyableText {
                children.append(
                    UIMenu(
                        options: .displayInline,
                        children: [
                            UIAction(title: L10n.t("chat.context.copyAll"), image: UIImage(systemName: "doc.on.doc")) {
                                _ in
                                UIPasteboard.general.string = text
                                self?.notifyCopied()
                            },
                            UIAction(
                                title: L10n.t("chat.selectText"), image: UIImage(systemName: "selection.pin.in.out")
                            ) { _ in self?.onSelectText(text) },
                            UIAction(
                                title: L10n.t("tasks.new"), image: UIImage(systemName: "square.and.pencil")
                            ) { _ in self?.onSaveAsTask(text) },
                            UIAction(title: L10n.t("common.share"), image: UIImage(systemName: "square.and.arrow.up")) {
                                _ in self?.shareItem(text)
                            },
                        ]))
            }
            return UIMenu(children: children)
        })
    }

    func collectionView(
        _ collectionView: UICollectionView, contextMenuConfiguration _: UIContextMenuConfiguration,
        highlightPreviewForItemAt indexPath: IndexPath
    ) -> UITargetedPreview? {
        menuGate.began()
        return targetedPreview(for: indexPath)
    }

    func collectionView(
        _ collectionView: UICollectionView, contextMenuConfiguration _: UIContextMenuConfiguration,
        dismissalPreviewForItemAt indexPath: IndexPath
    ) -> UITargetedPreview? {
        targetedPreview(for: indexPath)
    }

    func collectionView(
        _: UICollectionView, willEndContextMenuInteraction _: UIContextMenuConfiguration,
        animator: (any UIContextMenuInteractionAnimating)?
    ) {
        guard let animator else { return menuGate.ended() }
        animator.addCompletion { [weak self] in
            self?.contextMenuPreview = nil
            self?.menuGate.ended()
        }
    }

    private func targetedPreview(for indexPath: IndexPath) -> UITargetedPreview? {
        guard let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell else { return nil }
        let local =
            (contextMenuPreview?.indexPath == indexPath)
            ? contextMenuPreview!.localPoint
            : CGPoint(x: cell.rowView.bounds.midX, y: cell.rowView.bounds.midY)
        return cell.rowView.contextMenuTargetedPreview(at: local)
    }

    private func shareItem(_ item: Any) {
        let controller = UIActivityViewController(activityItems: [item], applicationActivities: nil)
        controller.popoverPresentationController?.sourceView = view
        present(controller, animated: true)
    }

    // MARK: ChatRowHost

    func perform(_ action: ChatAction, rowId: String) {
        switch action {
        case .toggle(let key):
            UISelectionFeedbackGenerator().selectionChanged()
            let isAutoOpen = rows.contains { $0.autoOpenProcessKey == key }
            let opening: Bool
            if isAutoOpen {
                // Live: last few steps -> every step -> closed -> last few steps.
                opening = collapsed.remove(key) != nil || expanded.insert(key).inserted
                if !opening {
                    expanded.remove(key)
                    collapsed.insert(key)
                }
            } else {
                opening = !expanded.contains(key)
                if opening { expanded.insert(key) } else { expanded.remove(key) }
            }
            if key.hasPrefix("proc:draft-"), let draft = rows.last(where: { $0.id == "live-draft" }),
                case .assistant(let segments, _, _, _, _, _, _, _) = draft.kind
            {
                // Now, in case the stored message arrives before the next pass: remember (or forget) its steps.
                for case .process(let id, let steps) in segments where "proc:\(id)" == key {
                    let keys = Set(steps.map(Self.stepKey))
                    if opening { draftStepKeys.formUnion(keys) } else { draftStepKeys.subtract(keys) }
                }
            }
            // The tapped row keeps its top where it is; it grows or shrinks below it. Collapsed from its end, a long
            // message shows its top again rather than whatever is below it.
            reader.toggled(row: rowId, revealTop: !opening && key.hasPrefix("user:"))
            scheduleUpdate()
        case .continueAfterError:
            onContinue()
        case .copy(let text):
            UIPasteboard.general.string = text
        case .openImage(let source):
            presentImageViewer(source, from: nil)
        case .openFile(let fileId, let sourcePath, let displayName, let isDir):
            openFile(fileId: fileId, sourcePath: sourcePath, displayName: displayName, isDir: isDir)
        case .openConversation(let conversationId):
            appState.pendingMentionConversationId = conversationId
        case .quickReply(let callId, let label):
            sendQuickReply(label, callId: callId)
        }
    }

    func imageLoaded(_ size: CGSize, for source: ChatImageSource) {
        guard ChatImageSizes.shared.record(size, for: source.cacheKey) else { return }
        if computing { pendingImageKeys.insert(source.cacheKey) }
        var affected = false
        for (rowId, entry) in prepared where entry.layout.containsImage(cacheKey: source.cacheKey) {
            rowImageVersions[rowId, default: 0] += 1; affected = true
        }
        if affected { scheduleUpdate() }
    }
}
