import UIKit

// Drawing rows' text ahead of showing them: on the layout task for what is about to be on screen, in the background for
// what scrolling will reach. Only the part of a row near the screen: a long answer drawn whole would push everything
// else out of the renderer's cache.

/// The part of a row to draw ahead, in its own coordinates (its height is known only once it is laid out).
enum ChatPrerenderRegion: Sendable {
    /// This much of its end: the row is at the bottom, or just above what the reader reads.
    case bottom(CGFloat)
    /// This much of its start: the row is just below what the reader reads.
    case top(CGFloat)
    case range(CGFloat, CGFloat)

    func range(height: CGFloat) -> ClosedRange<CGFloat> {
        switch self {
        case .bottom(let length): max(0, height - length)...max(0, height)
        case .top(let length): 0...max(0, length)
        case .range(let low, let high): low...max(low, high)
        }
    }
}

extension ChatHistoryController {
    nonisolated static func texts(in layout: ChatRowLayout) -> [ChatTextLayout] {
        layout.nodes.compactMap { node in
            switch node {
            case .text(_, let text), .scrollText(_, let text): text
            case .code(_, let code): code.text
            default: nil
            }
        }
    }

    /// The row's texts and tables with their frames (row coordinates), those meeting `region` only.
    nonisolated static func drawables(in layout: ChatRowLayout, region: ClosedRange<CGFloat>) -> [(
        frame: CGRect, drawable: ChatDrawable
    )] {
        layout.nodes.compactMap { node -> (CGRect, ChatDrawable)? in
            let item: (CGRect, ChatDrawable)? =
                switch node {
                case .text(let frame, let text), .scrollText(let frame, let text): (frame, text)
                case .code(let frame, let code): (frame, code.text)
                case .table(let frame, let table): (frame, table)
                default: nil
                }
            guard let item, item.0.maxY >= region.lowerBound, item.0.minY <= region.upperBound else { return nil }
            return item
        }
    }

    /// Synchronously renders bitmaps (and strips for oversized drawables) near the screen on the background layout task,
    /// so cells hit `ChatTextRenderer.shared.cached` on commit with no blank frame and no async queue backlog.
    nonisolated static func prerenderSync(_ layout: ChatRowLayout, scale: CGFloat, region: ChatPrerenderRegion) {
        let range = region.range(height: layout.height)
        for (frame, drawable) in drawables(in: layout, region: range) {
            if ChatTextRenderer.fitsBitmap(drawable, scale: scale) {
                _ = ChatTextRenderer.shared.renderNow(drawable, scale: scale)
                continue
            }
            // The leading column of tiles (a wide table or code block shows its left edge first) near the screen.
            for strip in ChatStrip.strips(for: drawable) where strip.rect.minX < ChatStrip.tileWidth {
                let top = frame.minY + strip.rect.minY
                guard top + strip.rect.height >= range.lowerBound, top <= range.upperBound else { continue }
                _ = ChatTextRenderer.shared.renderNow(strip, scale: scale)
            }
        }
    }

    /// In the background, at low priority: the row's drawables meeting `region` (row coordinates; all without one).
    func prerender(_ layout: ChatRowLayout, scale: CGFloat, region: ClosedRange<CGFloat>? = nil) {
        let renderer = ChatTextRenderer.shared
        for (_, drawable) in Self.drawables(in: layout, region: region ?? 0...layout.height)
        where renderer.cached(drawable) == nil {
            renderer.render(drawable, scale: scale, priority: .low)
        }
    }
}
