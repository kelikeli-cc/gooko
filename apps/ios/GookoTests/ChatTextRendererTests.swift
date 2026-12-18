import Foundation
import Testing
import UIKit

@testable import Gooko

/// `ChatTextRenderer`'s queue, and `ChatBitmapView` asking it: what is needed on screen never waits behind what was
/// drawn ahead, and is never left undrawn.
@Suite(.serialized) @MainActor
struct ChatTextRendererTests {
    /// Takes `delay` to draw, so a few of them fill the renderer's two workers. 100 × 50 pt: too large to draw inline.
    private final class SlowDrawable: ChatDrawable, @unchecked Sendable {
        let size = CGSize(width: 100, height: 50)
        let overflow: CGFloat = 0
        let delay: TimeInterval
        init(delay: TimeInterval) { self.delay = delay }
        func draw(in ctx: CGContext, clip _: CGRect?) {
            Thread.sleep(forTimeInterval: delay)
            ctx.fill(CGRect(origin: .zero, size: size))
        }
    }

    @MainActor private final class Waiter {
        private(set) var answered = false
        private(set) var image: CGImage?
        func answer(_ image: CGImage?) {
            answered = true
            self.image = image
        }
    }

    private func waitUntil(_ condition: () -> Bool) async {
        for _ in 0..<100 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    @Test("A drawable queued at low priority and then needed on screen is drawn at once, and its waiters answered")
    func renderNowTakesOverTheQueue() async throws {
        let renderer = ChatTextRenderer.shared
        for _ in 0..<6 { renderer.render(SlowDrawable(delay: 0.05), scale: 2, priority: .low) }
        let needed = SlowDrawable(delay: 0)
        renderer.render(needed, scale: 2, priority: .low)
        // Someone already waiting for it (a view that asked before it came on screen). Asked here, not from a task: a
        // task may not have run yet, and then it asks after `renderNow` and gets whatever the shared cache still holds.
        let waiter = Waiter()
        renderer.render(needed, scale: 2) { image in MainActor.assumeIsolated { waiter.answer(image) } }
        // The workers are busy with the first two; `needed` is queued behind four more.
        let image = renderer.renderNow(needed, scale: 2)
        #expect(image != nil, "drawn here, not left to the queue")
        await waitUntil { waiter.answered }
        #expect(waiter.answered, "the waiter is answered")
        #expect(waiter.image === image, "the waiter gets the same bitmap")
    }

    @Test("A text whose render was asked for, then replaced, then evicted, is drawn again when it comes back")
    func staleRequestDoesNotBlockRedraw() async throws {
        let renderer = ChatTextRenderer.shared
        let view = ChatBitmapView(frame: CGRect(x: 0, y: 0, width: 100, height: 50))
        let first = SlowDrawable(delay: 0.05)
        view.setDrawable(first)
        // Replaced by a cached one before the render comes back.
        let second = SlowDrawable(delay: 0)
        _ = renderer.renderNow(second, scale: 2)
        view.setDrawable(second)
        await waitUntil { renderer.cached(first) != nil }
        try? await Task.sleep(for: .milliseconds(20))
        // Evicted, then shown again.
        renderer.evict(first)
        #expect(renderer.cached(first) == nil)
        view.setDrawable(first)
        await waitUntil { view.hasRenderedContent }
        #expect(view.hasRenderedContent, "drawn again, not left blank")
    }

    @Test("A tool output view scrolled far down, reused for a short output, draws it (not left blank)")
    func reusedScrollTextDraws() async throws {
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        let style = ChatMarkdown.Style(
            textColor: palette.label, secondaryColor: palette.secondaryLabel, linkColor: palette.link, palette: palette)
        let long = (1...400).map { "line \($0): a long tool output, scrolled to its end" }.joined(separator: "\n")
        let longText = ChatTextLayout(ChatMarkdown.plain(long, style: style), maxWidth: 361, palette: palette)
        let view = ChatScrollTextView(frame: CGRect(x: 0, y: 0, width: 361, height: 300))
        view.configure(longText, sameRow: false, isStreaming: false, visible: nil)
        let text = try #require(view.subviews.compactMap { $0 as? ChatTextView }.first)
        #expect(text.isStriped)
        view.contentOffset = CGPoint(x: 0, y: longText.size.height - 300)
        // Reused for another row: a short output, one bitmap.
        let shortText = ChatTextLayout(
            ChatMarkdown.plain("exit 0\n" + String(repeating: "done ", count: 60), style: style), maxWidth: 361,
            palette: palette)
        view.configure(shortText, sameRow: false, isStreaming: false, visible: nil)
        #expect(!text.isStriped)
        await waitUntil { text.hasRenderedContent }
        #expect(text.hasRenderedContent, "drawn, not left blank")
    }
}
