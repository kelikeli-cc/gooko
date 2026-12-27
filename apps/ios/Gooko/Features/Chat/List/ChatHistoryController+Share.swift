import UIKit

// Choosing messages for a shared image (`ChatShareSession`): each row makes room for a mark at its leading edge, and a
// tap anywhere on it changes the choice. The list goes on as usual meanwhile: replies come in, older messages load. It
// is held still (`ChatReader.holding`), so nothing moves away from under the finger.

extension ChatHistoryController {
    private static let shareTapName = "share"

    /// What rows are laid out for: the list's width, less the room for the marks.
    var rowWidth: CGFloat { collectionView.bounds.width - (sharing == nil ? 0 : ChatShareMark.room) }

    /// "Share" in the menu of a whole message; nil for one that cannot be chosen.
    func shareAction(for row: ChatRow) -> UIAction? {
        guard let onShare, row.isShareable else { return nil }
        return UIAction(title: L10n.t("common.share"), image: UIImage(systemName: "square.and.arrow.up")) {
            [weak self] _ in
            guard let self else { return }
            let chosen = ChatRow.shareGroup(of: row.id, in: rows)
            onShare(ChatShareSession(appState: appState, tone: bubbleTone, pressed: row.id, chosen: chosen))
        }
    }

    func sharingChanged() {
        if let sharing {
            textSelection.clear()
            sharing.messages = { [weak self, weak sharing] in
                guard let self, let sharing else { return [] }
                return rows.filter { sharing.chosen.contains($0.id) }.compactMap(ChatShareContent.init)
            }
            holdStill(true)
            // A tap, not the cells' own selection: that also takes a finger that moved sideways.
            let tap = UITapGestureRecognizer(target: self, action: #selector(shareTapped))
            tap.name = Self.shareTapName
            collectionView.addGestureRecognizer(tap)
        } else {
            for tap in collectionView.gestureRecognizers ?? [] where tap.name == Self.shareTapName {
                collectionView.removeGestureRecognizer(tap)
            }
            holdStill(false, resume: true)
        }
        scheduleUpdate()
    }

    @objc private func shareTapped(_ tap: UITapGestureRecognizer) {
        chooseRow(at: tap.location(in: collectionView))
    }

    func chooseRow(at point: CGPoint) {
        guard let index = collectionView.indexPathForItem(at: point)?.item, rows.indices.contains(index) else { return }
        choose(rows[index].id)
    }

    /// The keyboard went away for the menu, and the list moved down with it: the message pressed comes back on screen.
    func showPressed() {
        guard let id = sharing?.pressed, let frame = rowFrame(id) else { return }
        let top = collectionView.contentOffset.y + collectionView.contentInset.top
        let bottom = collectionView.contentOffset.y + collectionView.bounds.height - collectionView.contentInset.bottom
        let down = min(frame.maxY - bottom, frame.minY - top)
        guard down > 0 else { return }
        let target = min(collectionView.contentOffset.y + down, maxOffsetY())
        collectionView.setContentOffset(
            CGPoint(x: 0, y: target), animated: !UIAccessibility.isReduceMotionEnabled && view.window != nil)
    }

    func choose(_ id: String) {
        guard let sharing, sharing.running == nil, rows.contains(where: { $0.id == id && $0.isShareable }) else {
            return
        }
        UISelectionFeedbackGenerator().selectionChanged()
        sharing.toggle(id)
        for indexPath in collectionView.indexPathsForVisibleItems where rows.indices.contains(indexPath.item) {
            guard rows[indexPath.item].id == id else { continue }
            (collectionView.cellForItem(at: indexPath) as? ChatRowCell).map { mark($0, at: indexPath.item) }
        }
    }

    /// Sets a cell's mark for the row it shows.
    func mark(_ cell: ChatRowCell, at index: Int) {
        let row = rows[index]
        cell.rowView.isUserInteractionEnabled = sharing == nil
        cell.rowView.accessibilityElementsHidden = sharing != nil
        guard let sharing else {
            cell.shareMark.show(nil)
            return cell.layoutRow()
        }
        let state: ChatShareMark.State = !row.isShareable ? .off : sharing.chosen.contains(row.id) ? .chosen : .open
        if state == .off { cell.rowView.alpha = 0.4 }
        cell.shareMark.show(state)
        cell.shareMark.words = { [weak self] in self?.rows.first { $0.id == row.id }?.shareWords }
        cell.shareMark.onActivate = { [weak self] in self?.choose(row.id) }
        cell.shareMark.line = displayed[row.id]?.firstLine ?? 0
        cell.layoutRow()
        place(cell, at: index)
    }

    func placeMarks() {
        guard sharing != nil else { return }
        for indexPath in collectionView.indexPathsForVisibleItems {
            (collectionView.cellForItem(at: indexPath) as? ChatRowCell).map { place($0, at: indexPath.item) }
        }
    }

    /// Beside the message's first line, or, once that is under the top bar, at the top of what shows of it: a long reply
    /// says that it is chosen wherever one is in it.
    private func place(_ cell: ChatRowCell, at index: Int) {
        guard let frame = listLayout.frame(at: index) else { return }
        let top = collectionView.contentOffset.y + collectionView.contentInset.top - frame.minY
        let line = cell.shareMark.line
        cell.shareMark.center(at: min(max(line, top + 12), max(line, frame.height - 14)))
    }
}

extension ChatRow {
    /// What VoiceOver reads for the whole message: how it begins, without its Markdown, its steps left out.
    @MainActor
    fileprivate var shareWords: String? {
        switch ChatShareContent(self) {
        case .question(let text, let files, let answers, _):
            let words = answers.isEmpty ? text : Self.formatCopyableAnswers(answers)
            return ([L10n.t("common.you"), words] + files.map(\.name)).filter { !$0.isEmpty }.joined(separator: ", ")
        case .answer(let markdown, _, _):
            return String(ChatPlainText.render(String(markdown.prefix(1000))).prefix(300))
        case nil:
            return readableText
        }
    }
}

extension ChatRowLayout {
    /// The middle of its first line of text.
    fileprivate var firstLine: CGFloat {
        let texts = nodes.compactMap { node -> CGRect? in if case .text(let frame, _) = node { frame } else { nil } }
        guard let first = texts.min(by: { $0.minY < $1.minY }) else { return 14 }
        return first.minY + min(first.height, 20) / 2
    }
}

/// The mark of a message while messages are chosen, over the whole of its cell: for VoiceOver it stands for the message.
final class ChatShareMark: UIView {
    enum State { case off, open, chosen }

