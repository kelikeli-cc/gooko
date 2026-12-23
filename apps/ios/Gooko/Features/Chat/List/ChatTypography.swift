import UIKit

/// Dynamic Type fonts resolved on the main thread for one `UITraitCollection`, then handed as a `Sendable` snapshot
/// to off-main Core Text layout work (Apple HIG `.callout` 16pt reading scale tuned for long-form CJK + Latin chat).
struct ChatTypography: @unchecked Sendable, Equatable {
    let contentSizeCategory: UIContentSizeCategory
    /// Markdown H1 (`.title3`, 20pt semibold).
    let heading1: UIFont
    /// Markdown H2 (`.headline`, 17pt semibold).
    let heading2: UIFont
    /// Chat prose, user bubbles, blockquotes (`.callout`, 16pt).
    let body: UIFont
    /// Markdown H3 & emphasized prose (`.callout` semibold, 16pt).
    let bodySemibold: UIFont
    /// Table cells & secondary chat text (`.subheadline`, 15pt).
    let secondary: UIFont
    let secondaryMedium: UIFont
    /// Markdown H4–H6 (`.subheadline` semibold, 15pt).
    let secondarySemibold: UIFont
    /// Inline code & code blocks (14pt monospaced, optically matched to 16pt prose, scaled with `.subheadline`).
    let mono: UIFont
    let codeBlock: UIFont
    /// Process timeline, tool rows, notices (`.footnote`, 13pt).
    let footnote: UIFont
    let footnoteMedium: UIFont
    let footnoteItalic: UIFont
    let footnoteSemibold: UIFont
    /// Inline code inside tables (`.footnote` monospaced, 13pt).
    let footnoteMono: UIFont
    /// Compact metadata, tool card headings, code headers (`.caption1`, 12pt).
    let caption: UIFont
    let captionMedium: UIFont
    let captionMono: UIFont
    let captionMonoMedium: UIFont

    static let `default` = resolve(UITraitCollection(preferredContentSizeCategory: .large))

    static func resolve(_ traits: UITraitCollection) -> ChatTypography {
        let category =
            traits.preferredContentSizeCategory == .unspecified ? .large : traits.preferredContentSizeCategory
        let title3Metrics = UIFontMetrics(forTextStyle: .title3)
        let headlineMetrics = UIFontMetrics(forTextStyle: .headline)
        let calloutMetrics = UIFontMetrics(forTextStyle: .callout)
        let subheadlineMetrics = UIFontMetrics(forTextStyle: .subheadline)
        let footnoteMetrics = UIFontMetrics(forTextStyle: .footnote)
        let captionMetrics = UIFontMetrics(forTextStyle: .caption1)

        func scaled(_ font: UIFont, metrics: UIFontMetrics, maxPointSize: CGFloat) -> UIFont {
            metrics.scaledFont(for: font, maximumPointSize: maxPointSize, compatibleWith: traits)
        }

        let monoFont = scaled(
            .monospacedSystemFont(ofSize: 14, weight: .regular), metrics: subheadlineMetrics, maxPointSize: 22)
        return ChatTypography(
            contentSizeCategory: category,
            heading1: scaled(.systemFont(ofSize: 20, weight: .semibold), metrics: title3Metrics, maxPointSize: 30),
            heading2: scaled(.systemFont(ofSize: 17, weight: .semibold), metrics: headlineMetrics, maxPointSize: 27),
            body: scaled(.systemFont(ofSize: 16), metrics: calloutMetrics, maxPointSize: 26),
            bodySemibold: scaled(.systemFont(ofSize: 16, weight: .semibold), metrics: calloutMetrics, maxPointSize: 26),
            secondary: scaled(.systemFont(ofSize: 15), metrics: subheadlineMetrics, maxPointSize: 24),
            secondaryMedium: scaled(
                .systemFont(ofSize: 15, weight: .medium), metrics: subheadlineMetrics, maxPointSize: 24),
            secondarySemibold: scaled(
                .systemFont(ofSize: 15, weight: .semibold), metrics: subheadlineMetrics, maxPointSize: 24),
            mono: monoFont,
            codeBlock: monoFont,
            footnote: scaled(.systemFont(ofSize: 13), metrics: footnoteMetrics, maxPointSize: 21),
            footnoteMedium: scaled(
                .systemFont(ofSize: 13, weight: .medium), metrics: footnoteMetrics, maxPointSize: 21),
            footnoteItalic: scaled(.italicSystemFont(ofSize: 13), metrics: footnoteMetrics, maxPointSize: 21),
            footnoteSemibold: scaled(
                .systemFont(ofSize: 13, weight: .semibold), metrics: footnoteMetrics, maxPointSize: 21),
            footnoteMono: scaled(
                .monospacedSystemFont(ofSize: 13, weight: .regular), metrics: footnoteMetrics, maxPointSize: 21),
            caption: scaled(.systemFont(ofSize: 12), metrics: captionMetrics, maxPointSize: 19),
            captionMedium: scaled(.systemFont(ofSize: 12, weight: .medium), metrics: captionMetrics, maxPointSize: 19),
            captionMono: scaled(
                .monospacedSystemFont(ofSize: 12, weight: .regular), metrics: captionMetrics, maxPointSize: 19),
            captionMonoMedium: scaled(
                .monospacedSystemFont(ofSize: 12, weight: .medium), metrics: captionMetrics, maxPointSize: 19)
        )
    }

