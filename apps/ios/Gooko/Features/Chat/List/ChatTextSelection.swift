import UIKit

/// The text selected in the conversation, if any: one range of one row at a time. It starts from the message menu
/// ("Select text"), is changed by dragging its handles, and offers Copy, Quote and Select All beside it. A tap elsewhere
/// ends it; scrolling, a reply still streaming and a cell showing another row do not.
@MainActor
final class ChatTextSelection: NSObject {
    /// What a press on a row would select.
    struct Target {
        let rowId: String
        let text: ChatSelectableText
        let range: NSRange
    }

    private unowned let list: ChatHistoryController
    private var collection: UICollectionView { list.collectionView }
    let view = ChatSelectionView()
    private(set) var rowId: String?
    /// The layout the selected text is from.
    private weak var layout: ChatRowLayout?
    /// A folded message that has to open before its text can be selected.
    private var pending: Target?

    private lazy var menu = UIEditMenuInteraction(delegate: self)
    private var menuVisible = false
    /// The menu was up as the finger came down, which already sent it away: a tap on the selection leaves it so.
    private var menuWasVisible = false
    private lazy var tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
    /// A tap on the bars or the composer, which still get it.
    private lazy var tapOutside = UITapGestureRecognizer(target: self, action: #selector(clear))
    private lazy var drag = UILongPressGestureRecognizer(target: self, action: #selector(dragged(_:)))

    /// A handle under a finger: the end that stays, and how far the finger is from the line it moves.
    private struct Drag {
        var fixed: Int
        let grip: CGFloat
        let loupe: UITextLoupeSession?
        let stopScrolling: () -> Void
    }
    private var dragging: Drag?
    private var sidewaysEnd: Task<Void, Never>?
    private let feedback = UISelectionFeedbackGenerator()

    var isActive: Bool { rowId != nil }
    /// Waiting for a folded message to open.
    var isOpening: Bool { pending != nil }

    init(list: ChatHistoryController) {
        self.list = list
        super.init()
        view.addInteraction(menu)
        drag.minimumPressDuration = 0
        view.addGestureRecognizer(drag)
        tap.delegate = self
        tapOutside.delegate = self
        tapOutside.cancelsTouchesInView = false
    }

    // MARK: Starting and ending

    /// Selects what was pressed, where it is now: the reply may have gone on while the menu was open.
    func select(_ target: Target) {
        clear()
        guard let rowId = successor(of: target.rowId), let layout = list.displayed[rowId] else { return }
        let texts = ChatSelectableText.all(in: layout)
        guard
            let (text, range) = ChatSelectableText.follow(target.range, of: target.text, in: texts)
                ?? Self.rewritten(target, in: texts)
        else { return }
        // A long message of the person's shows its first lines: the rest opens below them, and they stay where they are.
        if text.pieces.contains(where: { $0.layout.isTruncated }) {
            pending = target
            list.unfold(rowId)
            return
        }
        self.rowId = rowId
        self.layout = layout
        text.offsets = cell?.rowView.sidewaysOffsets ?? [:]
        collection.addSubview(view)
        collection.addGestureRecognizer(tap)
        list.view.window?.addGestureRecognizer(tapOutside)
        view.tintColor = tint
        view.show(text, range)
        place()
        list.holdStill(true)
        // The message's menu takes a second to be gone altogether; this one is wanted once it is out of the way.
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(350))
            self?.menuEnded()
        }
    }

    /// The words pressed were still being written and read otherwise now: the paragraph in their place.
    private static func rewritten(_ target: Target, in texts: [ChatSelectableText]) -> (ChatSelectableText, NSRange)? {
        guard let text = texts.first(where: { $0.region == target.text.region }) else { return nil }
        let caret = target.text.caret(at: target.range.location)
        return text.block(at: CGPoint(x: caret.midX, y: caret.midY)).map { (text, $0) }
    }

    /// The message's menu is out of the way: the selection shows its own, unless a finger is already on it.
    func menuEnded() {
        if isActive, !menuVisible, dragging == nil { presentMenu() }
    }