    /// Kept free for it before every row.
    static let room: CGFloat = 36

    private let image = UIImageView()
    private(set) var state: State?
    var line: CGFloat = 0
    var words: () -> String? = { nil }
    var onActivate: () -> Void = {}

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isHidden = true
        image.contentMode = .center
        addSubview(image)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ state: State?) {
        guard state != self.state else { return }
        self.state = state
        isHidden = state == nil
        isAccessibilityElement = state != nil
        accessibilityTraits =
            switch state {
            case .chosen: [.button, .selected]
            case .open: .button
            case .off, nil: [.staticText, .notEnabled]
            }
        let size = UIImage.SymbolConfiguration(pointSize: 21, weight: .regular)
        switch state {
        case .chosen:
            let colors = UIImage.SymbolConfiguration(paletteColors: [
                ChatPalette.composerActionIcon, ChatPalette.composerActionFill,
            ])
            image.image = UIImage(systemName: "checkmark.circle.fill", withConfiguration: size.applying(colors))
        case .open:
            image.image = UIImage(systemName: "circle", withConfiguration: size)
            image.tintColor = .tertiaryLabel
        case .off, nil:
            image.image = nil
        }
    }

    func center(at y: CGFloat) {
        image.frame = CGRect(x: ChatMetrics.sideInset - 2, y: y - 14, width: 28, height: 28)
    }

    override var accessibilityLabel: String? {
        get { words() }
        set {}
    }

    override func accessibilityActivate() -> Bool {
        guard state == .open || state == .chosen else { return false }
        onActivate()
        return true
    }
}
