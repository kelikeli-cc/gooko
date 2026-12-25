import UIKit

/// Frames and time for the list's own animations: the display in the app, a clock the scroll lab steps in tests.
@MainActor
protocol ChatFrameClock: AnyObject {
    var now: CFTimeInterval { get }
    /// Calls `tick` with each frame's target time until the returned stop is called.
    func frames(_ tick: @escaping (CFTimeInterval) -> Void) -> () -> Void
    /// UIKit's own animated scroll, which keeps real time: a stepped clock goes there at once.
    func scroll(_ view: UIScrollView, toY y: CGFloat)
}

extension ChatFrameClock {
    func scroll(_ view: UIScrollView, toY y: CGFloat) {
        view.setContentOffset(CGPoint(x: 0, y: y), animated: true)
    }
}

/// The display's frames (`CADisplayLink`).
@MainActor
final class DisplayFrameClock: ChatFrameClock {
    var now: CFTimeInterval { CACurrentMediaTime() }

    func frames(_ tick: @escaping (CFTimeInterval) -> Void) -> () -> Void {
        let proxy = DisplayLinkProxy(tick: tick)
        let link = CADisplayLink(target: proxy, selector: #selector(DisplayLinkProxy.step(_:)))
        link.add(to: .main, forMode: .common)
        return { link.invalidate() }
    }
}

/// `CADisplayLink` retains its target: the proxy holds only the closure, whose owner holds it weakly.
@MainActor
private final class DisplayLinkProxy: NSObject {
    let tick: (CFTimeInterval) -> Void

    init(tick: @escaping (CFTimeInterval) -> Void) {
        self.tick = tick
    }

    @objc func step(_ link: CADisplayLink) { tick(link.targetTimestamp) }
}

/// Glides a scroll view to its bottom: each frame closes part of the distance to the bottom as it is *now*, so a message
/// landing, a reply starting or the keyboard going down mid-way only moves the target. (A UIKit animated scroll aims at
/// the bottom as it was when it started; anything landing meanwhile either cuts it short or snaps it.)
@MainActor
final class ChatBottomGlide {
    /// Further than this many screens from the bottom, skip to that far first: a long glide reads as lag.
    private static let maxScreens: CGFloat = 1.5
    /// The remaining distance shrinks by ~63% every `tau` seconds.
    private static let tau: CFTimeInterval = 0.085
    /// Stays at the bottom at least this long: a message being sent usually lands just after.
    private static let hold: CFTimeInterval = 0.15
    /// Lands after this long whatever still arrives (a reply streaming in keeps moving the bottom).
    private static let maxDuration: CFTimeInterval = 0.9

    private weak var scrollView: UIScrollView?
    private let clock: ChatFrameClock
    private let bottom: () -> CGFloat
    private let landed: () -> Void
    private var stopFrames: (() -> Void)?
    private var startedAt: CFTimeInterval = 0
    private var lastFrame: CFTimeInterval = 0

    var isRunning: Bool { stopFrames != nil }

    init(
        scrollView: UIScrollView, clock: ChatFrameClock, bottom: @escaping () -> CGFloat,
        landed: @escaping () -> Void
    ) {
        self.scrollView = scrollView
        self.clock = clock
        self.bottom = bottom
        self.landed = landed
    }

    isolated deinit {
        stopFrames?()
    }

    /// Starts gliding (also when already at the bottom, to hold it there for what lands next); a no-op while running.
    func start() {
        guard stopFrames == nil, let scrollView else { return }
        // Running before the offset moves below: a scroll callback it fires (a finger on the list) can stop it.
        startedAt = clock.now
        lastFrame = startedAt
        stopFrames = clock.frames { [weak self] now in self?.step(now) }
        // Cancels a UIKit animated scroll in flight (a search jump).
        scrollView.setContentOffset(scrollView.contentOffset, animated: false)
        let far = scrollView.bounds.height * Self.maxScreens
        if bottom() - scrollView.contentOffset.y > far {
            scrollView.contentOffset.y = bottom() - far
        }
    }

    /// Stops where it is (the reader took over).
    func stop() {
        stopFrames?()
        stopFrames = nil
    }

    /// Stops at the bottom.
    func land() {
        stop()
        scrollView?.contentOffset.y = bottom()
    }

    private func step(_ now: CFTimeInterval) {
        guard let scrollView else { return stop() }
        let left = bottom() - scrollView.contentOffset.y
        if (abs(left) <= 0.5 && now - startedAt > Self.hold) || now - startedAt > Self.maxDuration {
            land()
            landed()
            return
        }
        // A first frame that started before `start()` (the main thread running late) has a target time before it: no step
        // back the other way.
        let k = 1 - exp(-max(0, now - lastFrame) / Self.tau)
        lastFrame = now
        // At least a point a frame (Desktop `glideToBottom` too): a step under a pixel rounds away, so the last couple of
        // points would never close and the glide would run out its time, then snap.
        if abs(left) > 0.5 {
            scrollView.contentOffset.y += abs(left * k) < 1 ? min(abs(left), 1) * (left < 0 ? -1 : 1) : left * k
        }
    }
}