    @objc func clear() {
        pending = nil
        guard isActive else { return }
        endDrag()
        sidewaysEnd?.cancel()
        menu.dismissMenu()
        rowId = nil
        layout = nil
        view.hide()
        view.removeFromSuperview()
        collection.removeGestureRecognizer(tap)
        tapOutside.view?.removeGestureRecognizer(tapOutside)
        list.holdStill(false)
    }

    /// A point of the list on a handle: not a press on the row under it.
    func takes(_ point: CGPoint) -> Bool {
        isActive && view.point(inside: view.convert(point, from: collection), with: nil)
    }

    // MARK: Following the list

    /// The row the message of `id` is now. A draft just stored may have the turn's working line below it already.
    private func successor(of id: String) -> String? {
        if let next = list.successor(of: id) { return next }
        guard id == "live-draft" else { return nil }
        // Never past the person's message: that is the reply before.
        for row in list.rows.reversed() {
            if case .assistant = row.kind { return row.id }
            if case .user = row.kind { return nil }
        }
        return nil
    }

    /// The row of the selection while some of it is on screen: updates keep it still.
    var heldRow: String? {
        guard let text = view.text else { return nil }
        let screen = view.convert(collection.bounds, from: collection)
        return text.rects(view.range).contains { $0.intersects(screen) } ? rowId : nil
    }

    /// Ink, as everywhere else in the app; light on the person's own dark bubble.
    private var tint: UIColor {
        guard let row = list.rows.first(where: { $0.id == rowId }), case .user(_, _, _, let sender, _) = row.kind,
            sender == nil
        else { return .label }
        return ChatPalette.userBubbleTextColor
    }

    private var cell: ChatRowCell? {
        collection.visibleCells.lazy.compactMap { $0 as? ChatRowCell }.first { $0.rowView.currentRowId == self.rowId }
    }

    /// The rows are about to show new layouts: finds the selected words in them, or lets go when they changed. Returns
    /// how far they moved within their row.
    func follow() -> CGFloat {
        guard let old = rowId, let text = view.text else { return 0 }
        guard let id = successor(of: old), let new = list.displayed[id] else {
            clear()
            return 0
        }
        rowId = id
        guard new !== layout else { return 0 }
        let before = view.caret(of: .start).minY
        let range = view.range
        let texts = ChatSelectableText.all(in: new)
        guard let found = ChatSelectableText.follow(range, of: text, in: texts) else {
            clear()
            return 0
        }
        layout = new
        found.text.offsets = text.offsets
        dragging?.fixed += found.range.location - range.location
        view.show(found.text, found.range)
        return view.caret(of: .start).minY - before
    }

    /// The rows are where they go: the selection lies on its row again.
    func place() {
        if let pending, let id = successor(of: pending.rowId), let layout = list.displayed[id],
            !ChatSelectableText.all(in: layout).contains(where: { $0.pieces.contains { $0.layout.isTruncated } })
        {
            select(pending)
            return
        }
        guard let rowId, let frame = list.rowFrame(rowId) else { return }
        if view.frame != frame { view.frame = frame }
        if let row = cell?.rowView { syncSideways(row) }
        collection.bringSubviewToFront(view)
        if menuVisible { menu.updateVisibleMenuPosition(animated: false) }
    }

    /// Its row is in a cell again, which starts code blocks and tables at their beginning without saying they moved.
    func cellShown(_ row: ChatRowView) {
        if isActive, row.currentRowId == rowId { syncSideways(row) }
    }

    private func syncSideways(_ row: ChatRowView) {
        guard let text = view.text, row.sidewaysOffsets != text.offsets else { return }
        text.offsets = row.sidewaysOffsets
        view.refresh()
    }

