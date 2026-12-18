import Foundation
import UIKit

/// Telegram-style floating Liquid Glass date capsule shown below the top bar while scrolling through chat history,
/// updating dynamically from the topmost visible message and fading out shortly after scrolling settles.
@MainActor
final class ChatFloatingDatePill: UIView {
    private let glassView = UIVisualEffectView(effect: UIGlassEffect())
    private let label = UILabel()
    private var hideWorkItem: DispatchWorkItem?
    private var isShown = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        alpha = 0
        if !UIAccessibility.isReduceMotionEnabled {
            transform = CGAffineTransform(translationX: 0, y: -4).scaledBy(x: 0.96, y: 0.96)
        }

        glassView.clipsToBounds = true
        addSubview(glassView)

        label.font = UIFontMetrics(forTextStyle: .caption1).scaledFont(
            for: .systemFont(ofSize: 12, weight: .medium), maximumPointSize: 19)
        label.textColor = .secondaryLabel
        label.textAlignment = .center
        label.adjustsFontForContentSizeCategory = true
        glassView.contentView.addSubview(label)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
        super.layoutSubviews()
        glassView.frame = bounds
        glassView.layer.cornerRadius = bounds.height / 2
        label.frame = bounds.insetBy(dx: 11, dy: 0)
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let textSize = label.sizeThatFits(CGSize(width: max(0, size.width - 22), height: 24))
        return CGSize(width: ceil(textSize.width) + 22, height: max(24, ceil(textSize.height) + 8))
    }

    func show(text: String) {
        hideWorkItem?.cancel()
        if label.text != text {
            label.text = text
            setNeedsLayout()
            superview?.setNeedsLayout()
        }
        guard !isShown else { return }
        isShown = true
        let reduceMotion = UIAccessibility.isReduceMotionEnabled
        if reduceMotion { transform = .identity }
        let duration = reduceMotion ? 0.12 : 0.2
        UIView.animate(withDuration: duration, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
            self.alpha = 1
            self.transform = .identity
        }
    }

    func scheduleHide(after delay: TimeInterval = 1.05) {
        hideWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            self?.hideNow()
        }
        hideWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
    }

    func hideNow() {
        hideWorkItem?.cancel()
        guard isShown else { return }
        isShown = false
        let reduceMotion = UIAccessibility.isReduceMotionEnabled
        let duration = reduceMotion ? 0.12 : 0.24
        UIView.animate(withDuration: duration, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
            self.alpha = 0
            if !reduceMotion {
                self.transform = CGAffineTransform(translationX: 0, y: -4).scaledBy(x: 0.96, y: 0.96)
            }
        }
    }

    /// Formats a message timestamp (`ms` since epoch) as Telegram-style relative day header (`今天` / `昨天` / `M月d日` / `yyyy年M月d日`).
    nonisolated static func label(
        for timestampMs: Double,
        now: Date = Date(),
        calendar: Calendar = .current,
        locale: Locale? = nil
    ) -> String? {
        guard timestampMs.isFinite, timestampMs > 0 else { return nil }
        let date = Date(timeIntervalSince1970: timestampMs / 1000)
        if calendar.isDate(date, inSameDayAs: now) {
            return L10n.t("chat.date.today")
        }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now),
            calendar.isDate(date, inSameDayAs: yesterday)
        {
            return L10n.t("home.time.yesterday")
        }
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        // Runs on every scroll frame: a format style is a value Foundation caches, where a DateFormatter is built anew.
        let style = Date.FormatStyle(
            locale: locale ?? L10n.currentLocale, calendar: calendar, timeZone: calendar.timeZone
        ).month(.wide).day()
        return date.formatted(sameYear ? style : style.year())
    }
}