    static func == (lhs: ChatTypography, rhs: ChatTypography) -> Bool {
        lhs.contentSizeCategory == rhs.contentSizeCategory
    }
}

extension ChatTextView {
    /// Exposes inline links in Core Text layouts as VoiceOver custom actions so screen-reader users can activate them.
    func updateAccessibilityLinkActions(from layout: ChatTextLayout?) {
        guard let layout, !layout.linkEntries.isEmpty else {
            accessibilityCustomActions = nil
            return
        }
        var seen = Set<URL>()
        var actions: [UIAccessibilityCustomAction] = []
        for entry in layout.linkEntries where seen.insert(entry.url).inserted {
            let url = entry.url
            let label = url.host ?? url.lastPathComponent.nilIfEmpty ?? url.absoluteString
            actions.append(
                UIAccessibilityCustomAction(name: label) { [weak self] _ in
                    self?.onLink?(url)
                    return true
                }
            )
        }
        accessibilityCustomActions = actions.isEmpty ? nil : actions
    }
}

enum ChatImageSource: Sendable, Hashable {
    case file(FileObject)
    case fs(path: String)
    case pending(path: String)

    var cacheKey: String {
        switch self {
        case .file(let f): "file:\(f.id)"
        case .fs(let path): "fs:\(path)"
        case .pending(let path): "pending:\(path)"
        }
    }

    var thumbCacheKey: String {
        switch self {
        case .file(let f): "file:\(f.id)#thumb"
        case .fs(let path): "fs:\(path)"
        case .pending(let path): "pending:\(path)"
        }
    }

    var aspectRatio: CGFloat? {
        if case .file(let f) = self { return f.aspectRatio }
        return nil
    }

    /// A long screenshot or poster, by the host's size for it or the one seen when it loaded.
    var isTall: Bool {
        let aspect = aspectRatio ?? ChatImageSizes.shared.size(for: cacheKey).map { $0.width / $0.height }
        return aspect.map(FilePreviewRules.isTall(aspect:)) ?? false
    }

    var isPending: Bool {
        if case .pending = self { return true }
        return false
    }

    static func == (lhs: ChatImageSource, rhs: ChatImageSource) -> Bool { lhs.cacheKey == rhs.cacheKey }
    func hash(into hasher: inout Hasher) { hasher.combine(cacheKey) }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