    /// A code block or a table of the row scrolled sideways.
    func scrolledSideways(_ row: ChatRowView) {
        guard isActive, row.currentRowId == rowId, let text = view.text else { return }
        text.offsets = row.sidewaysOffsets
        view.refresh()
        menu.dismissMenu()
        // The block says when it moves, not when it stops.
        sidewaysEnd?.cancel()
        sidewaysEnd = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            self?.menuEnded()
        }
    }

    func scrollBegan() {
        pending = nil
        if isActive { menu.dismissMenu() }
    }

    func scrollEnded() {
        // Back at the bottom with none of it on screen: what is still coming would run on out of sight.
        if list.nearBottom, heldRow == nil { return clear() }
        if isActive, dragging == nil { presentMenu() }
    }

    // MARK: Menu

    /// What the menu opens beside: what shows of the selection between the bars, in the view. With no room for it above
    /// or below, the middle of that.
    private var menuRect: CGRect? {
        guard let text = view.text else { return nil }
        let bars = collection.contentInset
        let clear = view.convert(collection.bounds.inset(by: bars), from: collection)
        let shown = text.rects(view.range).map { $0.intersection(clear) }.filter { !$0.isNull && $0.height > 1 }
        guard let first = shown.first else { return nil }
        let rect = shown.dropFirst().reduce(first) { $0.union($1) }
        let room: CGFloat = 64
        if rect.minY - clear.minY < room, clear.maxY - rect.maxY < room {
            return CGRect(x: rect.midX, y: rect.midY, width: 0, height: 0)
        }
        // Clear of the handles' knobs.
        return rect.insetBy(dx: 0, dy: -12)
    }

    func presentMenu() {
        guard isActive, view.window != nil, let menuRect else { return }
        menu.presentEditMenu(
            with: UIEditMenuConfiguration(
                identifier: nil, sourcePoint: CGPoint(x: menuRect.midX, y: menuRect.minY)))
    }

    private func actions() -> [UIAction] {
        guard let text = view.text else { return [] }
        var actions = [
            UIAction(title: L10n.t("common.copy")) { [weak self] _ in
                guard let self, let text = view.text else { return }
                UIPasteboard.general.string = text.text(in: view.range)
                list.notifyCopied()
                clear()
            }
        ]
        if let onQuote = list.onQuote {
            actions.append(
                UIAction(title: L10n.t("chat.quote")) { [weak self] _ in
                    guard let self, let text = view.text, let rowId else { return }
                    let quote = MessageQuote(
                        text: text.text(in: view.range), seq: list.viewModel.quotedSeq(itemId: rowId))
                    clear()
                    onQuote(quote)
                })
        }
        if view.range.length < text.length {
            actions.append(UIAction(title: L10n.t("chat.selectAll")) { [weak self] _ in self?.selectAll() })
        }
        return actions
    }

    /// All there is by now: the reply may have gone on while the menu was open.
    func selectAll() {
        guard let text = view.text else { return }
        view.show(text, NSRange(location: 0, length: text.length))
        // Once this menu is away.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.menuEnded() }
    }

    // MARK: Fingers

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        let point = gesture.location(in: view)
        guard let text = view.text,
            text.rects(view.range).contains(where: { $0.insetBy(dx: -4, dy: -4).contains(point) })
        else { return clear() }
        if menuWasVisible { menu.dismissMenu() } else { presentMenu() }
    }

    @objc private func dragged(_ gesture: UILongPressGestureRecognizer) {
        switch gesture.state {
        case .began: beginDrag(gesture)
        case .changed: moveHandle(gesture.location(in: view))
        default:
            guard dragging != nil else { return }
            endDrag()
            presentMenu()
        }
    }

    private func beginDrag(_ gesture: UIGestureRecognizer) {
        let point = gesture.location(in: view)
        guard let handle = view.handle(at: point) else { return }
        menu.dismissMenu()
        feedback.prepare()
        let caret = view.caret(of: handle)
        let loupe = UITextLoupeSession.begin(
            at: CGPoint(x: caret.midX, y: caret.midY), fromSelectionWidgetView: view.widget(of: handle), in: view)
        // Held past the top or the bottom of the list, it scrolls on.
        var last = list.clock.now
        let stop = list.clock.frames { [weak self, weak gesture] now in
            guard let self, let gesture else { return }
            scrollOn(gesture, frames: min(max(now - last, 0) * 60, 3))
            last = now
        }
        dragging = Drag(
            fixed: handle == .start ? NSMaxRange(view.range) : view.range.location, grip: caret.midY - point.y,
            loupe: loupe, stopScrolling: stop)
    }

    private func moveHandle(_ point: CGPoint) {
        guard let dragging, let text = view.text else { return }
        let point = CGPoint(x: point.x, y: point.y + dragging.grip)
        var moved = text.index(at: point)
        // Never nothing: one character at least, on the side the handle was on.
        if moved == dragging.fixed {
            moved = text.index(moved, movedBy: view.range.location < dragging.fixed ? -1 : 1)
            if moved == dragging.fixed { return }
        }
        let range = NSRange(location: min(moved, dragging.fixed), length: abs(moved - dragging.fixed))
        if range != view.range {
            view.show(text, range)
            feedback.selectionChanged()
        }
        dragging.loupe?.move(
            to: point, withCaretRect: view.caret(of: moved < dragging.fixed ? .start : .end), trackingCaret: true)
    }

    /// Under the bars or over the composer, not before: any text that shows can be reached without the page moving.
    /// - Parameter frames: how many 60ths of a second since the last time.
    private func scrollOn(_ gesture: UIGestureRecognizer, frames: CGFloat) {
        let bars = collection.contentInset
        let y = gesture.location(in: collection).y - collection.bounds.minY
        let above = bars.top - y
        let below = y - (collection.bounds.height - bars.bottom)
        guard max(above, below) > 0 else { return }
        let step = frames * min(max(above, below) / 4, 14) * (above > below ? -1 : 1)
        let from = collection.contentOffset.y
        let limit = max(-bars.top, collection.contentSize.height + bars.bottom - collection.bounds.height)
        let to = min(max(from + step, -bars.top), limit)
        guard to != from else { return }
        collection.contentOffset.y = to
        moveHandle(gesture.location(in: view))
    }

    private func endDrag() {
        dragging?.loupe?.invalidate()
        dragging?.stopScrolling()
        dragging = nil
    }
}

