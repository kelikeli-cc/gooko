import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Auto-sizing 1–6 line `UITextView` that supports zero-prompt image pasting via UIKit's native `paste(_:)` and
/// `paste(itemProviders:)` responder chain (covering edit menu Paste, 3-finger paste, and hardware Cmd+V).
struct PasteableComposerTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var isFocused: Bool
    let placeholder: String
    let canPasteImages: Bool
    let onPasteImages: ([Data]) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    private static func composerFont() -> UIFont {
        UIFontMetrics(forTextStyle: .callout).scaledFont(
            for: .systemFont(ofSize: 16), maximumPointSize: 26
        )
    }

    func makeUIView(context: Context) -> PasteableUITextView {
        let view = PasteableUITextView()
        view.delegate = context.coordinator
        view.backgroundColor = .clear
        view.font = Self.composerFont()
        view.adjustsFontForContentSizeCategory = true
        view.textColor = .label
        view.tintColor = .label
        view.isScrollEnabled = false
        view.showsVerticalScrollIndicator = false
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.required, for: .vertical)
        view.pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [
            UTType.image.identifier,
            UTType.utf8PlainText.identifier,
            UTType.plainText.identifier,
        ])
        view.onPasteImages = { images in
            context.coordinator.parent.onPasteImages(images)
        }
        applyVisualProps(to: view)
        return view
    }

    func updateUIView(_ uiView: PasteableUITextView, context: Context) {
        context.coordinator.parent = self
        uiView.onPasteImages = { images in
            context.coordinator.parent.onPasteImages(images)
        }
        applyVisualProps(to: uiView)

        // Never overwrite text while Chinese/Japanese IME composition (`markedTextRange`) is active.
        if uiView.markedTextRange == nil, uiView.text != text {
            uiView.text = text
            uiView.updatePlaceholderVisibility()
            uiView.invalidateIntrinsicContentSize()
        }

        if isFocused, !uiView.isFirstResponder, uiView.window != nil {
            uiView.becomeFirstResponder()
        } else if !isFocused, uiView.isFirstResponder {
            uiView.resignFirstResponder()
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PasteableUITextView, context _: Context) -> CGSize? {
        let minHeight: CGFloat = 44
        if let proposedWidth = proposal.width {
            if proposedWidth <= 0 {
                return CGSize(width: 0, height: minHeight)
            }
            if !proposedWidth.isFinite {
                return CGSize(width: CGFloat.greatestFiniteMagnitude, height: minHeight)
            }
        }
        let width = proposal.width ?? uiView.bounds.width
        let effectiveWidth = width > 1 ? width : 240
        let maxHeight = uiView.maxComposerHeight()
        let fitting = uiView.sizeThatFits(CGSize(width: effectiveWidth, height: .greatestFiniteMagnitude))
        let clamped = min(max(ceil(fitting.height), minHeight), maxHeight)
        return CGSize(width: effectiveWidth, height: clamped)
    }

    private func applyVisualProps(to view: PasteableUITextView) {
        view.syncTypographyMetrics()
        if view.placeholderText != placeholder {
            view.placeholderText = placeholder
        }
        view.isPasteImageEnabled = canPasteImages
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: PasteableComposerTextView

        init(parent: PasteableComposerTextView) {
            self.parent = parent
        }

        func textViewDidChange(_ textView: UITextView) {
            let current = textView.text ?? ""
            if parent.text != current {
                parent.text = current
            }
            if let pasteable = textView as? PasteableUITextView {
                pasteable.updatePlaceholderVisibility()
                pasteable.updateScrollEnabledIfNeeded()
            }
            textView.invalidateIntrinsicContentSize()
        }

        func textViewDidBeginEditing(_: UITextView) {
            if !parent.isFocused {
                Task { @MainActor in
                    self.parent.isFocused = true
                }
            }
        }

        func textViewDidEndEditing(_: UITextView) {
            if parent.isFocused {
                Task { @MainActor in
                    self.parent.isFocused = false
                }
            }
        }
    }
}

final class PasteableUITextView: UITextView {
    var isPasteImageEnabled = true
    var onPasteImages: (([Data]) -> Void)?

    private let placeholderLabel = UILabel()

    var placeholderText: String = "" {
        didSet {
            placeholderLabel.text = placeholderText
            setNeedsLayout()
        }
    }

