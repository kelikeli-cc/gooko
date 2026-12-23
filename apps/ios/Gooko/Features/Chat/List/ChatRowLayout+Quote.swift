import UIKit

extension ChatRowLayoutEngine.Builder {
    /// Above a message: the passage it replies to, in one line right-aligned with the bubble; a tap goes back to it.
    mutating func quoteLine(_ quote: MessageQuote) {
        let iconSide: CGFloat = 12
        let lead = iconSide + 5
        let height = ceil(palette.typography.footnote.lineHeight)
        let width = contentRight - contentLeft - ChatMetrics.userLeadingInset - lead
        guard
            case .text(let frame, let layout) = labelNode(
                CGRect(x: 0, y: y, width: width, height: height), quote.line, .footnoteSecondary)
        else { return }
        let left = contentRight - frame.width
        nodes.append(
            .symbol(
                CGRect(x: left - lead, y: y + (height - iconSide) / 2, width: iconSide, height: iconSide),
                name: "arrow.turn.up.left", size: 10, weight: .medium, color: .secondaryLabel))
        nodes.append(.text(CGRect(x: left, y: frame.minY, width: frame.width, height: frame.height), layout))
        if let seq = quote.seq {
            let line = CGRect(x: left - lead, y: y, width: lead + frame.width, height: height)
            nodes.append(.tap(line.insetBy(dx: -8, dy: -8), .openQuote(seq: seq)))
        }
        y += height
    }
}