extension ChatTextSelection: @preconcurrency UIEditMenuInteractionDelegate {
    func editMenuInteraction(
        _: UIEditMenuInteraction, menuFor _: UIEditMenuConfiguration, suggestedActions _: [UIMenuElement]
    ) -> UIMenu? {
        UIMenu(children: actions())
    }

    func editMenuInteraction(_: UIEditMenuInteraction, targetRectFor _: UIEditMenuConfiguration) -> CGRect {
        menuRect ?? .null
    }

    func editMenuInteraction(
        _: UIEditMenuInteraction, willPresentMenuFor _: UIEditMenuConfiguration,
        animator _: any UIEditMenuInteractionAnimating
    ) {
        menuVisible = true
    }

    func editMenuInteraction(
        _: UIEditMenuInteraction, willDismissMenuFor _: UIEditMenuConfiguration,
        animator _: any UIEditMenuInteractionAnimating
    ) {
        menuVisible = false
    }
}

extension ChatTextSelection: UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if gesture === tapOutside {
            // Not the list, nor the menu beside the selection, which the system shows over the app's own views.
            guard let touched = touch.view, let root = list.view.window?.rootViewController?.view else { return false }
            return touched.isDescendant(of: root) && !touched.isDescendant(of: collection)
        }
        menuWasVisible = menuVisible
        return true
    }

    /// While something is selected a tap only ends that: a link, a picture or a disclosure under it waits for the next.
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool
    {
        gesture === tap && other is UITapGestureRecognizer && other.view?.isDescendant(of: collection) == true
    }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer)
        -> Bool
    { gesture === tapOutside }
}

extension ChatRowView {
    /// How far the row's code blocks and tables are scrolled.
    var sidewaysOffsets: [ChatSelectableText.Scroller: CGFloat] {
        var out: [ChatSelectableText.Scroller: CGFloat] = [:]
        for (index, view) in codes.enumerated() where !view.isHidden {
            out[.init(kind: .code, index: index)] = view.scrolledX
        }
        for (index, view) in tables.enumerated() where !view.isHidden {
            out[.init(kind: .table, index: index)] = view.contentOffset.x
        }
        return out
    }
}