    override init(frame: CGRect, textContainer: NSTextContainer?) {
        super.init(frame: frame, textContainer: textContainer)
        placeholderLabel.font = Self.scaledComposerFont()
        placeholderLabel.adjustsFontForContentSizeCategory = true
        placeholderLabel.textColor = .tertiaryLabel
        placeholderLabel.numberOfLines = 1
        placeholderLabel.lineBreakMode = .byTruncatingTail
        placeholderLabel.isUserInteractionEnabled = false
        addSubview(placeholderLabel)
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (self: Self, _) in
            self.syncTypographyMetrics()
            self.setNeedsLayout()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    private static func scaledComposerFont() -> UIFont {
        UIFontMetrics(forTextStyle: .callout).scaledFont(
            for: .systemFont(ofSize: 16), maximumPointSize: 26
        )
    }

    func syncTypographyMetrics() {
        let targetFont = Self.scaledComposerFont()
        if font != targetFont {
            font = targetFont
        }
        let lineH = ceil(targetFont.lineHeight)
        let topPad = max(8, floor((44 - lineH) / 2))
        let bottomPad = max(8, 44 - lineH - topPad)
        let targetInset = UIEdgeInsets(top: topPad, left: 4, bottom: bottomPad, right: 4)
        if textContainerInset != targetInset {
            textContainerInset = targetInset
            invalidateIntrinsicContentSize()
        }
    }

    func maxComposerHeight() -> CGFloat {
        let lineH = (font ?? Self.scaledComposerFont()).lineHeight
        return ceil(lineH * 6 + textContainerInset.top + textContainerInset.bottom)
    }

    func updateScrollEnabledIfNeeded() {
        guard bounds.width > 1 else { return }
        let maxHeight = maxComposerHeight()
        let fitting = sizeThatFits(CGSize(width: bounds.width, height: .greatestFiniteMagnitude))
        let shouldScroll = fitting.height > maxHeight + 1
        if isScrollEnabled != shouldScroll {
            isScrollEnabled = shouldScroll
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        syncTypographyMetrics()
        updateScrollEnabledIfNeeded()
        placeholderLabel.font = font
        let left = textContainerInset.left + textContainer.lineFragmentPadding
        let right = textContainerInset.right + textContainer.lineFragmentPadding
        let lineHeight = ceil((font ?? Self.scaledComposerFont()).lineHeight)
        placeholderLabel.frame = CGRect(
            x: left,
            y: textContainerInset.top,
            width: max(0, bounds.width - left - right),
            height: lineHeight
        )
        updatePlaceholderVisibility()
    }

    func updatePlaceholderVisibility() {
        placeholderLabel.isHidden = !(text ?? "").isEmpty
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), isPasteImageEnabled, UIPasteboard.general.hasImages {
            return true
        }
        return super.canPerformAction(action, withSender: sender)
    }

    override func paste(_ sender: Any?) {
        guard isPasteImageEnabled else {
            super.paste(sender)
            return
        }
        let imageProviders = UIPasteboard.general.itemProviders.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.image.identifier)
        }
        if !imageProviders.isEmpty {
            deliverImages(from: imageProviders)
            return
        }
        super.paste(sender)
    }

    override func paste(itemProviders: [NSItemProvider]) {
        guard isPasteImageEnabled else {
            super.paste(itemProviders: itemProviders)
            return
        }
        let imageProviders = itemProviders.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.image.identifier)
        }
        if !imageProviders.isEmpty {
            deliverImages(from: imageProviders)
            return
        }
        super.paste(itemProviders: itemProviders)
    }

    private func deliverImages(from providers: [NSItemProvider]) {
        Task { @MainActor [weak self] in
            var results: [Data] = []
            for provider in providers {
                if let data = await Self.loadImageData(from: provider), !data.isEmpty {
                    results.append(data)
                }
            }
            guard !results.isEmpty, let self else { return }
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            self.onPasteImages?(results)
        }
    }

    @MainActor
    private static func loadImageData(from provider: NSItemProvider) async -> Data? {
        let rawData: Data? = await withCheckedContinuation { cont in
            _ = provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                cont.resume(returning: data)
            }
        }
        if let rawData, !rawData.isEmpty { return rawData }
        guard provider.canLoadObject(ofClass: UIImage.self) else { return nil }
        return await withCheckedContinuation { cont in
            _ = provider.loadObject(ofClass: UIImage.self) { object, _ in
                cont.resume(returning: (object as? UIImage)?.pngData())
            }
        }
    }
}
