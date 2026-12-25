import UIKit

/// Shows the selection of one row over its drawn text, with the system's highlight and handles: a read-only `UITextInput`
/// over `ChatSelectableText`. It lies on the list at the row's frame, not in the cell, so scrolling the row away and
/// back, or its cell showing another row, leaves the selection alone. Only its handles take touches.
final class ChatSelectionView: UIView, UITextInput {
    /// What it shows; both nil while nothing is selected.
    private(set) var text: ChatSelectableText?
    private(set) var range = NSRange(location: 0, length: 0)

    private lazy var display = UITextSelectionDisplayInteraction(textInput: self, delegate: self)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        // The text it covers is read by the row itself.
        isAccessibilityElement = false
        addInteraction(display)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ text: ChatSelectableText, _ range: NSRange) {
        self.text = text
        self.range = range
        if !display.isActivated { display.isActivated = true }
        refresh()
    }

    func hide() {
        display.isActivated = false
        text = nil
        range = NSRange(location: 0, length: 0)
    }

    /// The text moved under the selection (a code block scrolled sideways, the row laid out again).
    func refresh() {
        display.setNeedsSelectionUpdate()
        display.layoutManagedSubviews()
    }

    // MARK: Handles

    enum Handle { case start, end }

    func caret(of handle: Handle) -> CGRect {
        guard let text else { return .zero }
        return handle == .start ? text.caret(at: range.location) : text.caret(at: NSMaxRange(range), upstream: true)
    }

    /// The system's own view of a handle, which the loupe grows out of.
    func widget(of handle: Handle) -> UIView? {
        let views = display.handleViews
        return handle == .start ? views.first : views.last
    }

    /// The handle a finger at `point` takes: within 22 pt of its line or of its knob, the nearer one.
    func handle(at point: CGPoint) -> Handle? {
        guard text != nil, range.length > 0 else { return nil }
        func away(_ handle: Handle) -> CGFloat {
            var area = caret(of: handle)
            let knob: CGFloat = 12
            area.size.height += knob
            if handle == .start { area.origin.y -= knob }
            return hypot(
                max(area.minX - point.x, point.x - area.maxX, 0), max(area.minY - point.y, point.y - area.maxY, 0))
        }
        let (start, end) = (away(.start), away(.end))
        guard min(start, end) <= 22 else { return nil }
        return start < end ? .start : .end
    }

    override func point(inside point: CGPoint, with _: UIEvent?) -> Bool { handle(at: point) != nil }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        isUserInteractionEnabled && !isHidden && self.point(inside: point, with: event) ? self : nil
    }

    // MARK: UITextInput, read-only

    final class Position: UITextPosition {
        let index: Int
        init(_ index: Int) { self.index = index }
    }

    final class Range: UITextRange {
        let value: NSRange
        init(_ value: NSRange) { self.value = value }
        override var start: UITextPosition { Position(value.location) }
        override var end: UITextPosition { Position(NSMaxRange(value)) }
        override var isEmpty: Bool { value.length == 0 }
    }

    /// The highlight of one line; the first and the last carry the handles.
    private final class Rect: UITextSelectionRect {
        private let frame: CGRect
        private let starts: Bool
        private let ends: Bool
        init(_ frame: CGRect, starts: Bool, ends: Bool) {
            (self.frame, self.starts, self.ends) = (frame, starts, ends)
        }
        override var rect: CGRect { frame }
        override var writingDirection: NSWritingDirection { .leftToRight }
        override var containsStart: Bool { starts }
        override var containsEnd: Bool { ends }
        override var isVertical: Bool { false }
    }

    private func index(_ position: UITextPosition) -> Int { (position as? Position)?.index ?? 0 }

    var selectedTextRange: UITextRange? {
        get { text == nil ? nil : Range(range) }
        set {
            guard let new = (newValue as? Range)?.value, text != nil, new != range else { return }
            range = new
            refresh()
        }
    }

    weak var inputDelegate: (any UITextInputDelegate)?
    lazy var tokenizer: any UITextInputTokenizer = UITextInputStringTokenizer(textInput: self)
    var markedTextRange: UITextRange? { nil }
    var markedTextStyle: [NSAttributedString.Key: Any]?
    var beginningOfDocument: UITextPosition { Position(0) }
    var endOfDocument: UITextPosition { Position(text?.length ?? 0) }
    var hasText: Bool { (text?.length ?? 0) > 0 }

    func text(in range: UITextRange) -> String? { (range as? Range).flatMap { text?.text(in: $0.value) } }

    func textRange(from: UITextPosition, to: UITextPosition) -> UITextRange? {
        let (a, b) = (index(from), index(to))
        return Range(NSRange(location: min(a, b), length: abs(b - a)))
    }

    func position(from position: UITextPosition, offset: Int) -> UITextPosition? {
        let at = index(position) + offset
        return at >= 0 && at <= text?.length ?? 0 ? Position(at) : nil
    }

    func position(from position: UITextPosition, in direction: UITextLayoutDirection, offset: Int) -> UITextPosition? {
        guard let text else { return nil }
        switch direction {
        case .left: return Position(text.index(index(position), movedBy: -offset))
        case .right: return Position(text.index(index(position), movedBy: offset))
        case .up, .down:
            let caret = text.caret(at: index(position))
            let y = direction == .up ? caret.minY - caret.height / 2 : caret.maxY + caret.height / 2
            return Position(text.index(at: CGPoint(x: caret.midX, y: y)))
        @unknown default: return nil
        }
    }

    func compare(_ position: UITextPosition, to other: UITextPosition) -> ComparisonResult {
        let (a, b) = (index(position), index(other))
        return a < b ? .orderedAscending : a > b ? .orderedDescending : .orderedSame
    }

    func offset(from: UITextPosition, to: UITextPosition) -> Int { index(to) - index(from) }

    func position(within range: UITextRange, farthestIn direction: UITextLayoutDirection) -> UITextPosition? {
        direction == .left || direction == .up ? range.start : range.end
    }

    func characterRange(byExtending position: UITextPosition, in direction: UITextLayoutDirection) -> UITextRange? {
        let at = index(position)
        return direction == .left || direction == .up
            ? Range(NSRange(location: 0, length: at)) : Range(NSRange(at..<max(at, text?.length ?? 0)))
    }

    func baseWritingDirection(for _: UITextPosition, in _: UITextStorageDirection) -> NSWritingDirection { .natural }

    func firstRect(for range: UITextRange) -> CGRect {
        (range as? Range).flatMap { text?.rects($0.value).first } ?? .null
    }

    func caretRect(for position: UITextPosition) -> CGRect { text?.caret(at: index(position)) ?? .zero }

    func selectionRects(for range: UITextRange) -> [UITextSelectionRect] {
        guard let range = (range as? Range)?.value, let text, range.length > 0 else { return [] }
        let first = text.caret(at: range.location)
        let last = text.caret(at: NSMaxRange(range), upstream: true)
        // The handles are placed by rects of their own: the text at either end may be scrolled out of its code block.
        return text.rects(range).map { Rect($0, starts: false, ends: false) }
            + [
                Rect(CGRect(x: first.midX, y: first.minY, width: 0, height: first.height), starts: true, ends: false),
                Rect(CGRect(x: last.midX, y: last.minY, width: 0, height: last.height), starts: false, ends: true),
            ]
    }

    func closestPosition(to point: CGPoint) -> UITextPosition? { text.map { Position($0.index(at: point)) } }

    func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
        guard let text, let range = (range as? Range)?.value else { return nil }
        return Position(min(max(text.index(at: point), range.location), NSMaxRange(range)))
    }

    func characterRange(at point: CGPoint) -> UITextRange? {
        guard let text else { return nil }
        let at = text.index(at: point)
        return Range(NSRange(at..<text.index(at, movedBy: 1)))
    }

    // Nothing here is edited.
    func replace(_: UITextRange, withText _: String) {}
    func setMarkedText(_: String?, selectedRange _: NSRange) {}
    func unmarkText() {}
    func setBaseWritingDirection(_: NSWritingDirection, for _: UITextRange) {}
    func insertText(_: String) {}
    func deleteBackward() {}
}

extension ChatSelectionView: UITextSelectionDisplayInteractionDelegate {}
